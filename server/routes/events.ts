// Events API (TRD §6, App Flow §5). Every mutation = one guarded D1 batch (version bump + audit) — TRD §8.5.
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  CancelEventInput,
  DailyShiftsInput,
  EventInput,
  EventListQuery,
  EventPatch,
  shiftSetError,
  type EventDTO,
  type ShiftDTO,
  type ShiftInput,
  type TagRef,
} from '../../shared/events';
import { getDb } from '../db/client';
import { averageHours, checkEligibility, daysBetween, scoreCandidate } from '../engine';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { requireLead, withPowers } from '../middleware/auth';
import { CreateAssignmentsInput, isLateCancelRequest } from '../../shared/assignments';
import { ScoringWeights } from '../../shared/settings';
import { manilaNow } from '../../shared/time';
import { writeAssignments } from '../services/assignment-writer';
import { auditStmt } from '../services/audit';
import { canSee, coversTags, eventCan, hasPowers, type Powers } from '../services/permissions';
import { startSession } from './ai';
import { loadCandidates } from '../services/candidate-loader';
import { notify } from '../services/email';
import { termForDate } from '../services/terms';
import { guardedBatch } from '../services/write-guard';
import { validate } from '../validate';

const IdParam = z.object({ id: z.coerce.number().int().positive() });
// `weights=load,recency,reliability` previews draft scoring weights (Settings → Scoring) without saving them.
const CandidatesQuery = z.object({
  shiftId: z.coerce.number().int().positive(),
  search: z.string().trim().max(80).optional(),
  weights: z
    .string()
    .transform((s) => s.split(',').map(Number))
    .pipe(z.tuple([z.number(), z.number(), z.number()]))
    .transform(([load, recency, reliability]) => ({ load, recency, reliability }))
    .pipe(ScoringWeights)
    .optional(),
});
type NewShift = Omit<ShiftInput, 'id'>;
type EventRow = Omit<EventDTO, 'shifts' | 'tags' | 'can'>;

const EVENT_COLS = `id, term_id AS termId, title, description, venue, start_at AS startAt, end_at AS endAt, status, cancel_reason AS cancelReason, version`;
const SHIFT_COLS = `s.id, s.event_id AS eventId, s.label, s.start_at AS startAt, s.end_at AS endAt, s.required_volunteers AS requiredVolunteers, s.position,
  s.team_id AS teamId, (SELECT t.name FROM teams t WHERE t.id = s.team_id) AS teamName,
  (SELECT COUNT(*) FROM assignments a WHERE a.shift_id = s.id AND a.status <> 'cancelled') AS activeCount`;

/** `p` = the viewer's powers, for `can`. */
async function readEvents(D: D1Database, where: string, binds: unknown[], p: Powers): Promise<EventDTO[]> {
  const events = (await D.prepare(`SELECT ${EVENT_COLS} FROM events WHERE ${where} ORDER BY start_at`).bind(...binds).all<EventRow>()).results;
  if (!events.length) return [];
  const ids = JSON.stringify(events.map((e) => e.id));
  const [shiftRows, tagRows] = await D.batch<unknown>([
    D.prepare(`SELECT ${SHIFT_COLS} FROM shifts s WHERE s.active = 1 AND s.event_id IN (SELECT value FROM json_each(?1)) ORDER BY s.start_at, s.position`).bind(ids),
    D.prepare(
      `SELECT l.event_id AS eventId, t.id, t.name FROM event_tag_links l JOIN event_tags t ON t.id = l.tag_id
       WHERE l.event_id IN (SELECT value FROM json_each(?1)) ORDER BY t.name`,
    ).bind(ids),
  ]);
  const shifts = shiftRows.results as (ShiftDTO & { eventId: number })[];
  const tags = tagRows.results as (TagRef & { eventId: number })[];
  const dto = (s: ShiftDTO & { eventId: number }): ShiftDTO => ({
    id: s.id,
    label: s.label,
    startAt: s.startAt,
    endAt: s.endAt,
    requiredVolunteers: s.requiredVolunteers,
    teamId: s.teamId,
    teamName: s.teamName,
    position: s.position,
    activeCount: s.activeCount,
  });
  return events.map((e) => {
    const parts = { shifts: shifts.filter((s) => s.eventId === e.id).map(dto), tags: tags.filter((t) => t.eventId === e.id).map(({ id, name }) => ({ id, name })) };
    return { ...e, ...parts, can: eventCan(p, parts) };
  });
}
const readEvent = async (D: D1Database, id: number, p: Powers) => (await readEvents(D, 'id = ?1', [id], p))[0];

