import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { getDb } from '../../server/db/client';
import { updateMember } from '../../server/services/members';
import { signIn } from './helpers/auth';

// Admin is reserved for the maintainer: only an admin grants it, only an admin changes an admin account,
// nobody switches their own label, and the lock-out guard (at least one active staff member) still holds.
type User = Awaited<ReturnType<typeof signIn>>;
let adviser: User;
let admin: User;

beforeAll(async () => {
  adviser = await signIn(env, { role: 'adviser' });
  admin = await signIn(env, { role: 'admin' });
});

function call(method: string, path: string, as: User, body?: unknown) {
  const h = new Headers(as.headers);
  if (body !== undefined) h.set('content-type', 'application/json');
  return SELF.fetch(`http://x/api${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const roleOf = async (id: number) => (await env.DB.prepare(`SELECT role, status FROM members WHERE id = ?1`).bind(id).first())!;
const requestId = async (email: string) => (await env.DB.prepare(`SELECT id FROM access_requests WHERE email = ?1`).bind(email).first<{ id: number }>())!.id;

describe('rule 1: only an admin can grant admin', () => {
  it('PATCH /members/:id', async () => {
    for (const from of ['member', 'adviser'] as const) {
      const target = await signIn(env, { role: from });
      expect((await call('PATCH', `/members/${target.memberId}`, adviser, { role: 'admin' })).status, `adviser: ${from} → admin`).toBe(403);
      expect(await roleOf(target.memberId!)).toMatchObject({ role: from });
      expect((await call('PATCH', `/members/${target.memberId}`, admin, { role: 'admin' })).status, `admin: ${from} → admin`).toBe(200);
      expect(await roleOf(target.memberId!)).toMatchObject({ role: 'admin' });
    }
  });

  it('access approve', async () => {
    for (const [as, status] of [
      [adviser, 403],
      [admin, 200],
    ] as const) {
      const pending = await signIn(env, { access: 'pending' });
      const res = await call('POST', `/access-requests/${await requestId(pending.email)}/approve`, as, { role: 'admin' });
      expect(res.status).toBe(status);
    }
  });

  it('bulk pre-approve', async () => {
    const email = (tag: string) => `bulk-admin-${tag}@umindanao.edu.ph`;
    expect((await call('POST', '/access-requests/bulk', adviser, { emails: [email('a')], role: 'admin' })).status).toBe(403);
    expect(await env.DB.prepare(`SELECT 1 FROM access_requests WHERE email = ?1`).bind(email('a')).first()).toBeNull();
    expect((await call('POST', '/access-requests/bulk', admin, { emails: [email('b')], role: 'admin' })).status).toBe(200);
    // Advisers can still pre-approve members and advisers.
    expect((await call('POST', '/access-requests/bulk', adviser, { emails: [email('c')], role: 'adviser' })).status).toBe(200);
  });
});

describe('rule 2: only an admin can change an admin', () => {
  it('advisers cannot demote, deactivate or erase an admin; another admin can', async () => {
    const target = await signIn(env, { role: 'admin' });
    for (const body of [{ role: 'adviser' }, { role: 'member' }, { status: 'inactive' }]) {
      const res = await call('PATCH', `/members/${target.memberId}`, adviser, body);
      expect(res.status, JSON.stringify(body)).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: 'FORBIDDEN', message: 'Only an admin can change an admin account.' } });
    }
    expect((await call('POST', `/members/${target.memberId}/erase`, adviser, { confirmEmail: target.email })).status).toBe(403);
    expect(await roleOf(target.memberId!)).toEqual({ role: 'admin', status: 'active' });

    // An admin can do each of them: deactivate, demote, then erase (erasure needs a member).
    expect((await call('PATCH', `/members/${target.memberId}`, admin, { status: 'inactive' })).status).toBe(200);
    expect((await call('PATCH', `/members/${target.memberId}`, admin, { role: 'member' })).status).toBe(200);
    expect((await call('POST', `/members/${target.memberId}/erase`, admin, { confirmEmail: target.email })).status).toBe(200);
  });

  it("advisers cannot approve or reject an admin's access request", async () => {
    const target = await signIn(env, { role: 'admin' });
    const id = await requestId(target.email);
    expect((await call('POST', `/access-requests/${id}/reject`, adviser, {})).status).toBe(403);
    expect((await call('POST', `/access-requests/${id}/approve`, adviser, { role: 'member' })).status).toBe(403);
    expect(await env.DB.prepare(`SELECT status, role FROM access_requests WHERE id = ?1`).bind(id).first()).toEqual({ status: 'approved', role: 'admin' });
    // Signing in still works for the admin.
    expect((await SELF.fetch('http://x/api/me', { headers: target.headers })).status).toBe(200);
  });
});

describe('rule 3: nobody switches their own label', () => {
  it('adviser → admin and admin → adviser on yourself are both refused', async () => {
    const adv = await signIn(env, { role: 'adviser' });
    const adm = await signIn(env, { role: 'admin' });
    expect((await call('PATCH', `/members/${adv.memberId}`, adv, { role: 'admin' })).status).toBe(403);
    expect((await call('PATCH', `/members/${adm.memberId}`, adm, { role: 'adviser' })).status).toBe(403);
    expect(await roleOf(adv.memberId!)).toMatchObject({ role: 'adviser' });
    expect(await roleOf(adm.memberId!)).toMatchObject({ role: 'admin' });
  });
});

describe('rule 4: at least one active adviser or admin', () => {
  it('an admin cannot demote or deactivate the last active staff member', async () => {
    const last = await signIn(env, { role: 'admin' });
    const caller = await signIn(env, { role: 'admin' });
    // Everyone else on staff goes inactive, including the caller (reachable only in a race, as in members-audit).
    await env.DB.prepare(`UPDATE members SET status = 'inactive' WHERE role IN ('adviser', 'admin') AND id <> ?1`).bind(last.memberId).run();
    try {
      for (const patch of [{ role: 'adviser' as const }, { role: 'member' as const }, { status: 'inactive' as const }]) {
        const r = await updateMember(getDb(env), caller.memberId!, last.memberId!, patch);
        // Demoting admin → adviser keeps a staff member, so only the last two lose staff access.
        if (patch.role === 'adviser') {
          expect(r).toMatchObject({ ok: true });
          await env.DB.prepare(`UPDATE members SET role = 'admin' WHERE id = ?1`).bind(last.memberId).run();
        } else expect(r).toMatchObject({ ok: false, status: 409, code: 'LAST_ADVISER' });
      }
    } finally {
      await env.DB.prepare(`UPDATE members SET status = 'active' WHERE role IN ('adviser', 'admin')`).run();
    }
  });
});
