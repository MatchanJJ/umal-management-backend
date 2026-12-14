import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { getDb } from '../../server/db/client';
import { hardRuleAudit } from '../../server/services/hard-rule-audit';
import type { EventDTO } from '../../shared/events';
import type { FairnessReport } from '../../shared/reports';
import { signIn } from './helpers/auth';

const NOW = '2026-01-01T00:00:00.000Z';
let adviser: Headers;
let termId: number;
let amb: number;
let prod: number;

beforeAll(async () => {
  adviser = (await signIn(env, { role: 'adviser' })).headers;
  termId = (await env.DB.prepare(`INSERT INTO terms (name, start_date, end_date, is_active, created_at) VALUES ('2027 A', '2027-01-04', '2027-06-30', 1, ?1) RETURNING id`)
    .bind(NOW)
    .first<{ id: number }>())!.id;
  const id = async (name: string) => (await env.DB.prepare(`SELECT id FROM teams WHERE name = ?1`).bind(name).first<{ id: number }>())!.id;
  [amb, prod] = [await id('Ambassadors'), await id('Production')];
});

function call(method: string, path: string, body?: unknown) {
  const h = new Headers(adviser);
  if (body !== undefined) h.set('content-type', 'application/json');
  return SELF.fetch(`http://x/api${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const json = async <T,>(res: Response | Promise<Response>) => (await (await res).json()) as T;

/** An onboarded member of `teams` with a submitted schedule for the term. */
async function volunteer(teams: string[], name = 'Vol') {
  const m = await signIn(env, { teams });
  await env.DB.batch([
    env.DB.prepare(`UPDATE members SET first_name = ?2 WHERE id = ?1`).bind(m.memberId, name),
    env.DB.prepare(`INSERT INTO class_schedules (member_id, term_id, submitted_at, updated_at) VALUES (?1, ?2, ?3, ?3)`).bind(m.memberId, termId, NOW),
  ]);
  return m.memberId!;
}

const shift = (label: string, day: string, teamId: number, extra: object = {}) => ({
  label,
  startAt: `2027-03-${day}T08:00`,
  endAt: `2027-03-${day}T12:00`,
  requiredVolunteers: 3,
  teamId,
  ...extra,
});
async function event(shifts: object[]): Promise<EventDTO> {
  const res = await call('POST', '/events', { title: 'Shoot', shifts });
  expect(res.status, await res.clone().text()).toBe(201);
  return json<EventDTO>(res);
}
const assign = (e: EventDTO, shiftId: number, memberIds: number[]) =>
  call('POST', `/events/${e.id}/assignments`, { source: 'manual', expectedVersion: e.version, items: [{ shiftId, memberIds }] });

describe('shift teams', () => {
  it('ambassadors_is_team_1_which_other_api_tests_use', () => {
    expect(amb).toBe(1);
  });

  it('shifts_carry_their_team', async () => {
    const e = await event([shift('Ambassadors desk', '04', amb), shift('Camera', '04', prod)]);
    expect(e.shifts.map((s) => [s.label, s.teamId, s.teamName])).toEqual([
      ['Ambassadors desk', amb, 'Ambassadors'],
      ['Camera', prod, 'Production'],
    ]);
  });

  it('team_is_required_on_every_shift_400', async () => {
    const noTeam = { ...shift('A', '05', amb), teamId: undefined }; // dropped by JSON.stringify
    expect((await call('POST', '/events', { title: 'X', shifts: [noTeam] })).status).toBe(400);
    expect((await call('POST', '/events', { title: 'X', startAt: '2027-03-05T08:00', endAt: '2027-03-05T12:00', requiredVolunteers: 2 })).status).toBe(400);
    const e = await event([shift('A', '05', amb)]);
    const daily = { fromDate: '2027-03-05', toDate: '2027-03-06', startTime: '08:00', endTime: '12:00', requiredVolunteers: 2, expectedVersion: e.version };
    expect((await call('POST', `/events/${e.id}/shifts/daily`, daily)).status).toBe(400);
  });

  it('unknown_or_inactive_team_422_but_an_existing_shift_keeps_a_deactivated_team', async () => {
    expect((await call('POST', '/events', { title: 'X', shifts: [shift('A', '06', 999)] })).status).toBe(422);
    const old = (await json<{ id: number }>(call('POST', '/teams', { name: 'Old crew' }))).id;
    const e = await event([shift('A', '06', old)]);
    expect((await call('PATCH', `/teams/${old}`, { active: false })).status).toBe(200);

    expect((await call('POST', '/events', { title: 'X', shifts: [shift('A', '06', old)] })).status).toBe(422);
    const keep = e.shifts.map(({ id, label, startAt, endAt, requiredVolunteers, teamId }) => ({ id, label, startAt, endAt, requiredVolunteers, teamId }));
    const added = await call('PATCH', `/events/${e.id}`, { shifts: [...keep, shift('B', '06', old, { startAt: '2027-03-06T13:00', endAt: '2027-03-06T15:00' })], expectedVersion: e.version });
    expect([added.status, (await json<{ error: { message: string } }>(added)).error.message]).toEqual([422, 'B: pick an active team']);
    const kept = await call('PATCH', `/events/${e.id}`, { title: 'Renamed', shifts: keep, expectedVersion: e.version });
    expect(kept.status).toBe(200);
  });

  it('staffed_shift_cannot_change_team_409', async () => {
    const e = await event([shift('A', '08', amb)]);
    expect((await assign(e, e.shifts[0].id, [await volunteer(['Ambassadors'])])).status).toBe(201);
    const s = e.shifts[0];
    const res = await call('PATCH', `/events/${e.id}`, {
      shifts: [{ id: s.id, label: s.label, startAt: s.startAt, endAt: s.endAt, requiredVolunteers: s.requiredVolunteers, teamId: prod }],
      expectedVersion: e.version + 1,
    });
    expect([res.status, (await json<{ error: { code: string } }>(res)).error.code]).toEqual([409, 'SHIFT_HAS_ASSIGNMENTS']);
  });

  it('daily_helper_puts_every_day_on_the_team', async () => {
    const e = await event([shift('A', '09', amb)]);
    const after = await json<EventDTO>(
      call('POST', `/events/${e.id}/shifts/daily`, { fromDate: '2027-03-09', toDate: '2027-03-10', startTime: '08:00', endTime: '12:00', requiredVolunteers: 2, teamId: prod, expectedVersion: e.version }),
    );
    expect(after.shifts.map((s) => [s.label, s.teamName])).toEqual([
      ['Day 1', 'Production'],
      ['Day 2', 'Production'],
    ]);
  });

  it('candidates_list_only_the_shift_team_and_a_search_explains_the_rest', async () => {
    const e = await event([shift('Camera', '11', prod)]);
    const [p, both, a] = [await volunteer(['Production'], 'Pia'), await volunteer(['Ambassadors', 'Production'], 'Bo'), await volunteer(['Ambassadors'], 'Zed')];
    type Items = { items: { member: { id: number }; eligibility: { hard: string[] } }[] };
    const ids = (await json<Items>(call('GET', `/events/${e.id}/candidates?shiftId=${e.shifts[0].id}`))).items.map((i) => i.member.id);
    expect(ids).toEqual(expect.arrayContaining([p, both]));
    expect(ids).not.toContain(a);
    const found = await json<Items>(call('GET', `/events/${e.id}/candidates?shiftId=${e.shifts[0].id}&search=zed`));
    expect(found.items.find((i) => i.member.id === a)?.eligibility.hard).toEqual(['NOT_ON_TEAM']);
  });

  it('adding_someone_from_another_team_422_NOT_ON_TEAM', async () => {
    const e = await event([shift('Camera', '12', prod)]);
    const [a, both] = [await volunteer(['Ambassadors']), await volunteer(['Ambassadors', 'Production'])];
    const res = await assign(e, e.shifts[0].id, [a, both]);
    expect(res.status).toBe(422);
    expect((await json<{ error: { details: unknown } }>(res)).error.details).toEqual([{ shiftId: e.shifts[0].id, memberId: a, reasons: ['NOT_ON_TEAM'] }]);
    expect((await assign(e, e.shifts[0].id, [both])).status).toBe(201);
  });

  it('leaving_the_team_after_being_assigned_is_not_a_hard_rule_violation', async () => {
    const e = await event([shift('Camera', '15', prod)]);
    const p = await volunteer(['Production']);
    expect((await assign(e, e.shifts[0].id, [p])).status).toBe(201);
    expect((await call('PUT', `/members/${p}/teams`, { teamIds: [amb] })).status).toBe(200);
    const flagged = (await hardRuleAudit(getDb(env))).filter((v) => v.memberId === p);
    expect(flagged).toEqual([]);
  });

  it('fairness_team_filter_counts_only_that_teams_members_and_shifts', async () => {
    // Amb desk 4 h, Camera 2 h, same day, no overlap.
    const e = await event([shift('Desk', '18', amb), shift('Camera', '18', prod, { startAt: '2027-03-18T13:00', endAt: '2027-03-18T15:00' })]);
    const [a, both] = [await volunteer(['Ambassadors']), await volunteer(['Ambassadors', 'Production'])];
    const [desk, camera] = e.shifts;
    expect((await assign(e, desk.id, [a, both])).status).toBe(201);
    expect((await assign({ ...e, version: e.version + 1 }, camera.id, [both])).status).toBe(201);

    const report = (teamId?: number) => json<FairnessReport>(call('GET', `/reports/fairness?termId=${termId}${teamId ? `&teamId=${teamId}` : ''}`));
    const hours = (r: FairnessReport, id: number) => r.members.find((m) => m.memberId === id)?.hours;
    const [all, production, ambassadors] = [await report(), await report(prod), await report(amb)];
    expect([hours(all, a), hours(all, both)]).toEqual([4, 6]);
    expect([hours(production, a), hours(production, both)]).toEqual([undefined, 2]);
    expect([hours(ambassadors, a), hours(ambassadors, both)]).toEqual([4, 4]);
    const csv = await (await call('GET', `/reports/fairness.csv?termId=${termId}&teamId=${prod}`)).text();
    expect(csv).toContain(`${both},`);
    expect(csv).not.toContain(`\r\n${a},`);
  });
});
