import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { manilaNow } from '../../shared/time';
import { signIn } from './helpers/auth';

// Q13: members ask to be taken off a shift; advisers confirm (normal cancel) or keep them on (reject).
const NOW = new Date().toISOString();
const inHours = (h: number) => manilaNow(Date.now() + h * 3_600_000);

let adviser: Headers;
let adviserId: number;
let termId: number;

beforeAll(async () => {
  const a = await signIn(env, { role: 'adviser' });
  adviser = a.headers;
  adviserId = a.memberId!;
  termId = (await env.DB.prepare(`INSERT INTO terms (name, start_date, end_date, is_active, created_at) VALUES ('CR term', '2020-01-01', '2099-12-31', 0, ?1) RETURNING id`)
    .bind(NOW)
    .first<{ id: number }>())!.id;
});

/** A member assigned to one shift starting at `start` (Manila local); returns ids and the member's headers. */
async function seed(start: string, end: string, eventStatus = 'published') {
  const m = await signIn(env);
  const eventId = (await env.DB.prepare(
    `INSERT INTO events (term_id, title, start_at, end_at, status, created_by, created_at, updated_at) VALUES (?1, 'CR event', ?2, ?3, ?4, ?5, ?6, ?6) RETURNING id`,
  )
    .bind(termId, start, end, eventStatus, adviserId, NOW)
    .first<{ id: number }>())!.id;
  const shiftId = (await env.DB.prepare(
    `INSERT INTO shifts (event_id, label, start_at, end_at, required_volunteers, position, created_at, updated_at) VALUES (?1, 'Main', ?2, ?3, 2, 0, ?4, ?4) RETURNING id`,
  )
    .bind(eventId, start, end, NOW)
    .first<{ id: number }>())!.id;
  const assignmentId = (await env.DB.prepare(
    `INSERT INTO assignments (event_id, shift_id, member_id, status, source, assigned_by, assigned_at) VALUES (?1, ?2, ?3, 'assigned', 'manual', ?4, ?5) RETURNING id`,
  )
    .bind(eventId, shiftId, m.memberId, adviserId, NOW)
    .first<{ id: number }>())!.id;
  return { eventId, assignmentId, member: m.headers };
}

function post(path: string, headers: Headers, body: unknown = {}) {
  return SELF.fetch(`http://x/api${path}`, { method: 'POST', headers: new Headers([...headers, ['content-type', 'application/json']]), body: JSON.stringify(body) });
}
const ask = (id: number, h: Headers, reason = 'Exam moved') => post(`/me/assignments/${id}/cancel-request`, h, { reason });
const get = async <T,>(path: string, h: Headers) => (await (await SELF.fetch(`http://x/api${path}`, { headers: h })).json()) as T;
type Roster = { shifts: { assignments: { id: number; status: string; cancelRequest: { reason: string; late: boolean } | null }[] }[] };
type Dash = { cancelRequests: { assignmentId: number; reason: string; late: boolean }[] };
const row = (id: number) =>
  env.DB.prepare(`SELECT status, cancel_reason AS cancelReason, cancel_request_at AS requestAt FROM assignments WHERE id = ?1`)
    .bind(id)
    .first<{ status: string; cancelReason: string | null; requestAt: string | null }>();

describe("can't make it requests", () => {
  it('request_shows_on_roster_dashboard_and_my_assignments', async () => {
    const s = await seed(inHours(72), inHours(76));
    expect((await ask(s.assignmentId, s.member)).status).toBe(200);

    const roster = await get<Roster>(`/events/${s.eventId}/roster`, adviser);
    expect(roster.shifts[0].assignments[0].cancelRequest).toEqual({ at: expect.any(String), reason: 'Exam moved', late: false });
    const dash = await get<Dash>('/reports/dashboard', adviser);
    expect(dash.cancelRequests.find((r) => r.assignmentId === s.assignmentId)).toMatchObject({ reason: 'Exam moved', late: false });
    const mine = await get<{ upcoming: { assignmentId: number; cancelRequested: boolean; status: string }[] }>('/me/assignments', s.member);
    expect(mine.upcoming.find((a) => a.assignmentId === s.assignmentId)).toMatchObject({ cancelRequested: true, status: 'assigned' });
    const audit = await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'assignment.cancel_request' AND entity_id = ?1`).bind(s.assignmentId).first<{ n: number }>();
    expect(audit!.n).toBe(1);
  });

  it('under_24_hours_is_late', async () => {
    const s = await seed(inHours(5), inHours(9));
    await ask(s.assignmentId, s.member);
    const dash = await get<Dash>('/reports/dashboard', adviser);
    expect(dash.cancelRequests.find((r) => r.assignmentId === s.assignmentId)!.late).toBe(true);
  });

  it('refused_once_the_shift_started_twice_or_for_someone_else', async () => {
    const started = await seed(inHours(-1), inHours(3));
    expect((await ask(started.assignmentId, started.member)).status).toBe(409);

    const s = await seed(inHours(48), inHours(52));
    expect((await ask(s.assignmentId, s.member)).status).toBe(200);
    expect((await ask(s.assignmentId, s.member)).status).toBe(409);

    const other = await signIn(env);
    expect((await ask(s.assignmentId, other.headers)).status).toBe(404);
    const draft = await seed(inHours(48), inHours(52), 'draft');
    expect((await ask(draft.assignmentId, draft.member)).status).toBe(404);
    expect((await ask(s.assignmentId, s.member, 'x')).status).toBe(400); // reason too short
  });

  it('adviser_keeps_member_then_member_can_ask_again', async () => {
    const s = await seed(inHours(48), inHours(52));
    await ask(s.assignmentId, s.member);
    expect((await post(`/assignments/${s.assignmentId}/cancel-request/reject`, s.member)).status).toBe(403);
    expect((await post(`/assignments/${s.assignmentId}/cancel-request/reject`, adviser)).status).toBe(200);
    expect(await row(s.assignmentId)).toMatchObject({ status: 'assigned', requestAt: null });
    expect((await post(`/assignments/${s.assignmentId}/cancel-request/reject`, adviser)).status).toBe(409); // nothing pending
    expect((await ask(s.assignmentId, s.member)).status).toBe(200);
  });

  it('adviser_confirms_with_a_normal_cancel', async () => {
    const s = await seed(inHours(48), inHours(52));
    await ask(s.assignmentId, s.member);
    expect((await post(`/assignments/${s.assignmentId}/cancel`, adviser, { reason: "Can't make it: Exam moved" })).status).toBe(200);
    expect(await row(s.assignmentId)).toMatchObject({ status: 'cancelled', cancelReason: "Can't make it: Exam moved" });
    const dash = await get<Dash>('/reports/dashboard', adviser);
    expect(dash.cancelRequests.some((r) => r.assignmentId === s.assignmentId)).toBe(false);
  });
});
