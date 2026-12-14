import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import type { EventDTO, TagDTO } from '../../shared/events';
import type { LeadRoleDTO } from '../../shared/lead-roles';
import { signIn } from './helpers/auth';

type User = Awaited<ReturnType<typeof signIn>>;
type Roster = { shifts: { shiftId: number; assignments: Record<string, unknown>[] }[] };
const NOW = new Date().toISOString();
let adviser: User;
let member: User;
let lead: User; // Production Lead: any Production shift, Ambassadors shifts on video shoots, attendance
let crew: User; // Crew Lead: any Production shift, no attendance
let termId: number;
let amb: number;
let prod: number;
let video: number;

function call(method: string, path: string, body?: unknown, as: User = adviser) {
  const h = new Headers(as.headers);
  if (body !== undefined) h.set('content-type', 'application/json');
  return SELF.fetch(`http://x/api${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const json = async <T,>(res: Response | Promise<Response>) => (await (await res).json()) as T;

async function role(body: object) {
  const res = await call('POST', '/lead-roles', body);
  expect(res.status, await res.clone().text()).toBe(201);
  return json<LeadRoleDTO>(res);
}
async function leadWith(roleId: number) {
  const u = await signIn(env);
  expect((await call('PUT', `/members/${u.memberId}/lead-roles`, { roleIds: [roleId] })).status).toBe(200);
  return u;
}

beforeAll(async () => {
  adviser = await signIn(env, { role: 'adviser' });
  member = await signIn(env);
  termId = (await env.DB.prepare(`INSERT INTO terms (name, start_date, end_date, is_active, created_at) VALUES ('2027 L', '2026-01-04', '2027-06-30', 1, ?1) RETURNING id`)
    .bind(NOW)
    .first<{ id: number }>())!.id;
  const team = async (name: string) => (await env.DB.prepare(`SELECT id FROM teams WHERE name = ?1`).bind(name).first<{ id: number }>())!.id;
  [amb, prod] = [await team('Ambassadors'), await team('Production')];
  video = (await json<TagDTO>(call('POST', '/tags', { name: 'Video shoot' }))).id;
  const production = await role({ name: 'Production Lead', canAttendance: true, staffing: [{ teamId: prod, tagId: null }, { teamId: amb, tagId: video }] });
  lead = await leadWith(production.id);
  crew = await leadWith((await role({ name: 'Crew Lead', staffing: [{ teamId: prod, tagId: null }] })).id);
});

/** An onboarded member of `teams` with a submitted schedule for the term. */
async function volunteer(teams: string[]) {
  const m = await signIn(env, { teams });
  await env.DB.prepare(`INSERT INTO class_schedules (member_id, term_id, submitted_at, updated_at) VALUES (?1, ?2, ?3, ?3)`).bind(m.memberId, termId, NOW).run();
  return m.memberId!;
}

let day = 0;
/** A draft event with an Ambassadors shift and a Production shift, on its own day. */
async function event(tagIds: number[] = [], teams = [amb, prod]): Promise<EventDTO> {
  const d = `2027-04-${String(++day).padStart(2, '0')}`;
  const shifts = teams.map((teamId) => ({ label: teamId === amb ? 'Ambassadors desk' : 'Camera', startAt: `${d}T08:00`, endAt: `${d}T12:00`, requiredVolunteers: 3, teamId }));
  const res = await call('POST', '/events', { title: `Event ${day}`, shifts, tagIds });
  expect(res.status, await res.clone().text()).toBe(201);
  return json<EventDTO>(res);
}
const shiftOf = (e: EventDTO, teamId: number) => e.shifts.find((s) => s.teamId === teamId)!.id;
const assign = (e: EventDTO, shiftId: number, memberIds: number[], as: User, version = e.version) =>
  call('POST', `/events/${e.id}/assignments`, { source: 'manual', expectedVersion: version, items: [{ shiftId, memberIds }] }, as);
const emailOf = async (id: number) => (await env.DB.prepare(`SELECT email FROM members WHERE id = ?1`).bind(id).first<{ email: string }>())!.email;
const versionOf = async (id: number) => (await json<EventDTO>(call('GET', `/events/${id}`))).version;

describe('lead staffing', () => {
  it('a_lead_sees_drafts_they_can_staff_with_what_they_can_do', async () => {
    const tagged = await event([video]);
    const plain = await event();
    const ambOnly = await event([], [amb]);

    const seen = await json<EventDTO>(call('GET', `/events/${tagged.id}`, undefined, lead));
    expect(seen.can).toEqual({ edit: false, staffShiftIds: [shiftOf(tagged, amb), shiftOf(tagged, prod)], attendanceShiftIds: [shiftOf(tagged, amb), shiftOf(tagged, prod)], aiShiftIds: [] });
    expect((await json<EventDTO>(call('GET', `/events/${plain.id}`, undefined, lead))).can.staffShiftIds).toEqual([shiftOf(plain, prod)]);
    expect((await json<EventDTO>(call('GET', `/events/${plain.id}`, undefined, crew))).can).toEqual({ edit: false, staffShiftIds: [shiftOf(plain, prod)], attendanceShiftIds: [], aiShiftIds: [] });
    expect((await call('GET', `/events/${ambOnly.id}`, undefined, lead)).status).toBe(404);
    expect((await call('GET', `/events/${plain.id}`, undefined, member)).status).toBe(404);
    expect((await json<EventDTO>(call('GET', `/events/${plain.id}`))).can).toEqual({ edit: true, staffShiftIds: plain.shifts.map((s) => s.id), attendanceShiftIds: plain.shifts.map((s) => s.id), aiShiftIds: plain.shifts.map((s) => s.id) });

    const ids = async (path: string, as: User) => (await json<{ items: EventDTO[] }>(call('GET', path, undefined, as))).items.map((e) => e.id);
    const managed = await ids('/events?manage=1', lead);
    expect([tagged.id, plain.id, ambOnly.id].filter((id) => managed.includes(id))).toEqual([tagged.id, plain.id]);
    expect((await ids('/events', lead)).includes(ambOnly.id)).toBe(false);
    expect((await ids('/events', member)).some((id) => [tagged.id, plain.id].includes(id))).toBe(false);
    expect(await ids('/events?manage=1', member)).toEqual([]);
  });

  it('a_lead_adds_people_only_to_shifts_they_can_staff', async () => {
    const e = await event();
    const [cam, desk] = [shiftOf(e, prod), shiftOf(e, amb)];
    const [p, a] = [await volunteer(['Production']), await volunteer(['Ambassadors'])];

    const candidates = await call('GET', `/events/${e.id}/candidates?shiftId=${cam}`, undefined, lead);
    expect(candidates.status).toBe(200);
    expect((await json<{ items: { member: { id: number } }[] }>(candidates)).items.map((i) => i.member.id)).toContain(p);
    const refused = await call('GET', `/events/${e.id}/candidates?shiftId=${desk}`, undefined, lead);
    expect([refused.status, (await json<{ error: { message: string } }>(refused)).error.message]).toEqual([403, "Your role can't staff Ambassadors desk"]);

    // Search finds other teams' members for staff (marked NOT_ON_TEAM) but never for leads.
    const found = async (as: User) => {
      const q = new URLSearchParams({ shiftId: String(cam), search: await emailOf(a) });
      return (await json<{ items: { member: { id: number } }[] }>(call('GET', `/events/${e.id}/candidates?${q}`, undefined, as))).items.map((i) => i.member.id);
    };
    expect(await found(adviser)).toEqual([a]);
    expect(await found(lead)).toEqual([]);

    expect((await assign(e, desk, [a], lead)).status).toBe(403);
    expect((await assign(e, cam, [p], lead)).status).toBe(201);
    const audit = await env.DB.prepare(`SELECT actor_id AS actor FROM audit_log WHERE action = 'assignment.create' AND json_extract(data_json, '$.memberId') = ?1`)
      .bind(p)
      .first<{ actor: number }>();
    expect(audit!.actor).toBe(lead.memberId);
  });

  it('roster_details_only_on_shifts_the_lead_can_staff', async () => {
    const e = await event();
    const [cam, desk] = [shiftOf(e, prod), shiftOf(e, amb)];
    const [p, a] = [await volunteer(['Production']), await volunteer(['Ambassadors'])];
    expect((await assign(e, desk, [a], adviser)).status).toBe(201);
    expect((await assign(e, cam, [p], adviser, await versionOf(e.id))).status).toBe(201);

    const roster = await json<Roster>(call('GET', `/events/${e.id}/roster`, undefined, lead));
    const byShift = (id: number) => roster.shifts.find((s) => s.shiftId === id)!.assignments;
    expect(byShift(cam)[0]).toMatchObject({ memberId: p, status: 'assigned', source: 'manual' });
    expect(Object.keys(byShift(desk)[0])).toEqual(['name']);
    // A plain member can't see a draft's roster at all.
    expect((await call('GET', `/events/${e.id}/roster`, undefined, member)).status).toBe(404);
  });

  it('a_lead_removes_people_on_their_shifts_but_cant_answer_cant_make_it_requests', async () => {
    const e = await event();
    const [cam, desk] = [shiftOf(e, prod), shiftOf(e, amb)];
    const [p1, p2, a] = [await volunteer(['Production']), await volunteer(['Production']), await volunteer(['Ambassadors'])];
    expect((await assign(e, desk, [a], adviser)).status).toBe(201);
    expect((await assign(e, cam, [p1, p2], adviser, await versionOf(e.id))).status).toBe(201);
    const id = async (m: number) => (await env.DB.prepare(`SELECT id FROM assignments WHERE member_id = ?1 AND event_id = ?2`).bind(m, e.id).first<{ id: number }>())!.id;
    const cancel = async (m: number, as: User) => (await call('POST', `/assignments/${await id(m)}/cancel`, { reason: 'Moved to another shoot' }, as)).status;

    expect(await cancel(a, lead)).toBe(403);
    expect(await cancel(p1, member)).toBe(403);
    expect(await cancel(p1, lead)).toBe(200);

    await env.DB.prepare(`UPDATE assignments SET cancel_request_at = ?2, cancel_request_reason = 'Exam' WHERE id = ?1`).bind(await id(p2), NOW).run();
    expect(await cancel(p2, lead)).toBe(403);
    expect((await call('POST', `/assignments/${await id(p2)}/cancel-request/reject`, undefined, lead)).status).toBe(403);
    expect(await cancel(p2, adviser)).toBe(200);
  });

  it('attendance_needs_a_role_with_attendance_covering_that_shift', async () => {
    // Attendance needs ended shifts, which the API refuses to staff, so this event is seeded with SQL.
    const ev = (await env.DB.prepare(
      `INSERT INTO events (term_id, title, start_at, end_at, status, created_by, created_at, updated_at) VALUES (?1, 'Ended', '2026-01-10T08:00', '2026-01-10T12:00', 'published', ?2, ?3, ?3) RETURNING id`,
    )
      .bind(termId, adviser.memberId, NOW)
      .first<{ id: number }>())!.id;
    const mark = async (teamId: number, as: User) => {
      const shift = (await env.DB.prepare(
        `INSERT INTO shifts (event_id, label, start_at, end_at, required_volunteers, team_id, position, created_at, updated_at) VALUES (?1, ?2, '2026-01-10T08:00', '2026-01-10T12:00', 5, ?3, 1, ?4, ?4) RETURNING id`,
      )
        .bind(ev, `Shift ${teamId}-${as.memberId}`, teamId, NOW)
        .first<{ id: number }>())!.id;
      const a = (await env.DB.prepare(
        `INSERT INTO assignments (event_id, shift_id, member_id, status, source, assigned_by, assigned_at) VALUES (?1, ?2, ?3, 'assigned', 'manual', ?4, ?5) RETURNING id`,
      )
        .bind(ev, shift, (await signIn(env)).memberId, adviser.memberId, NOW)
        .first<{ id: number }>())!.id;
      return (await call('PUT', `/events/${ev}/attendance`, { entries: [{ assignmentId: a, status: 'attended' }] }, as)).status;
    };
    expect(await mark(prod, lead)).toBe(200);
    expect(await mark(amb, lead)).toBe(403); // untagged event: Ambassadors shifts aren't theirs
    expect(await mark(prod, crew)).toBe(403); // can staff it, but the role has no attendance
    expect(await mark(prod, member)).toBe(403);
  });

  it('a_deactivated_role_takes_the_powers_away', async () => {
    const r = await role({ name: 'Temp Lead', staffing: [{ teamId: prod, tagId: null }] });
    const temp = await leadWith(r.id);
    const e = await event();
    const cam = shiftOf(e, prod);
    expect((await call('GET', `/events/${e.id}/candidates?shiftId=${cam}`, undefined, temp)).status).toBe(200);
    expect((await call('PATCH', `/lead-roles/${r.id}`, { active: false })).status).toBe(200);
    expect((await call('GET', `/events/${e.id}/candidates?shiftId=${cam}`, undefined, temp)).status).toBe(403);
    expect((await assign(e, cam, [await volunteer(['Production'])], temp)).status).toBe(403);
    expect((await call('GET', `/events/${e.id}`, undefined, temp)).status).toBe(404);
  });

  it('a_lead_cant_approve_someone_elses_assignai_session', async () => {
    const e = await event();
    const sid = (await env.DB.prepare(
      `INSERT INTO ai_sessions (event_id, created_by, constraints_json, scope_json, created_at, updated_at) VALUES (?1, ?2, ?3, '{"shiftIds":[]}', ?4, ?4) RETURNING id`,
    )
      .bind(e.id, adviser.memberId, JSON.stringify({ groups: [], priorities: [], teamMode: 'per_shift', allowClassConflicts: true }), NOW)
      .first<{ id: number }>())!.id;
    const res = await call(
      'POST',
      `/events/${e.id}/assignments`,
      { source: 'ai', aiSessionId: sid, expectedVersion: e.version, items: [{ shiftId: shiftOf(e, prod), memberIds: [await volunteer(['Production'])] }] },
      lead,
    );
    expect(res.status).toBe(404);
  });
});
