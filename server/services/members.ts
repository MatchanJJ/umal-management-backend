// Role/status changes with the TRD §5 lock-out guards, audited in the same batch. Deactivation also cancels future shifts.
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { eq } from 'drizzle-orm';
import type { MemberDTO, MemberPatch, TeamRef } from '../../shared/api';
import { isStaff, type Role } from '../../shared/enums';
import { manilaNow } from '../../shared/time';
import type { Db } from '../db/client';
import * as schema from '../db/schema';
import type { ErrorCode } from '../errors';
import { toMemberDTO } from '../routes/me';

export type MemberUpdateResult = { ok: true; member: MemberDTO } | { ok: false; status: 403 | 404 | 409; code: ErrorCode; message: string };

const fail = (status: 403 | 404 | 409, code: ErrorCode, message: string): MemberUpdateResult => ({ ok: false, status, code, message });

export const DEACTIVATED_REASON = 'Member deactivated';

/**
 * Deactivation frees the member's not-yet-started shifts on live events: one write-guard block per event
 * (Schema §9 rule 8), each statement conditional on the member row having just been deactivated (`updated_at = now`),
 * so a lost race on the member UPDATE cancels nothing. History (started, attended, completed) is kept.
 */
async function cancelFuture(D: D1Database, actorId: number, memberId: number, now: string): Promise<D1PreparedStatement[]> {
  const rows = (
    await D.prepare(
      `SELECT a.id, a.event_id AS eventId, e.version FROM assignments a JOIN shifts s ON s.id = a.shift_id JOIN events e ON e.id = a.event_id
       WHERE a.member_id = ?1 AND a.status = 'assigned' AND s.start_at > ?2 AND e.status IN ('draft','published')`,
    )
      .bind(memberId, manilaNow())
      .all<{ id: number; eventId: number; version: number }>()
  ).results;
  // Bound at positions n, n+1 of each statement.
  const applied = (n: number) => `EXISTS (SELECT 1 FROM members WHERE id = ?${n} AND status = 'inactive' AND updated_at = ?${n + 1})`;
  const byEvent = Map.groupBy(rows, (r) => r.eventId);
  return [...byEvent].flatMap(([eventId, list]) => [
    D.prepare(`INSERT INTO write_guards (ok) SELECT CASE WHEN version = ?2 THEN 1 ELSE 0 END FROM events WHERE id = ?1`).bind(eventId, list[0].version),
    D.prepare(`UPDATE events SET version = version + 1, updated_at = ?2 WHERE id = ?1 AND ${applied(3)}`).bind(eventId, now, memberId, now),
    ...list.flatMap((a) => [
      D.prepare(
        `UPDATE assignments SET status = 'cancelled', cancelled_by = ?2, cancelled_at = ?3, cancel_reason = ?4 WHERE id = ?1 AND status = 'assigned' AND ${applied(5)}`,
      ).bind(a.id, actorId, now, DEACTIVATED_REASON, memberId, now),
      D.prepare(
        `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, data_json, created_at) SELECT ?1, 'assignment.cancel', 'assignment', ?2, ?3, ?4 WHERE ${applied(5)}`,
      ).bind(actorId, a.id, JSON.stringify({ eventId, reason: DEACTIVATED_REASON }), now, memberId, now),
    ]),
    D.prepare(`DELETE FROM write_guards`),
  ]);
}

/**
 * Admin is reserved for the maintainer: only an admin may grant it, and only an admin may change an admin's account
 * (role, status, erasure, access request). Returns the refusal message, or null when allowed.
 */
export function adminGuard(actorRole: Role, targetRole: Role | null | undefined, newRole?: Role): string | null {
  if (actorRole === 'admin') return null;
  if (targetRole === 'admin') return 'Only an admin can change an admin account.';
  if (newRole === 'admin') return 'Only an admin can grant the admin role.';
  return null;
}

