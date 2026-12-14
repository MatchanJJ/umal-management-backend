// Enumerations mirrored from Backend Schema §5 (and TRD §7.2 for priorities).
// The DB CHECK constraints in server/db/schema.ts are built from these arrays.

// `adviser` and `admin` are both staff with identical powers; `admin` is only a different label.
export const ROLES = ['member', 'adviser', 'admin'] as const;
export type Role = (typeof ROLES)[number];
export const STAFF_ROLES = ['adviser', 'admin'] as const satisfies readonly Role[];
export const isStaff = (role: Role) => role !== 'member';
export const ROLE_LABEL: Record<Role, string> = { member: 'Member', adviser: 'Adviser', admin: 'Admin' };

export const MEMBER_STATUS = ['active', 'inactive'] as const;
export type MemberStatus = (typeof MEMBER_STATUS)[number];

export const ACCESS_STATUS = ['pending', 'approved', 'rejected'] as const;
export type AccessStatus = (typeof ACCESS_STATUS)[number];

export const ACCESS_SOURCE = ['sign_in', 'bulk'] as const;

export const EVENT_STATUS = ['draft', 'published', 'completed', 'cancelled'] as const;
export type EventStatus = (typeof EVENT_STATUS)[number];

export const ASSIGNMENT_STATUS = ['assigned', 'attended', 'no_show', 'excused', 'cancelled'] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUS)[number];

export const ASSIGNMENT_SOURCE = ['ai', 'manual'] as const;
export type AssignmentSource = (typeof ASSIGNMENT_SOURCE)[number];

export const REASONS = [
  'ALREADY_ON_SHIFT',
  'NOT_ON_TEAM',
  'DOUBLE_BOOKED',
  'UNAVAILABLE',
  'SCHEDULE_MISSING',
  'CLASS_CONFLICT',
  'PINNED_EXCLUDE',
] as const;
export type Reason = (typeof REASONS)[number];

export const PRIORITIES = [
  'least_assigned_first',
  'reliable_first',
  'new_first',
  'returning_first',
  'tallest_first',
  'shortest_first',
  'male_first',
  'female_first',
] as const;
export type Priority = (typeof PRIORITIES)[number];

export const GENDERS = ['M', 'F'] as const;
export const TSHIRT_SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'] as const;
export const UNAVAILABILITY_KIND = ['weekly', 'date'] as const;
export const AI_SESSION_STATUS = ['open', 'approved', 'abandoned'] as const;
export const AI_TURN_KIND = ['update', 'answer', 'clarify', 'confirm_request', 'manual_edit'] as const;
export const AI_PROVIDER = ['gemini', 'groq', 'none'] as const;

export const AUDIT_ACTIONS = [
  'access.approve',
  'access.reject',
  'access.bulk_approve',
  'member.role_change',
  'member.status_change',
  'member.onboard',
  'member.erase',
  'member.teams_change',
  'member.lead_roles_change',
  'team.create',
  'team.update',
  'tag.create',
  'tag.update',
  'lead_role.create',
  'lead_role.update',
  'event.create',
  'event.update',
  'event.publish',
  'event.cancel',
  'shift.create',
  'shift.update',
  'shift.remove',
  'assignment.create',
  'assignment.override_conflict',
  'assignment.cancel',
  'assignment.cancel_request',
  'assignment.cancel_request_reject',
  'attendance.mark',
  'term.create',
  'term.activate',
  'settings.update',
  'catalog.update',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export const ENTITY_TYPES = ['event', 'assignment', 'member', 'access_request', 'term', 'settings', 'catalog', 'team', 'tag', 'lead_role'] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];
