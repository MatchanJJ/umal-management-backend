// What a person may do beyond their own things. Staff (adviser, admin) may do everything; leads get powers from their active roles.
import type { D1Database } from '@cloudflare/workers-types';
import { isStaff, type Role } from '../../shared/enums';
import type { EventCan } from '../../shared/events';
import type { Access, LeadRoleRef } from '../../shared/lead-roles';

export const NO_ACCESS: Access = { staff: false, roles: [], canCreateEvents: false };

/** The person's access for GET /api/me. A lead can create events once a role lets them and names at least one event tag. */
export async function accessFor(D: D1Database, member: { id: number; role: Role }): Promise<Access> {
  const roles = await D.prepare(
    `SELECT r.id, r.name, r.can_events AND EXISTS (SELECT 1 FROM lead_role_event_tags x WHERE x.role_id = r.id) AS creates
     FROM member_lead_roles mr JOIN lead_roles r ON r.id = mr.role_id WHERE mr.member_id = ?1 AND r.active = 1 ORDER BY r.name`,
  )
    .bind(member.id)
    .all<LeadRoleRef & { creates: number }>();
  const staff = isStaff(member.role);
  return { staff, roles: roles.results.map(({ id, name }) => ({ id, name })), canCreateEvents: staff || roles.results.some((r) => r.creates === 1) };
}

/** "May staff `teamId` shifts on events tagged `tagId`" (null = any event), merged over the person's active roles. */
export type StaffingRule = { teamId: number; tagId: number | null; attendance: boolean };
export type Powers = { staff: boolean; rules: StaffingRule[] };

export const STAFF_POWERS: Powers = { staff: true, rules: [] };

export async function powersFor(D: D1Database, member: { id: number; role: Role }): Promise<Powers> {
  if (isStaff(member.role)) return STAFF_POWERS;
  // GROUP BY treats NULL tags as equal, so a rule two roles share comes back once, with attendance if either role has it.
  const rows = await D.prepare(
    `SELECT s.team_id AS teamId, s.tag_id AS tagId, MAX(r.can_attendance) AS attendance
     FROM member_lead_roles mr JOIN lead_roles r ON r.id = mr.role_id AND r.active = 1 JOIN lead_role_staffing s ON s.role_id = r.id
     WHERE mr.member_id = ?1 GROUP BY s.team_id, s.tag_id`,
  )
    .bind(member.id)
    .all<{ teamId: number; tagId: number | null; attendance: number }>();
  return { staff: false, rules: rows.results.map((r) => ({ ...r, attendance: r.attendance === 1 })) };
}

/** TRD §5: a lead may staff a shift when a rule names its team, for any event or for a tag the event carries. */
export function eventCan(p: Powers, e: { tags: { id: number }[]; shifts: { id: number; teamId: number | null }[] }): EventCan {
  if (p.staff) {
    const all = e.shifts.map((s) => s.id);
    return { edit: true, staffShiftIds: all, attendanceShiftIds: all };
  }
  const rules = (s: { teamId: number | null }) => p.rules.filter((r) => r.teamId === s.teamId && (r.tagId === null || e.tags.some((t) => t.id === r.tagId)));
  return {
    edit: false,
    staffShiftIds: e.shifts.filter((s) => rules(s).length > 0).map((s) => s.id),
    attendanceShiftIds: e.shifts.filter((s) => rules(s).some((r) => r.attendance)).map((s) => s.id),
  };
}

/** Non-staff see published and completed events, plus drafts they can staff. Cancelled events stay staff-only. */
export const canSee = (p: Powers, e: { status: string; can: EventCan }) =>
  p.staff || e.status === 'published' || e.status === 'completed' || (e.status === 'draft' && e.can.staffShiftIds.length > 0);
