import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../../server/app';
import type { AppEnv } from '../../server/env';
import type { Mail } from '../../server/services/email';
import type { EventDTO } from '../../shared/events';
import { signIn } from './helpers/auth';

// Capture sender injected through c.var.mailer, like the fake AI in ai-routes.test.ts.
const sent: Mail[] = [];
const testApp = new Hono<AppEnv>()
  .use(async (c, next) => {
    c.set('mailer', async (m) => void sent.push(m));
    await next();
  })
  .route('/', app);

type User = Awaited<ReturnType<typeof signIn>>;
const NOW = new Date().toISOString();
let adviser: User;
let termId: number;

function call(method: string, path: string, body?: unknown) {
  const h = new Headers(adviser.headers);
  if (body !== undefined) h.set('content-type', 'application/json');
  return testApp.request(`/api${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }, env);
}
const json = async <T,>(res: Response | Promise<Response>) => (await (await res).json()) as T;
/** Sending runs after the response, 600 ms apart: wait for `n` emails, then a little longer to catch extras. */
async function settle(n: number) {
  for (let i = 0; i < 50 && sent.length < n; i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 200));
  return sent.map((m) => [m.to, m.subject]);
}

beforeAll(async () => {
  adviser = await signIn(env, { role: 'adviser' });
  termId = (await env.DB.prepare(`INSERT INTO terms (name, start_date, end_date, is_active, created_at) VALUES ('2027 M', '2026-01-04', '2027-06-30', 1, ?1) RETURNING id`)
    .bind(NOW)
    .first<{ id: number }>())!.id;
});
beforeEach(() => void (sent.length = 0));

async function volunteer() {
  const m = await signIn(env);
  await env.DB.prepare(`INSERT INTO class_schedules (member_id, term_id, submitted_at, updated_at) VALUES (?1, ?2, ?3, ?3)`).bind(m.memberId, termId, NOW).run();
  return { id: m.memberId!, email: (await env.DB.prepare(`SELECT email FROM members WHERE id = ?1`).bind(m.memberId).first<{ email: string }>())!.email };
}
let day = 0;
async function event() {
  const d = `2027-06-${String(++day).padStart(2, '0')}`;
  const res = await call('POST', '/events', { title: `Fair ${day}`, venue: 'Gym', shifts: [{ label: 'Desk', startAt: `${d}T08:00`, endAt: `${d}T12:00`, requiredVolunteers: 3, teamId: 1 }] });
  expect(res.status, await res.clone().text()).toBe(201);
  return json<EventDTO>(res);
}
const assign = async (e: EventDTO, memberIds: number[]) => {
  const res = await call('POST', `/events/${e.id}/assignments`, { source: 'manual', expectedVersion: (await json<EventDTO>(call('GET', `/events/${e.id}`))).version, items: [{ shiftId: e.shifts[0].id, memberIds }] });
  expect(res.status, await res.clone().text()).toBe(201);
  return json<{ created: { id: number }[] }>(res);
};
const publish = async (e: EventDTO) =>
  expect((await call('PATCH', `/events/${e.id}`, { status: 'published', expectedVersion: (await json<EventDTO>(call('GET', `/events/${e.id}`))).version })).status).toBe(200);

describe('assignment emails', () => {
  it('a_draft_stays_quiet_until_published', async () => {
    const [a, e] = [await volunteer(), await event()];
    await assign(e, [a.id]);
    await publish(e);
    expect(await settle(1)).toEqual([[a.email, "You're on Fair 1: Desk"]]);
    expect(sent[0].ics).toContain('METHOD:PUBLISH');
  });

  it('assigning_and_cancelling_on_a_published_event_email_the_member', async () => {
    const [a, e] = [await volunteer(), await event()];
    await publish(e);
    const { created } = await assign(e, [a.id]);
    expect(await settle(1)).toEqual([[a.email, "You're on Fair 2: Desk"]]);

    expect((await call('POST', `/assignments/${created[0].id}/cancel`, { reason: 'Too many volunteers' })).status).toBe(200);
    await settle(2);
    expect(sent[1]).toMatchObject({ to: a.email, subject: "You're off Fair 2: Desk", text: expect.stringContaining('Reason: Too many volunteers') });
    expect(sent[1].ics).toContain('METHOD:CANCEL');
  });

  it('cancelling_a_published_event_emails_everyone_on_it_but_a_draft_does_not', async () => {
    const [a, b, e] = [await volunteer(), await volunteer(), await event()];
    await publish(e);
    await assign(e, [a.id, b.id]);
    await settle(2);
    sent.length = 0;
    const version = (await json<EventDTO>(call('GET', `/events/${e.id}`))).version;
    expect((await call('POST', `/events/${e.id}/cancel`, { reason: 'Rain', expectedVersion: version })).status).toBe(200);
    expect((await settle(2)).map(([to]) => to).sort()).toEqual([a.email, b.email].sort());
    expect(sent[0].text).toContain('Reason: Event cancelled: Rain');

    sent.length = 0;
    const draft = await event();
    await assign(draft, [a.id]);
    const v = (await json<EventDTO>(call('GET', `/events/${draft.id}`))).version;
    expect((await call('POST', `/events/${draft.id}/cancel`, { reason: 'Rain', expectedVersion: v })).status).toBe(200);
    expect(await settle(0)).toEqual([]);
  });
});
