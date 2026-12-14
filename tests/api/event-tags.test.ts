import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import type { EventDTO, TagDTO } from '../../shared/events';
import { signIn } from './helpers/auth';

const NOW = '2026-01-01T00:00:00.000Z';
type User = Awaited<ReturnType<typeof signIn>>;
let adviser: User;
let member: User;

beforeAll(async () => {
  adviser = await signIn(env, { role: 'adviser' });
  member = await signIn(env);
  await env.DB.prepare(`INSERT INTO terms (name, start_date, end_date, is_active, created_at) VALUES ('2027 A', '2027-01-04', '2027-06-30', 1, ?1)`).bind(NOW).run();
});

function call(method: string, path: string, body?: unknown, as: User = adviser) {
  const h = new Headers(as.headers);
  if (body !== undefined) h.set('content-type', 'application/json');
  return SELF.fetch(`http://x/api${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}
const json = async <T,>(res: Response | Promise<Response>) => (await (await res).json()) as T;
const tag = async (name: string) => (await json<TagDTO>(call('POST', '/tags', { name }))).id;
async function event(day: string, tagIds: number[], title = 'Shoot'): Promise<EventDTO> {
  const res = await call('POST', '/events', { title, startAt: `2027-03-${day}T08:00`, endAt: `2027-03-${day}T12:00`, requiredVolunteers: 2, teamId: 1, tagIds });
  expect(res.status, await res.clone().text()).toBe(201);
  return json<EventDTO>(res);
}
const names = (e: EventDTO) => e.tags.map((t) => t.name);

describe('tags', () => {
  it('staff_create_rename_and_turn_off_tags', async () => {
    const created = await call('POST', '/tags', { name: 'Photoshoot' });
    expect(created.status).toBe(201);
    const t = (await created.json()) as TagDTO;
    expect(t).toMatchObject({ name: 'Photoshoot', active: true, eventCount: 0 });
    expect((await call('POST', '/tags', { name: 'photoshoot' })).status).toBe(409); // names are case-insensitive

    expect(await json(call('PATCH', `/tags/${t.id}`, { name: 'Photo shoot' }))).toMatchObject({ name: 'Photo shoot' });
    await tag('Coverage');
    expect((await call('PATCH', `/tags/${t.id}`, { name: 'Coverage' })).status).toBe(409);
    expect(await json(call('PATCH', `/tags/${t.id}`, { active: false }))).toMatchObject({ active: false });
    expect((await json<TagDTO[]>(call('GET', '/tags'))).some((x) => x.id === t.id)).toBe(false);
    expect((await json<TagDTO[]>(call('GET', '/tags?all=1'))).some((x) => x.id === t.id)).toBe(true);
    expect((await call('PATCH', '/tags/999999', { active: true })).status).toBe(404);

    const audit = await env.DB.prepare(`SELECT action FROM audit_log WHERE entity_type = 'tag' AND entity_id = ?1 ORDER BY id`).bind(t.id).all<{ action: string }>();
    expect(audit.results.map((r) => r.action)).toEqual(['tag.create', 'tag.update', 'tag.update']);
  });

  it('members_read_tags_but_cannot_manage_them', async () => {
    const id = await tag('Members can read');
    expect((await json<TagDTO[]>(call('GET', '/tags', undefined, member))).some((x) => x.id === id)).toBe(true);
    expect((await call('GET', '/tags?all=1', undefined, member)).status).toBe(403);
    expect((await call('POST', '/tags', { name: 'Sneaky' }, member)).status).toBe(403);
    expect((await call('PATCH', `/tags/${id}`, { active: false }, member)).status).toBe(403);
  });
});

describe('event tags', () => {
  it('an_event_carries_its_tags_sorted_by_name', async () => {
    const [video, behind] = [await tag('Video shoot'), await tag('Behind the scenes')];
    const e = await event('01', [video, behind, video]);
    expect(names(e)).toEqual(['Behind the scenes', 'Video shoot']);
    expect(names(await json<EventDTO>(call('GET', `/events/${e.id}`)))).toEqual(['Behind the scenes', 'Video shoot']);
    expect((await json<TagDTO[]>(call('GET', '/tags'))).find((t) => t.id === video)?.eventCount).toBe(1);
    expect((await event('01', [])).tags).toEqual([]);
  });

  it('unknown_or_turned_off_tags_422_but_an_event_keeps_a_tag_turned_off_later', async () => {
    const [old, other] = [await tag('Old format'), await tag('Interview')];
    const e = await event('02', [old]);
    expect((await call('PATCH', `/tags/${old}`, { active: false })).status).toBe(200);

    const refused = await call('POST', '/events', { title: 'X', startAt: '2027-03-02T08:00', endAt: '2027-03-02T12:00', requiredVolunteers: 2, teamId: 1, tagIds: [old] });
    expect([refused.status, (await json<{ error: { message: string } }>(refused)).error.message]).toEqual([422, 'Pick tags that are turned on in Settings → Tags']);
    expect((await call('POST', '/events', { title: 'X', startAt: '2027-03-02T08:00', endAt: '2027-03-02T12:00', requiredVolunteers: 2, teamId: 1, tagIds: [999] })).status).toBe(422);

    const kept = await call('PATCH', `/events/${e.id}`, { tagIds: [old, other], expectedVersion: e.version });
    expect(kept.status).toBe(200);
    expect(names(await json<EventDTO>(kept))).toEqual(['Interview', 'Old format']);
    const other2 = await event('02', []);
    expect((await call('PATCH', `/events/${other2.id}`, { tagIds: [old], expectedVersion: other2.version })).status).toBe(422);
  });

  it('editing_replaces_the_tags_and_leaving_them_out_keeps_them', async () => {
    const [a, b] = [await tag('Tag A'), await tag('Tag B')];
    const e = await event('03', [a]);
    const swapped = await json<EventDTO>(call('PATCH', `/events/${e.id}`, { tagIds: [b], expectedVersion: e.version }));
    expect(names(swapped)).toEqual(['Tag B']);
    const renamed = await json<EventDTO>(call('PATCH', `/events/${e.id}`, { title: 'Renamed', expectedVersion: swapped.version }));
    expect(names(renamed)).toEqual(['Tag B']);
    const cleared = await json<EventDTO>(call('PATCH', `/events/${e.id}`, { tagIds: [], expectedVersion: renamed.version }));
    expect(cleared.tags).toEqual([]);
    // A stale edit changes nothing.
    expect((await call('PATCH', `/events/${e.id}`, { tagIds: [a], expectedVersion: e.version })).status).toBe(409);
    expect((await json<EventDTO>(call('GET', `/events/${e.id}`))).tags).toEqual([]);

    const audit = await env.DB.prepare(`SELECT data_json FROM audit_log WHERE action = 'event.update' AND entity_id = ?1 ORDER BY id`).bind(e.id).all<{ data_json: string }>();
    expect(audit.results.map((r) => JSON.parse(r.data_json).changed)).toEqual([['tagIds'], ['title'], ['tagIds']]);
  });

  it('the_events_list_filters_by_tag_for_staff_and_members', async () => {
    const drone = await tag('Drone');
    const [tagged, plain] = [await event('04', [drone], 'Aerial'), await event('04', [], 'Desk')];
    const list = async (as: User) =>
      (await json<{ items: EventDTO[] }>(call('GET', `/events?tag=${drone}&from=2027-03-01&to=2027-03-31`, undefined, as))).items.map((e) => e.id);
    expect(await list(adviser)).toEqual([tagged.id]);
    expect(await list(member)).toEqual([]); // still a draft

    for (const e of [tagged, plain]) expect((await call('PATCH', `/events/${e.id}`, { status: 'published', expectedVersion: e.version })).status).toBe(200);
    expect(await list(member)).toEqual([tagged.id]);
    expect(names(await json<EventDTO>(call('GET', `/events/${tagged.id}`, undefined, member)))).toEqual(['Drone']);
  });
});
