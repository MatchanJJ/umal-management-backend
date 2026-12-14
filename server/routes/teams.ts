import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { TeamInput, TeamPatch, type TeamDTO } from '../../shared/api';
import { isStaff } from '../../shared/enums';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { requireMember, requireStaff } from '../middleware/auth';
import { validate } from '../validate';

const IdParam = z.object({ id: z.coerce.number().int().positive() });
const ListQuery = z.object({ all: z.literal('1').optional() });

const isUnique = (e: unknown) => String((e as Error)?.cause ?? e).includes('UNIQUE');
const taken = (c: Context<AppEnv>) => apiError(c, 409, 'CONFLICT', 'A team with that name already exists', { field: 'name' });

type Row = { id: number; name: string; active: number; memberCount: number };
const SELECT = `SELECT t.id, t.name, t.active,
  (SELECT COUNT(*) FROM team_members tm JOIN members m ON m.id = tm.member_id WHERE tm.team_id = t.id AND m.status = 'active') AS memberCount
  FROM teams t`;
const toDTO = (r: Row): TeamDTO => ({ ...r, active: r.active === 1 });

// Teams (Ambassadors, Production, …). Any signed-in member can read the active ones; staff manage them.
// `?all=1` (staff only) includes inactive teams so they can be re-activated.
export const teams = new Hono<AppEnv>()
  .get('/', ...requireMember, validate('query', ListQuery), async (c) => {
    const all = c.req.valid('query').all === '1';
    if (all && !isStaff(c.get('member')!.role)) return apiError(c, 403, 'FORBIDDEN', 'Staff only');
    const rows = await c.env.DB.prepare(`${SELECT} ${all ? '' : 'WHERE t.active = 1'} ORDER BY t.name`).all<Row>();
    return c.json(rows.results.map(toDTO));
  })

  .post('/', ...requireStaff, validate('json', TeamInput), async (c) => {
    const { name } = c.req.valid('json');
    const D = c.env.DB;
    const now = new Date().toISOString();
    try {
      const [ins] = await D.batch([
        D.prepare(`INSERT INTO teams (name, active, created_at) VALUES (?1, 1, ?2) RETURNING id`).bind(name, now),
        D.prepare(
          `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, data_json, created_at)
           SELECT ?1, 'team.create', 'team', id, ?2, ?3 FROM teams WHERE name = ?4`,
        ).bind(c.get('member')!.id, JSON.stringify({ name }), now, name),
      ]);
      const id = (ins.results[0] as { id: number }).id;
      return c.json(toDTO((await D.prepare(`${SELECT} WHERE t.id = ?1`).bind(id).first<Row>())!), 201);
    } catch (e) {
      if (isUnique(e)) return taken(c);
      throw e;
    }
  })

  .patch('/:id', ...requireStaff, validate('param', IdParam), validate('json', TeamPatch), async (c) => {
    const { id } = c.req.valid('param');
    const patch = c.req.valid('json');
    const D = c.env.DB;
    try {
      const [res] = await D.batch([
        D.prepare(`UPDATE teams SET name = COALESCE(?2, name), active = COALESCE(?3, active) WHERE id = ?1`).bind(
          id,
          patch.name ?? null,
          patch.active === undefined ? null : Number(patch.active),
        ),
        // Only lands if the team exists (same batch, so it can't record a change that failed).
        D.prepare(
          `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, data_json, created_at)
           SELECT ?1, 'team.update', 'team', ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM teams WHERE id = ?2)`,
        ).bind(c.get('member')!.id, id, JSON.stringify(patch), new Date().toISOString()),
      ]);
      if (!res.meta.changes) return apiError(c, 404, 'NOT_FOUND', 'Team not found');
      return c.json(toDTO((await D.prepare(`${SELECT} WHERE t.id = ?1`).bind(id).first<Row>())!));
    } catch (e) {
      if (isUnique(e)) return taken(c);
      throw e;
    }
  });
