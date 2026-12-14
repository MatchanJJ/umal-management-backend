import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { manilaNow } from '../../shared/time';
import { signIn } from './helpers/auth';

// RA 10173 erasure on request: personal data goes, service records stay (anonymous).
const NOW = new Date().toISOString();
const inHours = (h: number) => manilaNow(Date.now() + h * 3_600_000);

let adviser: { headers: Headers; memberId?: number };
let termId: number;

beforeAll(async () => {
  adviser = await signIn(env, { role: 'adviser' });
  termId = (await env.DB.prepare(`INSERT INTO terms (name, start_date, end_date, is_active, created_at) VALUES ('Erase term', '2020-01-01', '2099-12-31', 0, ?1) RETURNING id`)
    .bind(NOW)
    .first<{ id: number }>())!.id;
});

function send(method: string, path: string, headers: Headers, body?: unknown) {
  return SELF.fetch(`http://x/api${path}`, {
    method,
    headers: new Headers([...headers, ['content-type', 'application/json']]),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const erase = (id: number, confirmEmail: string, h = adviser.headers) => send('POST', `/members/${id}/erase`, h, { confirmEmail });
const one = <T,>(sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args).first<T>();
const count = async (sql: string, ...args: unknown[]) => (await one<{ n: number }>(sql, ...args))!.n;

/** A member with personal data in every place erasure must reach. */
async function richMember() {
  const m = await signIn(env, { email: `erase.${crypto.randomUUID().slice(0, 8)}@umindanao.edu.ph` });
  const id = m.memberId!;
  await env.DB.prepare(`UPDATE members SET first_name = 'Ana', last_name = 'Cruz', gender = 'F', height_cm = 160, tshirt_size = 'M', year_level = 2, batch_year = 2024 WHERE id = ?1`)
    .bind(id)
    .run();
  const sched = (await one<{ id: number }>(`INSERT INTO class_schedules (member_id, term_id, submitted_at, updated_at) VALUES (?1, ?2, ?3, ?3) RETURNING id`, id, termId, NOW))!.id;
  await env.DB.prepare(`INSERT INTO class_entries (schedule_id, day_of_week, start_time, end_time, label) VALUES (?1, 1, '08:00', '09:00', 'CS 311')`).bind(sched).run();
  await env.DB.prepare(`INSERT INTO unavailability (member_id, term_id, kind, day_of_week, start_time, end_time, reason, created_at) VALUES (?1, ?2, 'weekly', 6, '08:00', '12:00', 'Therapy', ?3)`)
    .bind(id, termId, NOW)
    .run();
  // A team (Ambassadors, from sign-in) and a lead role.
  await env.DB.prepare(`INSERT INTO lead_roles (name, created_at) VALUES (?1, ?2)`).bind(`Erase lead ${id}`, NOW).run();
  await env.DB.prepare(`INSERT INTO member_lead_roles (member_id, role_id) SELECT ?1, id FROM lead_roles WHERE name = ?2`).bind(id, `Erase lead ${id}`).run();
  // One past shift (kept as a service record) and one future shift with a "can't make it" request (freed).
  const event = async (start: string, end: string) => {
    const e = (await one<{ id: number }>(
      `INSERT INTO events (term_id, title, start_at, end_at, status, created_by, created_at, updated_at) VALUES (?1, 'Erase ev', ?2, ?3, 'published', ?4, ?5, ?5) RETURNING id`,
      termId, start, end, adviser.memberId, NOW,
    ))!.id;
    const s = (await one<{ id: number }>(
      `INSERT INTO shifts (event_id, label, start_at, end_at, required_volunteers, position, created_at, updated_at) VALUES (?1, 'Main', ?2, ?3, 2, 0, ?4, ?4) RETURNING id`,
      e, start, end, NOW,
    ))!.id;
    return (await one<{ id: number }>(
      `INSERT INTO assignments (event_id, shift_id, member_id, status, source, assigned_by, assigned_at) VALUES (?1, ?2, ?3, 'assigned', 'manual', ?4, ?5) RETURNING id`,
      e, s, id, adviser.memberId, NOW,
    ))!.id;
  };
  const past = await event(inHours(-30), inHours(-26));
  await env.DB.prepare(`UPDATE assignments SET status = 'attended' WHERE id = ?1`).bind(past).run();
  const future = await event(inHours(48), inHours(52));
  expect((await send('POST', `/me/assignments/${future}/cancel-request`, m.headers, { reason: 'Hospital appointment' })).status).toBe(200);
  // The access decision trail records the email.
  await env.DB.prepare(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id, data_json, created_at) VALUES (?1, 'access.approve', 'access_request', 1, ?2, ?3)`)
    .bind(adviser.memberId, JSON.stringify({ email: m.email, role: 'member' }), NOW)
    .run();
  return { ...m, id, past, future };
}

describe('POST /api/members/:id/erase', () => {
  it('erases_personal_data_everywhere_and_keeps_service_records', async () => {
    const m = await richMember();
    const userId = (await one<{ user_id: string }>(`SELECT user_id FROM members WHERE id = ?1`, m.id))!.user_id;

    expect((await erase(m.id, 'someone.else@umindanao.edu.ph')).status).toBe(409); // must retype the right email
    const res = await erase(m.id, m.email.toUpperCase()); // case doesn't matter
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ firstName: 'Erased', lastName: 'member', studentNumber: null, status: 'inactive', erasedAt: expect.any(String) });

    const row = await one<Record<string, unknown>>(`SELECT * FROM members WHERE id = ?1`, m.id);
    expect(row).toMatchObject({ email: `erased-${m.id}@erased.invalid`, gender: null, height_cm: null, tshirt_size: null, year_level: null, batch_year: null, college_id: null, student_number: null });
    expect(await one(`SELECT name, email, image FROM user WHERE id = ?1`, userId)).toEqual({ name: 'Erased member', email: `erased-${m.id}@erased.invalid`, image: null });
    expect(await count(`SELECT COUNT(*) AS n FROM session WHERE user_id = ?1`, userId)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM account WHERE user_id = ?1`, userId)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM access_requests WHERE lower(email) = lower(?1)`, m.email)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM class_schedules WHERE member_id = ?1`, m.id)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM unavailability WHERE member_id = ?1`, m.id)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM team_members WHERE member_id = ?1`, m.id)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM member_lead_roles WHERE member_id = ?1`, m.id)).toBe(0);

    // Service record kept; the future shift freed by deactivation; no free text left behind.
    expect(await one(`SELECT status FROM assignments WHERE id = ?1`, m.past)).toEqual({ status: 'attended' });
    expect(await one(`SELECT status, cancel_request_reason FROM assignments WHERE id = ?1`, m.future)).toEqual({ status: 'cancelled', cancel_request_reason: null });
    const leaks = await count(`SELECT COUNT(*) AS n FROM audit_log WHERE data_json LIKE ?1 OR data_json LIKE '%Hospital%'`, `%${m.email}%`);
    expect(leaks).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'member.erase' AND entity_id = ?1 AND data_json = '{}'`, m.id)).toBe(1);

    // Signed out everywhere: the old session no longer works.
    expect((await SELF.fetch('http://x/api/me', { headers: m.headers })).status).toBe(401);
  });

  it('the_person_can_come_back_later_as_a_new_request', async () => {
    const m = await richMember();
    expect((await erase(m.id, m.email)).status).toBe(200);
    const again = await signIn(env, { email: m.email, access: 'pending' });
    const me = (await (await SELF.fetch('http://x/api/me', { headers: again.headers })).json()) as { accessStatus: string; member: unknown };
    expect(me).toMatchObject({ accessStatus: 'pending', member: null });
  });

  it('guards', async () => {
    const m = await richMember();
    expect((await erase(m.id, m.email, m.headers)).status).toBe(403); // members can't
    expect((await erase(adviser.memberId!, (await one<{ email: string }>(`SELECT email FROM members WHERE id = ?1`, adviser.memberId))!.email)).status).toBe(403); // not yourself
    const other = await signIn(env, { role: 'adviser' });
    expect((await erase(other.memberId!, other.email)).status).toBe(409); // advisers: demote first
    expect((await erase(999_999, 'x@umindanao.edu.ph')).status).toBe(404);

    expect((await erase(m.id, m.email)).status).toBe(200);
    expect((await erase(m.id, `erased-${m.id}@erased.invalid`)).status).toBe(409); // already erased
    expect((await send('PATCH', `/members/${m.id}`, adviser.headers, { status: 'active' })).status).toBe(409); // read-only now
  });
});