const roleOf = async (db: Db, id: number) => (await db.select({ role: schema.members.role }).from(schema.members).where(eq(schema.members.id, id)).get())?.role ?? 'member';

export async function updateMember(db: Db, actorId: number, targetId: number, patch: MemberPatch): Promise<MemberUpdateResult> {
  if (actorId === targetId) return fail(403, 'FORBIDDEN', "You can't change your own role or status");
  const D = db.$client;
  const read = () => db.select().from(schema.members).where(eq(schema.members.id, targetId)).get();
  const [cur, actorRole] = await Promise.all([read(), roleOf(db, actorId)]);
  if (!cur) return fail(404, 'NOT_FOUND', 'Member not found');
  const refused = adminGuard(actorRole, cur.role, patch.role);
  if (refused) return fail(403, 'FORBIDDEN', refused);
  if (cur.erasedAt) return fail(409, 'CONFLICT', "This member's data was erased. The record can't be changed.");

  const role = patch.role ?? cur.role;
  const status = patch.status ?? cur.status;
  if (role === cur.role && status === cur.status) return { ok: true, member: toMemberDTO(cur) };

  const now = new Date().toISOString();
  const losesAdviser = isStaff(cur.role) && cur.status === 'active' && (!isStaff(role) || status !== 'active');
  // The guard lives in the UPDATE itself, so two staff demoting each other at once can't both succeed.
  const update = D.prepare(
    `UPDATE members SET role = ?2, status = ?3, updated_at = ?4 WHERE id = ?1 AND role = ?5 AND status = ?6
     ${losesAdviser ? `AND EXISTS (SELECT 1 FROM members o WHERE o.role IN ('adviser', 'admin') AND o.status = 'active' AND o.id <> ?1)` : ''}`,
  ).bind(targetId, role, status, now, cur.role, cur.status);
  // Audit rows only land if the UPDATE above did (same batch, same timestamp).
  const audit = (action: 'member.role_change' | 'member.status_change', from: string, to: string) =>
    D.prepare(
      `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, data_json, created_at)
       SELECT ?1, ?2, 'member', ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM members WHERE id = ?3 AND updated_at = ?5 AND role = ?6 AND status = ?7)`,
    ).bind(actorId, action, targetId, JSON.stringify({ from, to }), now, role, status);
  let res;
  try {
    [res] = await D.batch([
      update,
      ...(role !== cur.role ? [audit('member.role_change', cur.role, role)] : []),
      ...(status !== cur.status ? [audit('member.status_change', cur.status, status)] : []),
      ...(status === 'inactive' && cur.status === 'active' ? await cancelFuture(D, actorId, targetId, now) : []),
    ]);
  } catch (e) {
    if (String((e as Error)?.cause ?? e).includes('write_guards_ok')) return fail(409, 'VERSION_CONFLICT', 'A roster changed meanwhile. Try again.');
    throw e;
  }
  if (!res.meta.changes) {
    return losesAdviser
      ? fail(409, 'LAST_ADVISER', 'UMAL needs at least one active adviser or admin. Promote someone else first.')
      : fail(409, 'CONFLICT', 'This member changed meanwhile. Reload and try again.');
  }
  return { ok: true, member: toMemberDTO((await read())!) };
}

/** Placeholder identity for an erased member: unique (members.email and user.email are), unroutable (.invalid). */
export const erasedEmail = (memberId: number) => `erased-${memberId}@erased.invalid`;
const ERASED_REASON = "Can't make it (reason erased)";

/**
 * RA 10173 erasure on request. Deactivates first (same guards, frees future shifts), then one batch scrubs every
 * personal field: profile, login identity, sessions and Google link, access request, schedules, blocked time, and
 * free-text reasons in assignments and the audit log. Service records (assignments, attendance) stay, pointing at
 * an anonymous "Erased member". If the second batch fails, the member is simply inactive and erasing can be retried.
 */
