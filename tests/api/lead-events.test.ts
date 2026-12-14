import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import type { EventDTO, TagDTO } from '../../shared/events';
import type { LeadRoleDTO } from '../../shared/lead-roles';
import { signIn } from './helpers/auth';

type User = Awaited<ReturnType<typeof signIn>>;
const NOW = new Date().toISOString();
let adviser: User;
let member: User;
let lead: User; // Shoot Lead: creates and edits events tagged Video shoot and/or Behind the scenes
let stager: User; // Staffing-only role: no events
let roleId: number;
let amb: number;
let video: number;
let bts: number;
let photo: number;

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
async function leadWith(id: number) {
  const u = await signIn(env);
  expect((await call('PUT', `/members/${u.memberId}/lead-roles`, { roleIds: [id] })).status).toBe(200);
  return u;
}

beforeAll(async () => {
  adviser = await signIn(env, { role: 'adviser' });
  member = await signIn(env);
  await env.DB.prepare(`INSERT INTO terms (name, start_date, end_date, is_active, created_at) VALUES ('2027 E', '2027-01-04', '2027-06-30', 1, ?1)`).bind(NOW).run();
  amb = (await env.DB.prepare(`SELECT id FROM teams WHERE name = 'Ambassadors'`).first<{ id: number }>())!.id;
  const tag = async (name: string) => (await json<TagDTO>(call('POST', '/tags', { name }))).id;
  [video, bts, photo] = [await tag('Video shoot'), await tag('Behind the scenes'), await tag('Photoshoot')];
  roleId = (await role({ name: 'Shoot Lead', canEvents: true, eventTagIds: [video, bts] })).id;
  lead = await leadWith(roleId);
  stager = await leadWith((await role({ name: 'Stager', staffing: [{ teamId: amb, tagId: null }] })).id);
});

let day = 0;
const body = (tagIds: number[], title = 'Shoot') => {
  const d = `2027-05-${String(++day).padStart(2, '0')}`;
  return { title, tagIds, shifts: [{ label: 'Main', startAt: `${d}T08:00`, endAt: `${d}T12:00`, requiredVolunteers: 2, teamId: amb }] };
};
async function create(tagIds: number[], as: User): Promise<EventDTO> {
  const res = await call('POST', '/events', body(tagIds), as);
  expect(res.status, await res.clone().text()).toBe(201);
  return json<EventDTO>(res);
}
const status = async (res: Promise<Response>) => (await res).status;

describe('lead events', () => {
  it('a_lead_creates_events_only_with_tags_one_role_covers', async () => {
    const e = await create([video, bts], lead);
    expect(e.can.edit).toBe(true);
    const row = await env.DB.prepare(`SELECT created_by AS by FROM events WHERE id = ?1`).bind(e.id).first<{ by: number }>();
    expect(row!.by).toBe(lead.memberId);

    const refused = await call('POST', '/events', body([]), lead);
    expect([refused.status, (await json<{ error: { message: string } }>(refused)).error.message]).toEqual([403, "Pick at least one of your role's tags, and only those"]);
    expect(await status(call('POST', '/events', body([video, photo]), lead))).toBe(403);
    expect(await status(call('POST', '/events', body([video]), stager))).toBe(403);
    expect(await status(call('POST', '/events', body([video]), member))).toBe(403);
    expect(await status(call('POST', '/events', body([])))).toBe(201); // staff: any tags, or none
  });

  it('a_lead_edits_publishes_and_cancels_their_events', async () => {
    let e = await create([video], lead);
    const patch = (p: object) => call('PATCH', `/events/${e.id}`, { ...p, expectedVersion: e.version }, lead);

    expect(await status(patch({ tagIds: [video, photo] }))).toBe(403);
    expect(await status(patch({ tagIds: [] }))).toBe(403);
    const published = await patch({ title: 'Renamed shoot', tagIds: [video, bts], status: 'published' });
    expect(published.status, await published.clone().text()).toBe(200);
    e = await json<EventDTO>(published);
    expect([e.title, e.status, e.tags.map((t) => t.id)]).toEqual(['Renamed shoot', 'published', [bts, video]]); // tags sort by name
    const audit = await env.DB.prepare(`SELECT actor_id AS actor FROM audit_log WHERE action = 'event.publish' AND entity_id = ?1`).bind(e.id).first<{ actor: number }>();
    expect(audit!.actor).toBe(lead.memberId);

    const daily = { fromDate: '2027-06-01', toDate: '2027-06-02', startTime: '08:00', endTime: '12:00', requiredVolunteers: 2, teamId: amb, expectedVersion: e.version };
    const days = await call('POST', `/events/${e.id}/shifts/daily`, daily, lead);
    expect(days.status, await days.clone().text()).toBe(200);
    e = await json<EventDTO>(days);

    expect(await status(call('POST', `/events/${e.id}/cancel`, { reason: 'Rained out', expectedVersion: e.version }, lead))).toBe(200);
    // Still theirs to look at once cancelled.
    expect((await json<EventDTO>(call('GET', `/events/${e.id}`, undefined, lead))).status).toBe('cancelled');
  });

  it('a_lead_cant_touch_events_with_a_tag_outside_their_role_or_no_tags', async () => {
    const mixed = await create([video, photo], adviser);
    const untagged = await create([], adviser);
    for (const e of [mixed, untagged]) {
      const v = await json<EventDTO>(call('PATCH', `/events/${e.id}`, { status: 'published', expectedVersion: e.version }));
      expect((await json<EventDTO>(call('GET', `/events/${e.id}`, undefined, lead))).can.edit).toBe(false);
      expect(await status(call('PATCH', `/events/${e.id}`, { title: 'Mine now', expectedVersion: v.version }, lead))).toBe(403);
      expect(await status(call('POST', `/events/${e.id}/cancel`, { reason: 'x', expectedVersion: v.version }, lead))).toBe(403);
    }
    // A draft they can neither edit nor staff stays hidden.
    const draft = await create([photo], adviser);
    expect(await status(call('PATCH', `/events/${draft.id}`, { title: 'x', expectedVersion: draft.version }, lead))).toBe(404);
  });

  it('an_advisers_event_with_only_the_leads_tags_is_the_leads_to_edit_and_manage', async () => {
    const e = await create([bts], adviser);
    expect((await json<EventDTO>(call('GET', `/events/${e.id}`, undefined, lead))).can.edit).toBe(true);
    const managed = (await json<{ items: EventDTO[] }>(call('GET', '/events?manage=1', undefined, lead))).items.map((x) => x.id);
    expect(managed).toContain(e.id);
    expect(await status(call('PATCH', `/events/${e.id}`, { title: 'Lead edit', expectedVersion: e.version }, lead))).toBe(200);
  });

  it('turning_off_create_and_edit_events_takes_it_away', async () => {
    const r = await role({ name: 'Brief Lead', canEvents: true, eventTagIds: [photo] });
    const brief = await leadWith(r.id);
    const e = await create([photo], brief);
    expect((await call('PATCH', `/lead-roles/${r.id}`, { canEvents: false })).status).toBe(200);
    expect(await status(call('PATCH', `/events/${e.id}`, { title: 'x', expectedVersion: e.version }, brief))).toBe(403);
    expect(await status(call('POST', '/events', body([photo]), brief))).toBe(403);
  });
});
