import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import type { MeResponse, MemberDetail } from '../../shared/api';
import type { TagDTO } from '../../shared/events';
import type { LeadRoleDTO } from '../../shared/lead-roles';
import { signIn } from './helpers/auth';

type User = Awaited<ReturnType<typeof signIn>>;
let adviser: User;
let member: User;
let amb: number;
let prod: number;
let video: number;
let photo: number;

function call(method: string, path: string, body?: unknown, as: User = adviser) {
  const h = new Headers(as.headers);
  if (body !== undefined) h.set('content-type', 'application/json');
  return SELF.fetch(`http://x/api${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const json = async <T,>(res: Response | Promise<Response>) => (await (await res).json()) as T;

beforeAll(async () => {
  adviser = await signIn(env, { role: 'adviser' });
  member = await signIn(env);
  const team = async (name: string) => (await env.DB.prepare(`SELECT id FROM teams WHERE name = ?1`).bind(name).first<{ id: number }>())!.id;
  [amb, prod] = [await team('Ambassadors'), await team('Production')];
  const tag = async (name: string) => (await json<TagDTO>(call('POST', '/tags', { name }))).id;
  [video, photo] = [await tag('Video shoot'), await tag('Photoshoot')];
});

async function role(body: object): Promise<LeadRoleDTO> {
  const res = await call('POST', '/lead-roles', body);
  expect(res.status, await res.clone().text()).toBe(201);
  return json<LeadRoleDTO>(res);
}
const audit = async (action: string, id: number) =>
  (await env.DB.prepare(`SELECT data_json FROM audit_log WHERE action = ?1 AND entity_id = ?2 ORDER BY id`).bind(action, id).all<{ data_json: string }>()).results.map((r) =>
    JSON.parse(r.data_json),
  );

describe('lead roles', () => {
  it('staff_create_a_role_with_its_rules_by_name_and_it_is_audited', async () => {
    const r = await role({
      name: 'Production Lead',
      canAttendance: true,
      canEvents: true,
      staffing: [
        { teamId: amb, tagId: video },
        { teamId: prod, tagId: null },
        { teamId: amb, tagId: photo },
        { teamId: prod, tagId: null }, // duplicate, kept once
      ],
      eventTagIds: [video, photo, video],
    });
    expect(r).toMatchObject({ name: 'Production Lead', active: true, canAttendance: true, canEvents: true, canAssignai: false, memberCount: 0 });
    expect(r.staffing).toEqual([
      { teamId: amb, teamName: 'Ambassadors', tagId: photo, tagName: 'Photoshoot' },
      { teamId: amb, teamName: 'Ambassadors', tagId: video, tagName: 'Video shoot' },
      { teamId: prod, teamName: 'Production', tagId: null, tagName: null },
    ]);
    expect(r.eventTags).toEqual([
      { id: photo, name: 'Photoshoot' },
      { id: video, name: 'Video shoot' },
    ]);
    expect((await json<LeadRoleDTO[]>(call('GET', '/lead-roles'))).find((x) => x.id === r.id)).toEqual(r);
    expect(await audit('lead_role.create', r.id)).toEqual([
      {
        name: 'Production Lead',
        canAttendance: true,
        canEvents: true,
        canAssignai: false,
        staffing: ['Ambassadors · Video shoot', 'Production · any event', 'Ambassadors · Photoshoot'],
        eventTags: ['Video shoot', 'Photoshoot'],
      },
    ]);
  });

  it('names_are_unique_and_rules_need_known_teams_and_tags', async () => {
    const r = await role({ name: 'Photo Lead' });
    expect(r).toMatchObject({ canAttendance: false, canEvents: false, canAssignai: false, staffing: [], eventTags: [] });
    expect((await call('POST', '/lead-roles', { name: 'photo lead' })).status).toBe(409);
    expect((await call('PATCH', `/lead-roles/${r.id}`, { name: 'Production Lead' })).status).toBe(409);
    const unknown = async (body: object) => [((await call('POST', '/lead-roles', { name: 'X', ...body })).status), (await call('PATCH', `/lead-roles/${r.id}`, body)).status];
    expect(await unknown({ staffing: [{ teamId: 999, tagId: null }] })).toEqual([422, 422]);
    expect(await unknown({ staffing: [{ teamId: amb, tagId: 999 }] })).toEqual([422, 422]);
    expect(await unknown({ eventTagIds: [999] })).toEqual([422, 422]);
    expect((await call('PATCH', '/lead-roles/999999', { active: false })).status).toBe(404);
  });

  it('editing_replaces_the_rules_given_and_keeps_the_rest', async () => {
    const r = await role({ name: 'Coverage Lead', staffing: [{ teamId: prod, tagId: null }], eventTagIds: [video] });
    const p1 = await json<LeadRoleDTO>(call('PATCH', `/lead-roles/${r.id}`, { canAssignai: true, staffing: [{ teamId: amb, tagId: photo }] }));
    expect(p1).toMatchObject({ canAssignai: true, staffing: [{ teamId: amb, tagId: photo }], eventTags: [{ id: video }] });
    const p2 = await json<LeadRoleDTO>(call('PATCH', `/lead-roles/${r.id}`, { name: 'Coverage Head', eventTagIds: [], active: false }));
    expect(p2).toMatchObject({ name: 'Coverage Head', active: false, canAssignai: true, staffing: [{ teamId: amb, tagId: photo }], eventTags: [] });
    expect(await audit('lead_role.update', r.id)).toEqual([
      { canAssignai: true, staffing: ['Ambassadors · Photoshoot'] },
      { name: 'Coverage Head', active: false, eventTags: [] },
    ]);
  });

  it('members_cannot_see_or_manage_roles', async () => {
    const r = await role({ name: 'Hidden Lead' });
    expect((await call('GET', '/lead-roles', undefined, member)).status).toBe(403);
    expect((await call('POST', '/lead-roles', { name: 'Sneaky' }, member)).status).toBe(403);
    expect((await call('PATCH', `/lead-roles/${r.id}`, { canEvents: true }, member)).status).toBe(403);
    expect((await call('PUT', `/members/${member.memberId}/lead-roles`, { roleIds: [r.id] }, member)).status).toBe(403);
  });
});

describe('PUT /api/members/:id/lead-roles', () => {
  it('gives_roles_shows_them_and_audits_with_names', async () => {
    const [a, b] = [await role({ name: 'Role A' }), await role({ name: 'Role B' })];
    const m = await signIn(env);
    expect(await json(call('PUT', `/members/${m.memberId}/lead-roles`, { roleIds: [b.id, a.id] }))).toEqual([
      { id: a.id, name: 'Role A' },
      { id: b.id, name: 'Role B' },
    ]);
    expect((await json<MemberDetail>(call('GET', `/members/${m.memberId}`))).leadRoles).toEqual([
      { id: a.id, name: 'Role A' },
      { id: b.id, name: 'Role B' },
    ]);
    expect((await json<LeadRoleDTO[]>(call('GET', '/lead-roles'))).find((x) => x.id === a.id)?.memberCount).toBe(1);
    expect((await call('PUT', `/members/${m.memberId}/lead-roles`, { roleIds: [a.id] })).status).toBe(200);
    expect((await call('PUT', `/members/${m.memberId}/lead-roles`, { roleIds: [a.id] })).status).toBe(200); // no change, no audit row
    expect(await audit('member.lead_roles_change', m.memberId!)).toEqual([
      { from: [], to: ['Role A', 'Role B'] },
      { from: ['Role A', 'Role B'], to: ['Role A'] },
    ]);
  });

  it('only_members_get_roles_and_only_known_ones', async () => {
    const r = await role({ name: 'Role C' });
    const staff = await signIn(env, { role: 'adviser' });
    const res = await call('PUT', `/members/${staff.memberId}/lead-roles`, { roleIds: [r.id] });
    expect([res.status, (await json<{ error: { message: string } }>(res)).error.message]).toEqual([422, 'Advisers and admins can already do everything a lead role allows']);
    expect((await call('PUT', `/members/${member.memberId}/lead-roles`, { roleIds: [999] })).status).toBe(422);
    expect((await call('PUT', '/members/999999/lead-roles', { roleIds: [] })).status).toBe(404);
  });
});

describe('GET /api/me access', () => {
  const access = async (u: User) => (await json<MeResponse>(SELF.fetch('http://x/api/me', { headers: u.headers }))).access;

  it('a_member_without_roles_has_none_and_staff_have_everything', async () => {
    expect(await access(await signIn(env))).toEqual({ staff: false, roles: [], canCreateEvents: false, eventTagIds: [] });
    expect(await access(adviser)).toEqual({ staff: true, roles: [], canCreateEvents: true, eventTagIds: [] });
  });

  it('lists_active_roles_and_can_create_events_only_with_event_tags', async () => {
    const m = await signIn(env);
    const noTags = await role({ name: 'Events, no tags', canEvents: true });
    const off = await role({ name: 'Turned off', canEvents: true, eventTagIds: [video] });
    await call('PATCH', `/lead-roles/${off.id}`, { active: false });
    await call('PUT', `/members/${m.memberId}/lead-roles`, { roleIds: [noTags.id, off.id] });
    expect(await access(m)).toEqual({ staff: false, roles: [{ id: noTags.id, name: 'Events, no tags' }], canCreateEvents: false, eventTagIds: [] });

    await call('PATCH', `/lead-roles/${noTags.id}`, { eventTagIds: [photo] });
    expect(await access(m)).toMatchObject({ canCreateEvents: true, eventTagIds: [photo] });
    await call('PATCH', `/lead-roles/${noTags.id}`, { canEvents: false });
    expect((await access(m)).canCreateEvents).toBe(false);
  });
});
