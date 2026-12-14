import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Provider } from '../../server/ai/interpret';
import { app } from '../../server/app';
import type { AppEnv, Env } from '../../server/env';
import type { SessionResponse, TurnResponse } from '../../shared/ai';
import { emptyGroup } from '../../shared/constraints';
import type { EventDTO } from '../../shared/events';
import type { LeadRoleDTO } from '../../shared/lead-roles';
import { signIn } from './helpers/auth';

// Fake LLM injected through c.var.aiProviders, as in ai-routes.test.ts.
const llm = { calls: 0 };
const constraints = { groups: [{ ...emptyGroup(), count: 1 }], allowClassConflicts: false, priorities: [], teamMode: 'per_shift' as const };
const fakeLlm: Provider = {
  name: 'gemini',
  model: 'fake',
  async generate() {
    llm.calls++;
    return { kind: 'update', constraints, reply: 'One volunteer.', assumptions: [] };
  },
};
const testApp = new Hono<AppEnv>()
  .use(async (c, next) => {
    c.set('aiProviders', [fakeLlm]);
    await next();
  })
  .route('/', app);

type User = Awaited<ReturnType<typeof signIn>>;
const NOW = new Date().toISOString();
let adviser: User;
let member: User;
let lead: User; // AI Lead: any Production shift, with AssignAI
let crew: User; // Crew AI Lead: any Production shift, no AssignAI
let aiRole: number;
let amb: number;
let prod: number;

function call(method: string, path: string, body?: unknown, as: User = adviser, e: Env = env) {
  const h = new Headers(as.headers);
  if (body !== undefined) h.set('content-type', 'application/json');
  return testApp.request(`/api${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }, e);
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
  const termId = (await env.DB.prepare(`INSERT INTO terms (name, start_date, end_date, is_active, created_at) VALUES ('2027 AI', '2026-01-04', '2027-06-30', 1, ?1) RETURNING id`)
    .bind(NOW)
    .first<{ id: number }>())!.id;
  const team = async (name: string) => (await env.DB.prepare(`SELECT id FROM teams WHERE name = ?1`).bind(name).first<{ id: number }>())!.id;
  [amb, prod] = [await team('Ambassadors'), await team('Production')];
  aiRole = (await role({ name: 'AI Lead', canAssignai: true, staffing: [{ teamId: prod, tagId: null }] })).id;
  lead = await leadWith(aiRole);
  crew = await leadWith((await role({ name: 'Crew AI Lead', staffing: [{ teamId: prod, tagId: null }] })).id);
  for (const teams of [['Production'], ['Production'], ['Ambassadors']]) {
    const m = await signIn(env, { teams });
    await env.DB.prepare(`INSERT INTO class_schedules (member_id, term_id, submitted_at, updated_at) VALUES (?1, ?2, ?3, ?3)`).bind(m.memberId, termId, NOW).run();
  }
});

let day = 0;
/** A draft event with an Ambassadors shift and a Production shift, on its own day. */
async function event(teams = [amb, prod]): Promise<EventDTO> {
  const d = `2027-05-${String(++day).padStart(2, '0')}`;
  const shifts = teams.map((teamId) => ({ label: teamId === amb ? 'Ambassadors desk' : 'Camera', startAt: `${d}T08:00`, endAt: `${d}T12:00`, requiredVolunteers: 2, teamId }));
  const res = await call('POST', '/events', { title: `AI event ${day}`, shifts });
  expect(res.status, await res.clone().text()).toBe(201);
  return json<EventDTO>(res);
}
const shiftOf = (e: EventDTO, teamId: number) => e.shifts.find((s) => s.teamId === teamId)!.id;
const start = (e: EventDTO, as: User) => call('POST', `/events/${e.id}/ai-sessions`, undefined, as);
const scope = (shiftIds: number[]) => ({ pins: { include: [], exclude: [] }, scope: { shiftIds } });
const turn = (sessionId: number, shiftIds: number[], as: User, e: Env = env) => call('POST', `/ai-sessions/${sessionId}/turns`, { message: 'need 1', ...scope(shiftIds) }, as, e);
const edit = (sessionId: number, shiftIds: number[], as: User) => call('PUT', `/ai-sessions/${sessionId}/constraints`, { constraints, ...scope(shiftIds) }, as);
const turnsOf = async (sessionId: number) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ai_turns WHERE session_id = ?1`).bind(sessionId).first<{ n: number }>())!.n;

