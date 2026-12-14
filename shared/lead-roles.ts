// Lead roles (e.g. Production Lead): staff define what a role may do and give it to members.
import { z } from 'zod';

const Id = z.number().int().positive();
const name = z.string().trim().min(1).max(60);

/** May staff this team's shifts on events with this tag; `tagId: null` = any event. */
export const StaffingRule = z.object({ teamId: Id, tagId: Id.nullable() }).strict();
export type StaffingRule = z.infer<typeof StaffingRule>;

const Staffing = z.array(StaffingRule).max(50);
/** With canEvents: the tags of events the role may create and edit. */
const EventTagIds = z.array(Id).max(50);

export const LeadRoleInput = z
  .object({
    name,
    canAttendance: z.boolean().default(false),
    canEvents: z.boolean().default(false),
    canAssignai: z.boolean().default(false),
    staffing: Staffing.default([]),
    eventTagIds: EventTagIds.default([]),
  })
  .strict();

/** `staffing` and `eventTagIds`, when present, are the full new sets. */
export const LeadRolePatch = z
  .object({ name, canAttendance: z.boolean(), canEvents: z.boolean(), canAssignai: z.boolean(), staffing: Staffing, eventTagIds: EventTagIds, active: z.boolean() })
  .partial()
  .strict();
export type LeadRolePatch = z.infer<typeof LeadRolePatch>;

export const MemberLeadRolesInput = z.object({ roleIds: z.array(Id).max(20) }).strict();

export type LeadRoleRef = { id: number; name: string };
export type LeadRoleDTO = LeadRoleRef & {
  active: boolean;
  canAttendance: boolean;
  canEvents: boolean;
  canAssignai: boolean;
  /** Sorted by team, then "any event" before tags. */
  staffing: { teamId: number; teamName: string; tagId: number | null; tagName: string | null }[];
  eventTags: { id: number; name: string }[];
  memberCount: number; // active members
};

/**
 * What a signed-in person may do beyond their own things (in GET /api/me). Lead powers come from active roles only.
 * `eventTagIds`: tags their roles may create and edit events with (staff: empty, they may use every tag).
 */
export type Access = { staff: boolean; roles: LeadRoleRef[]; canCreateEvents: boolean; eventTagIds: number[] };
