import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import type { MemberDetail, MemberListItem, TeamDTO, TeamRef } from '../../shared/api';
import { signIn, testHelpers } from './helpers/auth';

type User = Awaited<ReturnType<typeof signIn>>;
let adviser: User;
let member: User;
let ambassadors: number;
let production: number;

beforeAll(async () => {
  adviser = await signIn(env, { role: 'adviser' });
  member = await signIn(env);
  const id = async (name: string) => (await env.DB.prepare(`SELECT id FROM teams WHERE name = ?1`).bind(name).first<{ id: number }>())!.id;
  ambassadors = await id('Ambassadors');
  production = await id('Production');
});

function call(method: string, path: string, body?: unknown, as: User = adviser) {
  const h = new Headers(as.headers);
  if (body !== undefined) h.set('content-type', 'application/json');
  return SELF.fetch(`http://x/api${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const json = async <T,>(res: Response | Promise<Response>) => (await (await res).json()) as T;
const teamsOf = async (memberId: number) =>
  (await env.DB.prepare(`SELECT t.name FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.member_id = ?1 ORDER BY t.name`).bind(memberId).all<{ name: string }>()).results.map(
    (r) => r.name,
  );

describe('teams', () => {
  it('migration_seeds_ambassadors_and_production', async () => {
    const teams = await json<TeamDTO[]>(call('GET', '/teams', undefined, member));
    expect(teams.map((t) => t.name)).toEqual(expect.arrayContaining(['Ambassadors', 'Production']));
    expect(teams.every((t) => t.active)).toBe(true);
    // Test members join Ambassadors on approval, like a real approval.
    expect(await teamsOf(member.memberId!)).toEqual(['Ambassadors']);
  });

  it('staff_create_rename_and_deactivate_teams', async () => {
    const created = await call('POST', '/teams', { name: 'Photography' });
    expect(created.status).toBe(201);
    const team = (await created.json()) as TeamDTO;
    expect(team).toMatchObject({ name: 'Photography', active: true, memberCount: 0 });
    expect((await call('POST', '/teams', { name: 'photography' })).status).toBe(409); // names are case-insensitive

    expect(await json(call('PATCH', `/teams/${team.id}`, { name: 'Photo & Video' }))).toMatchObject({ name: 'Photo & Video' });
    expect((await call('PATCH', `/teams/${team.id}`, { name: 'Production' })).status).toBe(409);
    expect(await json(call('PATCH', `/teams/${team.id}`, { active: false }))).toMatchObject({ active: false });
    expect((await json<TeamDTO[]>(call('GET', '/teams'))).some((t) => t.id === team.id)).toBe(false);
    expect((await json<TeamDTO[]>(call('GET', '/teams?all=1'))).some((t) => t.id === team.id)).toBe(true);
    expect((await call('PATCH', '/teams/999999', { active: true })).status).toBe(404);

    const audit = await env.DB.prepare(`SELECT action FROM audit_log WHERE entity_type = 'team' AND entity_id = ?1 ORDER BY id`).bind(team.id).all<{ action: string }>();
    expect(audit.results.map((r) => r.action)).toEqual(['team.create', 'team.update', 'team.update']);
  });

  it('members_cannot_manage_teams', async () => {
    expect((await call('POST', '/teams', { name: 'Sneaky' }, member)).status).toBe(403);
    expect((await call('PATCH', `/teams/${production}`, { active: false }, member)).status).toBe(403);
    expect((await call('GET', '/teams?all=1', undefined, member)).status).toBe(403);
    expect((await call('PUT', `/members/${member.memberId}/teams`, { teamIds: [production] }, member)).status).toBe(403);
  });
});

describe('PUT /api/members/:id/teams', () => {
  it('sets_teams_shows_them_and_audits_once', async () => {
    const m = await signIn(env);
    const res = await call('PUT', `/members/${m.memberId}/teams`, { teamIds: [production, ambassadors] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as TeamRef[]).map((t) => t.name)).toEqual(['Ambassadors', 'Production']);

    expect(await json(call('PUT', `/members/${m.memberId}/teams`, { teamIds: [production] }))).toEqual([{ id: production, name: 'Production' }]);
    expect((await json<MemberDetail>(call('GET', `/members/${m.memberId}`))).teams).toEqual([{ id: production, name: 'Production' }]);
    expect((await call('PUT', `/members/${m.memberId}/teams`, { teamIds: [production] })).status).toBe(200); // no change, no audit row

    const audit = await env.DB.prepare(`SELECT data_json FROM audit_log WHERE action = 'member.teams_change' AND entity_id = ?1 ORDER BY id`).bind(m.memberId).all<{ data_json: string }>();
    expect(audit.results.map((r) => JSON.parse(r.data_json))).toEqual([
      { from: ['Ambassadors'], to: ['Ambassadors', 'Production'] },
      { from: ['Ambassadors', 'Production'], to: ['Production'] },
    ]);
  });

  it('list_filters_by_team_and_no_team', async () => {
    const prod = await signIn(env, { teams: ['Production'] });
    const none = await signIn(env, { teams: [] });
    const ids = async (q: string) => (await json<{ items: MemberListItem[] }>(call('GET', `/members?pageSize=100&${q}`))).items;
    const inProduction = await ids(`team=${production}`);
    expect(inProduction.find((i) => i.id === prod.memberId)).toMatchObject({ teams: ['Production'] });
    expect(inProduction.some((i) => i.id === none.memberId)).toBe(false);
    const noTeam = await ids('team=none');
    expect(noTeam.find((i) => i.id === none.memberId)).toMatchObject({ teams: [] });
    expect(noTeam.some((i) => i.id === prod.memberId)).toBe(false);
  });

  it('refuses_unknown_teams_missing_and_erased_members', async () => {
    const m = await signIn(env);
    expect((await call('PUT', `/members/${m.memberId}/teams`, { teamIds: [999999] })).status).toBe(422);
    expect((await call('PUT', '/members/999999/teams', { teamIds: [] })).status).toBe(404);
    expect((await call('POST', `/members/${m.memberId}/erase`, { confirmEmail: m.email })).status).toBe(200);
    expect(await teamsOf(m.memberId!)).toEqual([]); // erasure removes memberships too
    expect((await call('PUT', `/members/${m.memberId}/teams`, { teamIds: [production] })).status).toBe(409);
  });
});

describe('teams chosen at approval', () => {
  it('approve_puts_a_new_member_in_the_chosen_teams', async () => {
    const pending = await signIn(env, { access: 'pending' });
    const { id } = (await env.DB.prepare(`SELECT id FROM access_requests WHERE email = ?1`).bind(pending.email).first<{ id: number }>())!;
    expect((await call('POST', `/access-requests/${id}/approve`, { role: 'member', teamIds: [production] })).status).toBe(200);
    const row = await env.DB.prepare(`SELECT id FROM members WHERE email = ?1`).bind(pending.email).first<{ id: number }>();
    expect(await teamsOf(row!.id)).toEqual(['Production']);
  });

  it('staff_approvals_join_no_team', async () => {
    const pending = await signIn(env, { access: 'pending' });
    const { id } = (await env.DB.prepare(`SELECT id FROM access_requests WHERE email = ?1`).bind(pending.email).first<{ id: number }>())!;
    expect((await call('POST', `/access-requests/${id}/approve`, { role: 'adviser', teamIds: [production] })).status).toBe(200);
    const row = await env.DB.prepare(`SELECT id FROM members WHERE email = ?1`).bind(pending.email).first<{ id: number }>();
    expect(await teamsOf(row!.id)).toEqual([]);
  });

  it('bulk_pre_approval_applies_teams_on_first_sign_in_skipping_inactive_ones', async () => {
    const closed = await json<TeamDTO>(call('POST', '/teams', { name: 'Closed team' }));
    await call('PATCH', `/teams/${closed.id}`, { active: false });
    const email = 'bulk-teams@umindanao.edu.ph';
    expect((await call('POST', '/access-requests/bulk', { emails: [email], role: 'member', teamIds: [production, closed.id] })).status).toBe(200);
    const test = await testHelpers(env);
    await test.saveUser(test.createUser({ email })); // first sign-in → resolveAccess → member row
    const row = await env.DB.prepare(`SELECT id FROM members WHERE email = ?1`).bind(email).first<{ id: number }>();
    expect(await teamsOf(row!.id)).toEqual(['Production']);
  });
});
