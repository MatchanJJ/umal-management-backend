import type { D1Database } from '@cloudflare/workers-types';
import { Hono } from 'hono';
import { z } from 'zod';
import { LeadRoleInput, LeadRolePatch, type LeadRoleDTO, type StaffingRule } from '../../shared/lead-roles';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { requireStaff } from '../middleware/auth';
import { validate } from '../validate';

const IdParam = z.object({ id: z.coerce.number().int().positive() });
const isUnique = (e: unknown) => String((e as Error)?.cause ?? e).includes('UNIQUE');

type Ref = { id: number; name: string };
type RoleRow = Omit<LeadRoleDTO, 'staffing' | 'eventTags' | 'active' | 'canAttendance' | 'canEvents' | 'canAssignai'> & Record<'active' | 'canAttendance' | 'canEvents' | 'canAssignai', number>;

/** Every role (`id` null) or one, with its rules by name. */
async function readRoles(D: D1Database, id: number | null = null): Promise<LeadRoleDTO[]> {
  const [roles, staffing, tags] = await D.batch<unknown>([
    D.prepare(
      `SELECT r.id, r.name, r.active, r.can_attendance AS canAttendance, r.can_events AS canEvents, r.can_assignai AS canAssignai,
         (SELECT COUNT(*) FROM member_lead_roles mr JOIN members m ON m.id = mr.member_id WHERE mr.role_id = r.id AND m.status = 'active') AS memberCount
       FROM lead_roles r WHERE ?1 IS NULL OR r.id = ?1 ORDER BY r.name`,
    ).bind(id),
    D.prepare(
      `SELECT s.role_id AS roleId, s.team_id AS teamId, t.name AS teamName, s.tag_id AS tagId, g.name AS tagName
       FROM lead_role_staffing s JOIN teams t ON t.id = s.team_id LEFT JOIN event_tags g ON g.id = s.tag_id
       WHERE ?1 IS NULL OR s.role_id = ?1 ORDER BY t.name, s.tag_id IS NOT NULL, g.name`,
    ).bind(id),
    D.prepare(
      `SELECT x.role_id AS roleId, g.id, g.name FROM lead_role_event_tags x JOIN event_tags g ON g.id = x.tag_id WHERE ?1 IS NULL OR x.role_id = ?1 ORDER BY g.name`,
    ).bind(id),
  ]);
  const rules = staffing.results as (LeadRoleDTO['staffing'][number] & { roleId: number })[];
  const eventTags = tags.results as (Ref & { roleId: number })[];
  return (roles.results as RoleRow[]).map((r) => ({
    ...r,
    active: r.active === 1,
    canAttendance: r.canAttendance === 1,
    canEvents: r.canEvents === 1,
    canAssignai: r.canAssignai === 1,
    staffing: rules.filter((s) => s.roleId === r.id).map(({ teamId, teamName, tagId, tagName }) => ({ teamId, teamName, tagId, tagName })),
    eventTags: eventTags.filter((t) => t.roleId === r.id).map(({ id, name }) => ({ id, name })),
  }));
}

/** Teams and tags by id, to check a role's rules and name them in the audit log. */
async function loadRefs(D: D1Database) {
  const [teams, tags] = await D.batch<Ref>([D.prepare(`SELECT id, name FROM teams`), D.prepare(`SELECT id, name FROM event_tags`)]);
  return { teams: new Map(teams.results.map((t) => [t.id, t.name])), tags: new Map(tags.results.map((t) => [t.id, t.name])) };
}
type Refs = Awaited<ReturnType<typeof loadRefs>>;

function refError(refs: Refs, p: LeadRolePatch): string | null {
  if (p.staffing?.some((r) => !refs.teams.has(r.teamId))) return 'Unknown team';
  if (p.staffing?.some((r) => r.tagId !== null && !refs.tags.has(r.tagId)) || p.eventTagIds?.some((id) => !refs.tags.has(id))) return 'Unknown tag';
  return null;
}

const dedupe = (rules: StaffingRule[]) => [...new Map(rules.map((r) => [`${r.teamId}:${r.tagId}`, r])).values()];

/** Audit data: what was set, with teams and tags by name. */
function described(refs: Refs, p: LeadRolePatch) {
  const { staffing, eventTagIds, ...rest } = p;
  return {
    ...rest,
    ...(staffing && { staffing: dedupe(staffing).map((r) => `${refs.teams.get(r.teamId)} · ${r.tagId === null ? 'any event' : refs.tags.get(r.tagId)}`) }),
    ...(eventTagIds && { eventTags: [...new Set(eventTagIds)].map((id) => refs.tags.get(id)) }),
  };
}