/** Span + term for a final shift set, or an error response. `current` = the event's shifts now, whose team may stay even if it was deactivated. */
async function spanAndTerm(c: Context<AppEnv>, shifts: (NewShift & { id?: number })[], current: ShiftDTO[] = []) {
  const err = shiftSetError(shifts);
  if (err) return { error: apiError(c, 422, 'VALIDATION', err) };
  const startAt = shifts.reduce((m, s) => (s.startAt < m ? s.startAt : m), shifts[0].startAt);
  const endAt = shifts.reduce((m, s) => (s.endAt > m ? s.endAt : m), shifts[0].endAt);
  const [term, teams] = await Promise.all([
    termForDate(getDb(c.env), startAt.slice(0, 10)),
    c.env.DB.prepare(`SELECT id, active FROM teams WHERE id IN (SELECT value FROM json_each(?1))`)
      .bind(JSON.stringify([...new Set(shifts.map((s) => s.teamId))]))
      .all<{ id: number; active: number }>(),
  ]);
  const kept = (s: (typeof shifts)[number]) => s.id !== undefined && current.some((x) => x.id === s.id && x.teamId === s.teamId);
  const badTeam = shifts.find((s) => !teams.results.some((t) => t.id === s.teamId && (t.active === 1 || kept(s))));
  if (badTeam) return { error: apiError(c, 422, 'VALIDATION', `${badTeam.label}: pick an active team`, { field: 'teamId' }) };
  if (!term) return { error: apiError(c, 422, 'NO_TERM_FOR_DATE', `No term covers ${startAt.slice(0, 10)}. Add the term in Settings first.`) };
  return { startAt, endAt, termId: term.id };
}

/** A 422 unless every tag exists and is on; tags the event already carries (`current`) may stay even if turned off. */
async function tagError(c: Context<AppEnv>, tagIds: number[], current: TagRef[] = []) {
  const added = [...new Set(tagIds)].filter((id) => !current.some((t) => t.id === id));
  if (!added.length) return null;
  const on = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM event_tags WHERE active = 1 AND id IN (SELECT value FROM json_each(?1))`)
    .bind(JSON.stringify(added))
    .first<{ n: number }>();
  return on!.n === added.length ? null : apiError(c, 422, 'VALIDATION', 'Pick tags that are turned on in Settings → Tags', { field: 'tagIds' });
}

const insertShift = (D: D1Database, eventIdSql: string, s: NewShift, position: number, now: string, binds: unknown[] = []) =>
  D.prepare(
    `INSERT INTO shifts (event_id, label, start_at, end_at, required_volunteers, team_id, position, created_at, updated_at)
     VALUES (${eventIdSql}, ?${binds.length + 1}, ?${binds.length + 2}, ?${binds.length + 3}, ?${binds.length + 4}, ?${binds.length + 5}, ?${binds.length + 6}, ?${binds.length + 7}, ?${binds.length + 7})`,
  ).bind(...binds, s.label, s.startAt, s.endAt, s.requiredVolunteers, s.teamId, position, now);

// Removed shifts are kept (no hard deletes) but renamed so the label can be reused.
const removeShift = (D: D1Database, id: number, now: string) =>
  D.prepare(`UPDATE shifts SET active = 0, label = label || ' (removed #' || id || ')', updated_at = ?2 WHERE id = ?1`).bind(id, now);

function editable(c: Context<AppEnv>, e: EventRow | undefined) {
  if (!e) return apiError(c, 404, 'NOT_FOUND', 'Event not found');
  if (e.status === 'cancelled' || e.status === 'completed') return apiError(c, 409, 'CONFLICT', `This event is ${e.status} and can't be changed`);
  return null;
}