export async function eraseMember(db: Db, actorId: number, targetId: number, confirmEmail: string): Promise<MemberUpdateResult> {
  if (actorId === targetId) return fail(403, 'FORBIDDEN', "You can't erase your own data here");
  const read = () => db.select().from(schema.members).where(eq(schema.members.id, targetId)).get();
  const [cur, actorRole] = await Promise.all([read(), roleOf(db, actorId)]);
  if (!cur) return fail(404, 'NOT_FOUND', 'Member not found');
  const refused = adminGuard(actorRole, cur.role);
  if (refused) return fail(403, 'FORBIDDEN', refused);
  if (cur.erasedAt) return fail(409, 'CONFLICT', 'Already erased');
  if (cur.role !== 'member') return fail(409, 'CONFLICT', "Make them a member first. Advisers and admins can't be erased.");
  if (confirmEmail.toLowerCase() !== cur.email.toLowerCase()) return fail(409, 'CONFLICT', "The email you typed doesn't match this member");

  if (cur.status === 'active') {
    const r = await updateMember(db, actorId, targetId, { status: 'inactive' });
    if (!r.ok) return r;
  }

  const D = db.$client;
  const now = new Date().toISOString();
  const placeholder = erasedEmail(targetId);
  const mine = `SELECT id FROM assignments WHERE member_id = ?1`;
  await D.batch([
    // Free text the member wrote ("can't make it" reasons), in assignments and in the audit trail.
    D.prepare(`UPDATE assignments SET cancel_request_reason = NULL, cancel_request_at = NULL WHERE member_id = ?1`).bind(targetId),
    D.prepare(`UPDATE assignments SET cancel_reason = ?2 WHERE member_id = ?1 AND cancel_reason LIKE 'Can''t make it:%'`).bind(targetId, ERASED_REASON),
    D.prepare(
      `UPDATE audit_log SET data_json = json_remove(data_json, '$.reason')
       WHERE entity_type = 'assignment' AND action IN ('assignment.cancel_request', 'assignment.cancel_request_reject') AND entity_id IN (${mine})`,
    ).bind(targetId),
    D.prepare(
      `UPDATE audit_log SET data_json = json_set(data_json, '$.reason', ?2)
       WHERE entity_type = 'assignment' AND action = 'assignment.cancel' AND json_extract(data_json, '$.reason') LIKE 'Can''t make it:%' AND entity_id IN (${mine})`,
    ).bind(targetId, ERASED_REASON),
    // Access decisions record the email.
    D.prepare(`UPDATE audit_log SET data_json = json_remove(data_json, '$.email') WHERE entity_type = 'access_request' AND lower(json_extract(data_json, '$.email')) = lower(?1)`).bind(
      cur.email,
    ),
    D.prepare(`DELETE FROM access_requests WHERE email = ?1`).bind(cur.email),
    // Schedules and blocked time (with their reasons).
    D.prepare(`DELETE FROM class_entries WHERE schedule_id IN (SELECT id FROM class_schedules WHERE member_id = ?1)`).bind(targetId),
    D.prepare(`DELETE FROM class_schedules WHERE member_id = ?1`).bind(targetId),
    D.prepare(`DELETE FROM unavailability WHERE member_id = ?1`).bind(targetId),
    D.prepare(`DELETE FROM team_members WHERE member_id = ?1`).bind(targetId),
    D.prepare(`DELETE FROM member_lead_roles WHERE member_id = ?1`).bind(targetId),
    // Login identity: sessions and the Google link go; the user row stays (members.user_id points at it) but is anonymous.
    D.prepare(`DELETE FROM session WHERE user_id = ?1`).bind(cur.userId),
    D.prepare(`DELETE FROM account WHERE user_id = ?1`).bind(cur.userId),
    D.prepare(`DELETE FROM verification WHERE lower(identifier) = lower(?1)`).bind(cur.email),
    D.prepare(`UPDATE user SET name = 'Erased member', email = ?2, image = NULL, email_verified = 0 WHERE id = ?1`).bind(cur.userId, placeholder),
    D.prepare(
      `UPDATE members SET email = ?2, first_name = 'Erased', last_name = 'member', student_number = NULL, gender = NULL, college_id = NULL,
         course_id = NULL, year_level = NULL, batch_year = NULL, height_cm = NULL, tshirt_size = NULL, erased_at = ?3, updated_at = ?3
       WHERE id = ?1 AND erased_at IS NULL`,
    ).bind(targetId, placeholder, now),
    D.prepare(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id, data_json, created_at) VALUES (?1, 'member.erase', 'member', ?2, '{}', ?3)`).bind(
      actorId,
      targetId,
      now,
    ),
  ]);
  return { ok: true, member: toMemberDTO((await read())!) };
}

export type MemberLinksResult = { ok: true; items: TeamRef[] } | { ok: false; status: 404 | 409 | 422; code: ErrorCode; message: string };

// Table names are fixed here, never from input.
const LINKS = {
  teams: { ref: 'teams', link: 'team_members', col: 'team_id', action: 'member.teams_change', unknown: 'Unknown team' },
  leadRoles: { ref: 'lead_roles', link: 'member_lead_roles', col: 'role_id', action: 'member.lead_roles_change', unknown: 'Unknown role' },
} as const;

/** Replaces a member's teams or lead roles with `ids` (staff action, audited with names when it changes anything). */
export async function setMemberLinks(db: Db, actorId: number, targetId: number, kind: keyof typeof LINKS, ids: number[]): Promise<MemberLinksResult> {
  const D = db.$client;
  const k = LINKS[kind];
  const [member, all, current] = await D.batch([
    D.prepare(`SELECT erased_at AS erasedAt, role FROM members WHERE id = ?1`).bind(targetId),
    D.prepare(`SELECT id, name FROM ${k.ref} ORDER BY name`),
    D.prepare(`SELECT ${k.col} AS id FROM ${k.link} WHERE member_id = ?1`).bind(targetId),
  ]);
  const m = member.results[0] as { erasedAt: string | null; role: Role } | undefined;
  if (!m) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Member not found' };
  if (m.erasedAt) return { ok: false, status: 409, code: 'CONFLICT', message: "This member's data was erased. The record can't be changed." };
  if (kind === 'leadRoles' && isStaff(m.role)) return { ok: false, status: 422, code: 'VALIDATION', message: 'Advisers and admins can already do everything a lead role allows' };
  const refs = all.results as TeamRef[];
  const want = new Set(ids);
  if ([...want].some((id) => !refs.some((t) => t.id === id))) return { ok: false, status: 422, code: 'VALIDATION', message: k.unknown };

  const had = new Set((current.results as { id: number }[]).map((r) => r.id));
  const result = refs.filter((t) => want.has(t.id));
  if (had.size === want.size && [...want].every((id) => had.has(id))) return { ok: true, items: result };
  const json = JSON.stringify([...want]);
  const names = (s: Set<number>) => refs.filter((t) => s.has(t.id)).map((t) => t.name);
  await D.batch([
    D.prepare(`DELETE FROM ${k.link} WHERE member_id = ?1 AND ${k.col} NOT IN (SELECT value FROM json_each(?2))`).bind(targetId, json),
    D.prepare(`INSERT OR IGNORE INTO ${k.link} (member_id, ${k.col}) SELECT ?1, value FROM json_each(?2)`).bind(targetId, json),
    D.prepare(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id, data_json, created_at) VALUES (?1, ?2, 'member', ?3, ?4, ?5)`).bind(
      actorId,
      k.action,
      targetId,
      JSON.stringify({ from: names(had), to: names(want) }),
      new Date().toISOString(),
    ),
  ]);
  return { ok: true, items: result };
}