describe('lead AssignAI', () => {
  it('a_lead_runs_assignai_only_on_shifts_their_role_covers', async () => {
    const e = await event();
    const [desk, cam] = [shiftOf(e, amb), shiftOf(e, prod)];
    expect((await json<EventDTO>(call('GET', `/events/${e.id}`, undefined, lead))).can.aiShiftIds).toEqual([cam]);

    const s = await json<SessionResponse>(start(e, lead));
    expect(s.session.scope.shiftIds).toEqual([cam]);
    expect(s.result.perShift.map((x) => x.shiftId)).toEqual([cam]);

    const calls = llm.calls;
    const denied = await turn(s.session.id, [desk], lead);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { message: "Your role can't use AssignAI on Ambassadors desk" } });
    expect(llm.calls).toBe(calls); // refused before the AI is asked
    expect(await turnsOf(s.session.id)).toBe(0); // and the reserved turn is given back

    expect((await turn(s.session.id, [cam], lead)).status).toBe(200);
    expect((await edit(s.session.id, [desk, cam], lead)).status).toBe(403);
    const ranked = await edit(s.session.id, [cam], lead);
    expect(ranked.status).toBe(200);

    // Approving writes the picks through the lead's own session.
    const body = await json<TurnResponse>(ranked);
    const picks = body.result.perShift[0].result.picks.map((p) => p.memberId);
    expect(picks).toHaveLength(1);
    const approve = await call('POST', `/events/${e.id}/assignments`, { source: 'ai', aiSessionId: s.session.id, expectedVersion: body.eventVersion, items: [{ shiftId: cam, memberIds: picks }] }, lead);
    expect(approve.status, await approve.clone().text()).toBe(201);
  });

  it('assignai_needs_the_role_switch_and_a_covered_shift', async () => {
    const e = await event();
    expect((await json<EventDTO>(call('GET', `/events/${e.id}`, undefined, crew))).can.aiShiftIds).toEqual([]);
    expect((await start(e, crew)).status).toBe(403);
    expect((await start(e, member)).status).toBe(403);
    expect((await start(await event([amb]), lead)).status).toBe(403);
    expect((await start(e, adviser)).status).toBe(200);
  });

  it('turning_assignai_off_stops_an_open_session', async () => {
    const e = await event();
    const s = await json<SessionResponse>(start(e, lead));
    expect((await call('PATCH', `/lead-roles/${aiRole}`, { canAssignai: false })).status).toBe(200);
    try {
      expect((await turn(s.session.id, [shiftOf(e, prod)], lead)).status).toBe(403);
      const again = await json<SessionResponse>(call('GET', `/ai-sessions/${s.session.id}`, undefined, lead));
      expect([again.session.scope.shiftIds, again.result.perShift]).toEqual([[], []]);
    } finally {
      expect((await call('PATCH', `/lead-roles/${aiRole}`, { canAssignai: true })).status).toBe(200);
    }
  });

  it('a_leads_turn_stays_within_the_query_budget', async () => {
    const e = await event();
    const s = await json<SessionResponse>(start(e, lead));
    let statements = 0;
    const counting = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === 'prepare') return (sql: string) => (statements++, target.prepare(sql));
        const v = Reflect.get(target, prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const countingEnv = { ...env, DB: counting } as Env;
    // Baseline: the auth chain alone (a staff-only route refuses the lead right after it).
    expect((await call('GET', '/reports/fairness', undefined, lead, countingEnv)).status).toBe(403);
    const auth = statements;
    statements = 0;
    expect((await turn(s.session.id, [shiftOf(e, prod)], lead, countingEnv)).status).toBe(200);
    expect(statements - auth).toBeLessThanOrEqual(12);
  });
});
