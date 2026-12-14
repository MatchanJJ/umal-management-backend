// What a person may do beyond their own things. Staff (adviser, admin) may do everything; leads get powers from their active roles.
import type { D1Database } from '@cloudflare/workers-types';
import { isStaff, type Role } from '../../shared/enums';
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