describe('GET /api/members?status=due', () => {
  it('lists_inactive_members_past_retention_only', async () => {
    const longAgo = new Date(Date.now() - 400 * 86_400_000).toISOString();
    const recent = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const make = async (status: string, updatedAt: string, role = 'member') => {
      const m = await signIn(env, { role: role as 'member' });
      await env.DB.prepare(`UPDATE members SET status = ?2, role = ?3, updated_at = ?4 WHERE id = ?1`).bind(m.memberId, status, role, updatedAt).run();
      return m.memberId!;
    };
    const due = await make('inactive', longAgo);
    const notYet = await make('inactive', recent);
    const active = await make('active', longAgo);
    const adviserGone = await make('inactive', longAgo, 'adviser'); // must be demoted first, so not listed
    const erased = await richMember();
    expect((await erase(erased.id, erased.email)).status).toBe(200);
    await env.DB.prepare(`UPDATE members SET updated_at = ?2 WHERE id = ?1`).bind(erased.id, longAgo).run();

    const res = await send('GET', '/members?status=due&pageSize=100', adviser.headers);
    expect(res.status).toBe(200);
    const ids = ((await res.json()) as { items: { id: number }[] }).items.map((i) => i.id);
    expect(ids).toContain(due);
    for (const id of [notYet, active, adviserGone, erased.id]) expect(ids).not.toContain(id);
  });
});
