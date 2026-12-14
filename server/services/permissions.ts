// What a person may do beyond their own things. Staff (adviser, admin) may do everything; leads get powers from their active roles.
import type { D1Database } from '@cloudflare/workers-types';
import { isStaff, type Role } from '../../shared/enums';
import type { EventCan } from '../../shared/events';
import type { Access, LeadRoleRef } from '../../shared/lead-roles';

export const NO_ACCESS: Access = { staff: false, roles: [], canCreateEvents: false, eventTagIds: [] };

/** Each active role with Create and edit events: its event tags. */
const EVENT_TAG_SETS = `SELECT json_group_array(x.tag_id) AS tags FROM member_lead_roles mr
  JOIN lead_roles r ON r.id = mr.role_id AND r.active = 1 AND r.can_events = 1 JOIN lead_role_event_tags x ON x.role_id = r.id
  WHERE mr.member_id = ?1 GROUP BY r.id`;
const tagSets = (rows: { tags: string }[]) => rows.map((r) => JSON.parse(r.tags) as number[]);

/** The person's access for GET /api/me. A lead can create events once a role lets them and names at least one event tag. */
export async function accessFor(D: D1Database, member: { id: number; role: Role }): Promise<Access> {
  const [roles, sets] = await D.batch<unknown>([
    D.prepare(`SELECT r.id, r.name FROM member_lead_roles mr JOIN lead_roles r ON r.id = mr.role_id WHERE mr.member_id = ?1 AND r.active = 1 ORDER BY r.name`).bind(member.id),
    D.prepare(EVENT_TAG_SETS).bind(member.id),
  ]);
  const staff = isStaff(member.role);
  const eventTagIds = [...new Set(tagSets(sets.results as { tags: string }[]).flat())].sort((a, b) => a - b);
  return { staff, roles: roles.results as LeadRoleRef[], canCreateEvents: staff || eventTagIds.length > 0, eventTagIds };
}

/** "May staff `teamId` shifts on events tagged `tagId`" (null = any event), merged over the person's active roles. */
export type StaffingRule = { teamId: number; tagId: number | null; attendance: boolean; assignai: boolean };

/**
 * The person's staffing rules; `member` is the SQL parameter holding their id. GROUP BY treats NULL tags as equal, so a
 * rule two roles share comes back once, with attendance or AssignAI if either role has it.
 */
export const staffingRulesSql = (member: string) =>
  `SELECT s.team_id AS teamId, s.tag_id AS tagId, MAX(r.can_attendance) AS attendance, MAX(r.can_assignai) AS assignai
   FROM member_lead_roles mr JOIN lead_roles r ON r.id = mr.role_id AND r.active = 1 JOIN lead_role_staffing s ON s.role_id = r.id
   WHERE mr.member_id = ${member} GROUP BY s.team_id, s.tag_id`;
type RuleRow = { teamId: number; tagId: number | null; attendance: number; assignai: number };
export const toRules = (rows: RuleRow[]): StaffingRule[] => rows.map((r) => ({ ...r, attendance: r.attendance === 1, assignai: r.assignai === 1 }));
/** `eventTagSets`: per active role with Create and edit events, the tags it covers. */
export type Powers = { staff: boolean; rules: StaffingRule[]; eventTagSets: number[][] };

export const STAFF_POWERS: Powers = { staff: true, rules: [], eventTagSets: [] };

export async function powersFor(D: D1Database, member: { id: number; role: Role }): Promise<Powers> {
  if (isStaff(member.role)) return STAFF_POWERS;
  const [rules, sets] = await D.batch<unknown>([D.prepare(staffingRulesSql('?1')).bind(member.id), D.prepare(EVENT_TAG_SETS).bind(member.id)]);
  return {
    staff: false,
    rules: toRules(rules.results as RuleRow[]),
    eventTagSets: tagSets(sets.results as { tags: string }[]),
  };
}

/** True when the person has any lead power at all (staffing or events). */
export const hasPowers = (p: Powers) => p.staff || p.rules.length > 0 || p.eventTagSets.length > 0;

/**
 * TRD §5: a lead may create or edit an event whose tags are all covered by one of their roles. At least one tag, so an
 * untagged event stays staff-only, and one role covering them all, so tagging an adviser's event doesn't hand it over.
 */
export const coversTags = (p: Powers, tagIds: number[]) =>
  p.staff || (tagIds.length > 0 && p.eventTagSets.some((set) => tagIds.every((id) => set.includes(id))));

/** TRD §5: a lead may staff a shift when a rule names its team, for any event or for a tag the event carries. */
export function eventCan(p: Powers, e: { tags: { id: number }[]; shifts: { id: number; teamId: number | null }[] }): EventCan {
  if (p.staff) {
    const all = e.shifts.map((s) => s.id);
    return { edit: true, staffShiftIds: all, attendanceShiftIds: all, aiShiftIds: all };
  }
  const rules = (s: { teamId: number | null }) => p.rules.filter((r) => r.teamId === s.teamId && (r.tagId === null || e.tags.some((t) => t.id === r.tagId)));
  return {
    edit: coversTags(p, e.tags.map((t) => t.id)),
    staffShiftIds: e.shifts.filter((s) => rules(s).length > 0).map((s) => s.id),
    attendanceShiftIds: e.shifts.filter((s) => rules(s).some((r) => r.attendance)).map((s) => s.id),
    aiShiftIds: e.shifts.filter((s) => rules(s).some((r) => r.assignai)).map((s) => s.id),
  };
}

/** Non-staff see published and completed events, drafts they can staff, and any event they can edit (even once cancelled). */
export const canSee = (p: Powers, e: { status: string; can: EventCan }) =>
  p.staff || e.can.edit || e.status === 'published' || e.status === 'completed' || (e.status === 'draft' && e.can.staffShiftIds.length > 0);