/** A 403 when a lead names a shift of this event they can't staff. Unknown events and shifts fall through to the route's own 404. */
async function outsideLeadShifts(c: Context<AppEnv>, eventId: number, shiftIds: number[]) {
  const p = c.get('powers')!;
  if (p.staff) return null;
  const e = await readEvent(c.env.DB, eventId, p);
  const shift = e?.shifts.find((s) => shiftIds.includes(s.id) && !e.can.staffShiftIds.includes(s.id));
  return shift ? apiError(c, 403, 'FORBIDDEN', `Your role can't staff ${shift.label}`) : null;
}

/** The event for a write by this viewer: 404 when they can't see it, 403 when they can't edit it, 409 once it's final. */
async function forEdit(c: Context<AppEnv>, id: number) {
  const p = c.get('powers')!;
  const e = await readEvent(c.env.DB, id, p);
  const seen = e && canSee(p, e) ? e : undefined;
  if (seen && !seen.can.edit) return { error: apiError(c, 403, 'FORBIDDEN', "Your role can't edit this event") };
  const blocked = editable(c, seen);
  return blocked ? { error: blocked } : { current: seen! };
}
/** TRD §5: a lead's event carries at least one tag, all from one of their roles. */
const tagRule = (c: Context<AppEnv>, tagIds: number[]) =>
  coversTags(c.get('powers')!, tagIds) ? null : apiError(c, 403, 'FORBIDDEN', "Pick at least one of your role's tags, and only those", { field: 'tagIds' });

const conflict = (c: Context<AppEnv>) => apiError(c, 409, 'VERSION_CONFLICT', 'The event changed since you loaded it. Refresh and try again.');