/** Replace the role's staffing rules and event tags (each only when given). `role` is SQL for the role id, bound to ?1. */
function setRules(D: D1Database, role: string, bind: unknown, p: LeadRolePatch) {
  const writes = [];
  if (p.staffing) {
    writes.push(
      D.prepare(`DELETE FROM lead_role_staffing WHERE role_id = ${role}`).bind(bind),
      D.prepare(
        `INSERT INTO lead_role_staffing (role_id, team_id, tag_id) SELECT ${role}, json_extract(value, '$.teamId'), json_extract(value, '$.tagId') FROM json_each(?2)`,
      ).bind(bind, JSON.stringify(dedupe(p.staffing))),
    );
  }
  if (p.eventTagIds) {
    writes.push(
      D.prepare(`DELETE FROM lead_role_event_tags WHERE role_id = ${role}`).bind(bind),
      D.prepare(`INSERT INTO lead_role_event_tags (role_id, tag_id) SELECT DISTINCT ${role}, value FROM json_each(?2)`).bind(bind, JSON.stringify(p.eventTagIds)),
    );
  }
  return writes;
}

const bool = (b: boolean | undefined) => (b === undefined ? null : Number(b));

// Lead roles (Settings → Roles). Staff only: leads learn their own powers from GET /api/me.
export const leadRoles = new Hono<AppEnv>()
  .use(...requireStaff)
  .get('/', async (c) => c.json(await readRoles(c.env.DB)))

  .post('/', validate('json', LeadRoleInput), async (c) => {
    const input = c.req.valid('json');
    const D = c.env.DB;
    const refs = await loadRefs(D);
    const bad = refError(refs, input);
    if (bad) return apiError(c, 422, 'VALIDATION', bad);
    const now = new Date().toISOString();
    // Names are unique, so later statements find the new role by name (bound to ?1).
    const byName = '(SELECT id FROM lead_roles WHERE name = ?1)';
    try {
      await D.batch([
        D.prepare(`INSERT INTO lead_roles (name, can_attendance, can_events, can_assignai, active, created_at) VALUES (?1, ?2, ?3, ?4, 1, ?5)`).bind(
          input.name,
          Number(input.canAttendance),
          Number(input.canEvents),
          Number(input.canAssignai),
          now,
        ),
        ...setRules(D, byName, input.name, input),
        D.prepare(
          `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, data_json, created_at) VALUES (?2, 'lead_role.create', 'lead_role', ${byName}, ?3, ?4)`,
        ).bind(input.name, c.get('member')!.id, JSON.stringify(described(refs, input)), now),
      ]);
    } catch (e) {
      if (isUnique(e)) return apiError(c, 409, 'CONFLICT', 'A role with that name already exists', { field: 'name' });
      throw e;
    }
    const id = (await D.prepare(`SELECT id FROM lead_roles WHERE name = ?1`).bind(input.name).first<{ id: number }>())!.id;
    return c.json((await readRoles(D, id))[0], 201);
  })

  .patch('/:id', validate('param', IdParam), validate('json', LeadRolePatch), async (c) => {
    const { id } = c.req.valid('param');
    const p = c.req.valid('json');
    const D = c.env.DB;
    const [refs, exists] = await Promise.all([loadRefs(D), D.prepare(`SELECT 1 FROM lead_roles WHERE id = ?1`).bind(id).first()]);
    if (!exists) return apiError(c, 404, 'NOT_FOUND', 'Role not found');
    const bad = refError(refs, p);
    if (bad) return apiError(c, 422, 'VALIDATION', bad);
    try {
      await D.batch([
        D.prepare(
          `UPDATE lead_roles SET name = COALESCE(?2, name), can_attendance = COALESCE(?3, can_attendance), can_events = COALESCE(?4, can_events),
             can_assignai = COALESCE(?5, can_assignai), active = COALESCE(?6, active) WHERE id = ?1`,
        ).bind(id, p.name ?? null, bool(p.canAttendance), bool(p.canEvents), bool(p.canAssignai), bool(p.active)),
        ...setRules(D, '?1', id, p),
        D.prepare(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id, data_json, created_at) VALUES (?1, 'lead_role.update', 'lead_role', ?2, ?3, ?4)`).bind(
          c.get('member')!.id,
          id,
          JSON.stringify(described(refs, p)),
          new Date().toISOString(),
        ),
      ]);
    } catch (e) {
      if (isUnique(e)) return apiError(c, 409, 'CONFLICT', 'A role with that name already exists', { field: 'name' });
      throw e;
    }
    return c.json((await readRoles(D, id))[0]);
  });
