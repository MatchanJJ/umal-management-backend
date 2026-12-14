// Hard-rule audit (Schema §8.3; success metric 1, also a test fixture): finalized assignments that break a hard rule.
// Read-only. Double-booking in SQL; everything else re-checked with the engine against today's facts.
import type { D1Database } from '@cloudflare/workers-types';
import { checkEligibility } from '../engine';
import type { Db } from '../db/client';
import { loadCandidates } from './candidate-loader';

export type HardRuleViolation = { assignmentId: number; eventId: number; shiftId: number; memberId: number; reasons: string[] };
/** What an adviser needs to act on a violation. */
export type NamedViolation = HardRuleViolation & { eventTitle: string; shiftLabel: string; startAt: string; endAt: string; memberName: string };

/** Events per page: each costs 9 D1 queries (candidate loader) + 2 here, and the free plan allows 50 per request. */
export const AUDIT_PAGE_EVENTS = 4;

/** Every non-cancelled assignment on a non-cancelled event, re-checked. Empty = healthy. Tests and scripts only: unbounded queries. */
export async function hardRuleAudit(db: Db): Promise<HardRuleViolation[]> {
  const out: HardRuleViolation[] = [];
  for (let after: number | null = 0; after !== null; ) {
    const page: AuditPage = await hardRuleAuditPage(db, after);
    out.push(...page.violations);
    after = page.nextAfter;
  }
  return out;
}

export type AuditPage = { violations: HardRuleViolation[]; checkedEvents: number; nextAfter: number | null };

/** Audits the next `limit` events (by id) after `after`, in one term or all. `nextAfter` is null once every event is checked. */
export async function hardRuleAuditPage(db: Db, after: number, { termId = null, limit = AUDIT_PAGE_EVENTS }: { termId?: number | null; limit?: number } = {}): Promise<AuditPage> {
  const D = db.$client;
  const PAGE = `SELECT DISTINCT a.event_id FROM assignments a JOIN events e ON e.id = a.event_id
    WHERE a.status <> 'cancelled' AND e.status <> 'cancelled' AND a.event_id > ?1 AND (?3 IS NULL OR e.term_id = ?3) ORDER BY a.event_id LIMIT ?2`;
  const [doubles, live] = await D.batch([
    D.prepare(
      `SELECT DISTINCT a1.id FROM assignments a1
       JOIN shifts s1 ON s1.id = a1.shift_id JOIN events e1 ON e1.id = a1.event_id
       JOIN assignments a2 ON a2.member_id = a1.member_id AND a2.id <> a1.id AND a2.status <> 'cancelled'
       JOIN shifts s2 ON s2.id = a2.shift_id JOIN events e2 ON e2.id = a2.event_id
       WHERE a1.status <> 'cancelled' AND e1.status <> 'cancelled' AND e2.status <> 'cancelled'
         AND s1.start_at < s2.end_at AND s2.start_at < s1.end_at AND a1.event_id IN (${PAGE})`,
    ).bind(after, limit, termId),
    D.prepare(
      `SELECT a.id AS assignmentId, a.event_id AS eventId, a.shift_id AS shiftId, a.member_id AS memberId FROM assignments a JOIN events e ON e.id = a.event_id
       WHERE a.status <> 'cancelled' AND e.status <> 'cancelled' AND a.event_id IN (${PAGE}) ORDER BY a.event_id, a.id`,
    ).bind(after, limit, termId),
  ]);
  const doubleIds = new Set((doubles.results as { id: number }[]).map((r) => r.id));
  const rows = live.results as Omit<HardRuleViolation, 'reasons'>[];

  const out: HardRuleViolation[] = [];
  const events = Map.groupBy(rows, (r) => r.eventId);
  for (const [eventId, list] of events) {
    const loaded = await loadCandidates(db, eventId, { memberIds: [...new Set(list.map((r) => r.memberId))], shiftIds: [...new Set(list.map((r) => r.shiftId))] });
    for (const a of list) {
      const reasons = new Set<string>(doubleIds.has(a.assignmentId) ? ['DOUBLE_BOOKED'] : []);
      const facts = loaded?.facts.find((f) => f.memberId === a.memberId);
      const shift = loaded?.shifts.find((s) => s.shiftId === a.shiftId);
      // No facts = the member is no longer active/onboarded; their assignment was valid when made.
      if (facts && shift) {
        // ALREADY_ON_SHIFT is expected (they are on it). NOT_ON_TEAM isn't a violation: people move between teams after they're assigned.
        // Classes are soft, never a violation here.
        for (const r of checkEligibility(facts, shift, { include: [], exclude: [] }).hard) if (r !== 'ALREADY_ON_SHIFT' && r !== 'NOT_ON_TEAM') reasons.add(r);
      }
      if (reasons.size) out.push({ ...a, reasons: [...reasons] });
    }
  }
  const ids = [...events.keys()];
  return { violations: out, checkedEvents: ids.length, nextAfter: ids.length === limit ? ids.at(-1)! : null };
}

/** Adds event, shift and member names to a page's violations: one more query, only when there are any (page total ≤ 39 of 50). */
export async function nameViolations(D: D1Database, violations: HardRuleViolation[]): Promise<NamedViolation[]> {
  if (!violations.length) return [];
  const rows = (
    await D.prepare(
      `SELECT a.id, e.title AS eventTitle, s.label AS shiftLabel, s.start_at AS startAt, s.end_at AS endAt,
              COALESCE(NULLIF(TRIM(COALESCE(m.first_name, '') || ' ' || COALESCE(m.last_name, '')), ''), m.email) AS memberName
       FROM assignments a JOIN events e ON e.id = a.event_id JOIN shifts s ON s.id = a.shift_id JOIN members m ON m.id = a.member_id
       WHERE a.id IN (SELECT value FROM json_each(?1))`,
    )
      .bind(JSON.stringify(violations.map((v) => v.assignmentId)))
      .all<{ id: number; eventTitle: string; shiftLabel: string; startAt: string; endAt: string; memberName: string }>()
  ).results;
  const byId = new Map(rows.map(({ id, ...r }) => [id, r]));
  return violations.map((v) => ({ ...v, ...byId.get(v.assignmentId)! }));
}