export const events = new Hono<AppEnv>()
  .get('/', ...withPowers, validate('query', EventListQuery), async (c) => {
    const q = c.req.valid('query');
    const p = c.get('powers')!;
    // FR-14: members see published and completed events; leads also the ones canSee allows (filtered below).
    const where = [
      hasPowers(p) ? '1 = 1' : `status IN ('published', 'completed')`,
      q.status ? `status = ?1` : '?1 IS NULL',
      q.from ? `end_at >= ?2` : '?2 IS NULL',
      q.to ? `start_at <= ?3` : '?3 IS NULL',
      q.tag ? `EXISTS (SELECT 1 FROM event_tag_links l WHERE l.event_id = events.id AND l.tag_id = ?5)` : '?5 IS NULL',
      // No dates → the active term plus anything not over yet, so the scan doesn't grow with all history (D1 reads).
      q.from || q.to ? '?4 IS NOT NULL' : `(end_at >= ?4 OR term_id = (SELECT id FROM terms WHERE is_active = 1))`,
    ].join(' AND ');
    const items = (await readEvents(c.env.DB, where, [q.status ?? null, q.from ?? null, q.to ? `${q.to}T24:00` : null, manilaNow(), q.tag ?? null], p)).filter(
      (e) => canSee(p, e) && (!q.manage || (e.status !== 'cancelled' && (e.can.edit || e.can.staffShiftIds.length > 0))),
    );
    return c.json({ items, total: items.length });
  })

  .get('/:id', ...withPowers, validate('param', IdParam), async (c) => {
    const p = c.get('powers')!;
    const e = await readEvent(c.env.DB, c.req.valid('param').id, p);
    if (!e || !canSee(p, e)) return apiError(c, 404, 'NOT_FOUND', 'Event not found');
    return c.json(e);
  })

  .post('/', ...requireLead, validate('json', EventInput), async (c) => {
    const input = c.req.valid('json');
    const denied = tagRule(c, input.tagIds);
    if (denied) return denied;
    const shifts: NewShift[] = input.shifts ?? [
      { label: 'Main', startAt: input.startAt!, endAt: input.endAt!, requiredVolunteers: input.requiredVolunteers!, teamId: input.teamId! },
    ];
    const [st, badTags] = await Promise.all([spanAndTerm(c, shifts), tagError(c, input.tagIds)]);
    if ('error' in st) return st.error;
    if (badTags) return badTags;
    const D = c.env.DB;
    const actor = c.get('member')!.id;
    const now = new Date().toISOString();
    // One transaction: inside a D1 batch writes are serialized, so MAX(id) is the event inserted just before.
    const [created] = await D.batch([
      D.prepare(
        `INSERT INTO events (term_id, title, description, venue, start_at, end_at, status, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'draft', ?7, ?8, ?8) RETURNING id`,
      ).bind(st.termId, input.title, input.description ?? null, input.venue ?? null, st.startAt, st.endAt, actor, now),
      ...[...shifts].sort((a, b) => a.startAt.localeCompare(b.startAt)).map((s, i) => insertShift(D, '(SELECT MAX(id) FROM events)', s, i + 1, now)),
      D.prepare(`INSERT INTO event_tag_links (event_id, tag_id) SELECT DISTINCT (SELECT MAX(id) FROM events), value FROM json_each(?1)`).bind(
        JSON.stringify(input.tagIds),
      ),
      D.prepare(
        `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, data_json, created_at) VALUES (?1, 'event.create', 'event', (SELECT MAX(id) FROM events), ?2, ?3)`,
      ).bind(actor, JSON.stringify({ title: input.title, shifts: shifts.length }), now),
    ]);
    const id = (created.results as { id: number }[])[0].id;
    return c.json(await readEvent(D, id, c.get('powers')!), 201);
  })

  .patch('/:id', ...requireLead, validate('param', IdParam), validate('json', EventPatch), async (c) => {
    const { id } = c.req.valid('param');
    const p = c.req.valid('json');
    const D = c.env.DB;
    const target = await forEdit(c, id);
    if ('error' in target) return target.error;
    const { current } = target;
    if (current.version !== p.expectedVersion) return conflict(c);
    const badTags = p.tagIds && tagRule(c, p.tagIds);
    if (badTags) return badTags;

    const actor = c.get('member')!.id;
    const now = new Date().toISOString();
    const writes: D1PreparedStatement[] = [];
    let span = { startAt: current.startAt, endAt: current.endAt, termId: current.termId };

    if (p.shifts) {
      const byId = new Map(current.shifts.map((s) => [s.id, s]));
      const unknown = p.shifts.find((s) => s.id !== undefined && !byId.has(s.id));
      if (unknown) return apiError(c, 422, 'VALIDATION', `Shift ${unknown.id} is not part of this event`);
      // Schema §9 rule 3: staffed shifts can't be removed, moved or given to another team; required can't drop below active.
      for (const cur of current.shifts) {
        const next = p.shifts.find((s) => s.id === cur.id);
        const staffed = cur.activeCount > 0;
        if (staffed && (!next || next.startAt !== cur.startAt || next.endAt !== cur.endAt || next.teamId !== cur.teamId)) {
          return apiError(c, 409, 'SHIFT_HAS_ASSIGNMENTS', `Cancel the ${cur.activeCount} volunteer(s) on "${cur.label}" first`, { shiftId: cur.id });
        }
        if (next && next.requiredVolunteers < cur.activeCount) {
          return apiError(c, 422, 'VALIDATION', `"${cur.label}" already has ${cur.activeCount} volunteers`, { shiftId: cur.id });
        }
      }
      const st = await spanAndTerm(c, p.shifts, current.shifts);
      if ('error' in st) return st.error;
      span = st;
      const ordered = [...p.shifts].sort((a, b) => a.startAt.localeCompare(b.startAt));
      for (const cur of current.shifts.filter((s) => !p.shifts!.some((n) => n.id === s.id))) {
        writes.push(removeShift(D, cur.id, now), auditStmt(D, actor, 'shift.remove', 'event', id, { shiftId: cur.id, label: cur.label }));
      }
      ordered.forEach((s, i) => {
        if (s.id === undefined) {
          writes.push(insertShift(D, '?1', s, i + 1, now, [id]), auditStmt(D, actor, 'shift.create', 'event', id, { label: s.label }));
        } else {
          writes.push(
            D.prepare(
              `UPDATE shifts SET label = ?2, start_at = ?3, end_at = ?4, required_volunteers = ?5, team_id = ?6, position = ?7, updated_at = ?8 WHERE id = ?1`,
            ).bind(s.id, s.label, s.startAt, s.endAt, s.requiredVolunteers, s.teamId, i + 1, now),
          );
        }
      });
    }

    if (p.tagIds) {
      const bad = await tagError(c, p.tagIds, current.tags);
      if (bad) return bad;
      const tagIds = JSON.stringify(p.tagIds);
      writes.push(
        D.prepare(`DELETE FROM event_tag_links WHERE event_id = ?1 AND tag_id NOT IN (SELECT value FROM json_each(?2))`).bind(id, tagIds),
        D.prepare(`INSERT OR IGNORE INTO event_tag_links (event_id, tag_id) SELECT ?1, value FROM json_each(?2)`).bind(id, tagIds),
      );
    }

    if (p.status === 'draft' && current.status === 'published' && current.shifts.some((s) => s.activeCount > 0)) {
      return apiError(c, 409, 'CONFLICT', 'Cancel its volunteers before unpublishing');
    }
    const status = p.status ?? current.status;
    writes.push(
      D.prepare(
        `UPDATE events SET title = ?2, description = ?3, venue = ?4, status = ?5, start_at = ?6, end_at = ?7, term_id = ?8, updated_at = ?9 WHERE id = ?1`,
      ).bind(
        id,
        p.title ?? current.title,
        p.description === undefined ? current.description : p.description,
        p.venue === undefined ? current.venue : p.venue,
        status,
        span.startAt,
        span.endAt,
        span.termId,
        now,
      ),
      auditStmt(D, actor, status === 'published' && current.status !== 'published' ? 'event.publish' : 'event.update', 'event', id, {
        changed: Object.keys(p).filter((k) => k !== 'expectedVersion'),
      }),
    );
    if (!(await guardedBatch(D, id, p.expectedVersion, writes))) return conflict(c);
    const after = await readEvent(D, id, c.get('powers')!);
    // Publishing tells the people already on it (they couldn't see the draft).
    if (status === 'published' && current.status !== 'published') {
      const ids = (await D.prepare(`SELECT id FROM assignments WHERE event_id = ?1 AND status = 'assigned'`).bind(id).all<{ id: number }>()).results;
      await notify(c, 'assigned', ids.map((r) => r.id));
    }
    return c.json(after);
  })

  // FR-13a daily helper: replaces the (unstaffed) shifts with one shift per day, "Day 1…n".
  .post('/:id/shifts/daily', ...requireLead, validate('param', IdParam), validate('json', DailyShiftsInput), async (c) => {
    const { id } = c.req.valid('param');
    const d = c.req.valid('json');
    const D = c.env.DB;
    const target = await forEdit(c, id);
    if ('error' in target) return target.error;
    const { current } = target;
    if (current.version !== d.expectedVersion) return conflict(c);
    const staffed = current.shifts.find((s) => s.activeCount > 0);
    if (staffed) return apiError(c, 409, 'SHIFT_HAS_ASSIGNMENTS', `Cancel the volunteers on "${staffed.label}" first`, { shiftId: staffed.id });

    const n = daysBetween(d.fromDate, d.toDate) + 1;
    if (n < 1 || n > 14) return apiError(c, 422, 'VALIDATION', 'Pick between 1 and 14 days');
    const day = (i: number) => new Date(Date.parse(`${d.fromDate}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    const endOf = (date: string) => (d.endTime === '24:00' ? `${new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)}T00:00` : `${date}T${d.endTime}`);
    const shifts: NewShift[] = Array.from({ length: n }, (_, i) => ({
      label: `Day ${i + 1}`,
      startAt: `${day(i)}T${d.startTime}`,
      endAt: endOf(day(i)),
      requiredVolunteers: d.requiredVolunteers,
      teamId: d.teamId,
    }));
    const st = await spanAndTerm(c, shifts);
    if ('error' in st) return st.error;
    const actor = c.get('member')!.id;
    const now = new Date().toISOString();
    const writes = [
      ...current.shifts.map((s) => removeShift(D, s.id, now)),
      ...shifts.map((s, i) => insertShift(D, '?1', s, i + 1, now, [id])),
      D.prepare(`UPDATE events SET start_at = ?2, end_at = ?3, term_id = ?4 WHERE id = ?1`).bind(id, st.startAt, st.endAt, st.termId),
      auditStmt(D, actor, 'shift.create', 'event', id, {
        daily: { from: d.fromDate, to: d.toDate, start: d.startTime, end: d.endTime, required: d.requiredVolunteers, teamId: d.teamId },
      }),
    ];
    if (!(await guardedBatch(D, id, d.expectedVersion, writes))) return conflict(c);
    return c.json(await readEvent(D, id, c.get('powers')!));
  })

  // Cancel (any non-final state): all active assignments are cancelled with the reason (App Flow §5).
  .post('/:id/cancel', ...requireLead, validate('param', IdParam), validate('json', CancelEventInput), async (c) => {
    const { id } = c.req.valid('param');
    const { reason, expectedVersion } = c.req.valid('json');
    const D = c.env.DB;
    const target = await forEdit(c, id);
    if ('error' in target) return target.error;
    const actor = c.get('member')!.id;
    const now = new Date().toISOString();
    const ok = await guardedBatch(D, id, expectedVersion, [
      D.prepare(`UPDATE events SET status = 'cancelled', cancel_reason = ?2 WHERE id = ?1`).bind(id, reason),
      D.prepare(
        `UPDATE assignments SET status = 'cancelled', cancelled_by = ?2, cancelled_at = ?3, cancel_reason = ?4 WHERE event_id = ?1 AND status <> 'cancelled' RETURNING id`,
      ).bind(id, actor, now, `Event cancelled: ${reason}`),
      auditStmt(D, actor, 'event.cancel', 'event', id, { reason }),
    ]);
    if (!ok) return conflict(c);
    if (target.current.status === 'published') await notify(c, 'cancelled', (ok[1].results as { id: number }[]).map((r) => r.id));
    return c.json(await readEvent(D, id, c.get('powers')!));
  })

  // Roster grouped by shift + version (TRD §6). Full details on shifts the viewer can staff, names only on the rest.
  // Members: published events only; leads also any event they can see and staff or edit.
  .get('/:id/roster', ...withPowers, validate('param', IdParam), async (c) => {
    const id = c.req.valid('param').id;
    const p = c.get('powers')!;
    const e = await readEvent(c.env.DB, id, p);
    if (!e || !canSee(p, e) || (e.status !== 'published' && !e.can.staffShiftIds.length && !e.can.edit)) return apiError(c, 404, 'NOT_FOUND', 'Event not found');
    const rows = (
      await c.env.DB.prepare(
        `SELECT a.id, a.shift_id AS shiftId, a.member_id AS memberId, a.status, a.source, a.conflict_override AS conflictOverride,
                a.cancel_request_at AS requestAt, a.cancel_request_reason AS requestReason,
                TRIM(COALESCE(m.first_name, '') || ' ' || COALESCE(m.last_name, '')) AS name, m.email
         FROM assignments a JOIN members m ON m.id = a.member_id
         WHERE a.event_id = ?1 AND a.status <> 'cancelled' ORDER BY a.assigned_at, a.id`,
      )
        .bind(id)
        .all<{ id: number; shiftId: number; memberId: number; status: string; source: string; conflictOverride: number; requestAt: string | null; requestReason: string | null; name: string; email: string }>()
    ).results;
    return c.json({
      version: e.version,
      shifts: e.shifts.map((s) => ({
        shiftId: s.id,
        label: s.label,
        startAt: s.startAt,
        endAt: s.endAt,
        requiredVolunteers: s.requiredVolunteers,
        teamName: s.teamName,
        assignments: rows
          .filter((r) => r.shiftId === s.id)
          .map((r) =>
            !e.can.staffShiftIds.includes(s.id)
              ? { name: r.name || r.email }
              : {
                  id: r.id,
                  memberId: r.memberId,
                  name: r.name || r.email,
                  status: r.status,
                  source: r.source,
                  conflictOverride: r.conflictOverride === 1,
                  cancelRequest:
                    r.status === 'assigned' && r.requestAt
                      ? { at: r.requestAt, reason: r.requestReason!, late: isLateCancelRequest(r.requestAt, s.startAt) }
                      : null,
                },
          ),
      })),
    });
  })

  // Start or resume this adviser's AssignAI session (App Flow §7.2).
  .post('/:id/ai-sessions', ...requireLead, validate('param', IdParam), (c) => startSession(c, c.req.valid('param').id))

  // TRD §8.5: the only route that creates assignments (manual adds and AI approvals).
  .post('/:id/assignments', ...requireLead, validate('param', IdParam), validate('json', CreateAssignmentsInput), async (c) => {
    const denied = await outsideLeadShifts(c, c.req.valid('param').id, c.req.valid('json').items.map((i) => i.shiftId));
    if (denied) return denied;
    const r = await writeAssignments(getDb(c.env), c.get('member')!.id, c.req.valid('param').id, c.req.valid('json'));
    if (!r.ok) return apiError(c, r.status, r.code, r.message, r.details);
    await notify(c, 'assigned', r.created.map((a) => a.id));
    return c.json({ created: r.created, version: r.version }, 201);
  })

  // Manual-add dialog (App Flow §6): every active member of the shift's team with their eligibility and score.
  // A search also finds people outside the team, so the dialog can say why they can't be added.
  .get('/:id/candidates', ...requireLead, validate('param', IdParam), validate('query', CandidatesQuery), async (c) => {
    const { id } = c.req.valid('param');
    const { shiftId, search, weights } = c.req.valid('query');
    const denied = await outsideLeadShifts(c, id, [shiftId]);
    if (denied) return denied;
    const staff = c.get('powers')!.staff;
    const loaded = await loadCandidates(getDb(c.env), id, { shiftIds: [shiftId] });
    const shift = loaded?.shifts[0];
    if (!loaded || !shift) return apiError(c, 404, 'NOT_FOUND', 'Shift not found on this event');

    const ids = JSON.stringify(loaded.facts.map((f) => f.memberId));
    const people = new Map(
      (
        await c.env.DB.prepare(`SELECT id, first_name, last_name, email, student_number FROM members WHERE id IN (SELECT value FROM json_each(?1))`)
          .bind(ids)
          .all<{ id: number; first_name: string | null; last_name: string | null; email: string; student_number: string | null }>()
      ).results.map((p) => [p.id, p]),
    );
    const needle = search?.toLowerCase();
    const scoreCtx = { avgTermHours: averageHours(loaded.facts), loadUnitHours: shift.loadUnitHours, today: shift.today, weights: weights ?? shift.weights };
    const items = loaded.facts
      .map((f) => {
        const p = people.get(f.memberId)!;
        return {
          member: {
            id: f.memberId,
            firstName: p.first_name,
            lastName: p.last_name,
            email: p.email,
            studentNumber: p.student_number,
            collegeCode: f.collegeCode,
            yearLevel: f.yearLevel,
            termHours: f.termHours,
          },
          eligibility: checkEligibility(f, shift, { include: [], exclude: [] }),
          score: scoreCandidate(f, scoreCtx),
        };
      })
      .filter((i) => {
        const onTeam = !i.eligibility.hard.includes('NOT_ON_TEAM');
        if (!needle) return onTeam;
        // Leads only ever see the shift team's members, so search can't become a members directory.
        return (onTeam || staff) && [i.member.firstName, i.member.lastName, i.member.email, i.member.studentNumber].some((v) => v?.toLowerCase().includes(needle));
      })
      // Eligible first, then class conflicts, then the rest; best score first within each.
      .sort((a, b) => rank(a.eligibility) - rank(b.eligibility) || b.score.total - a.score.total);
    return c.json({ items });
  });

const rank = (e: { hard: string[]; soft: string[] }) => (e.hard.length ? 2 : e.soft.includes('CLASS_CONFLICT') ? 1 : 0);
