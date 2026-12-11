import { Hono } from 'hono';
import { z } from 'zod';
import { CancelAssignmentInput } from '../../shared/assignments';
import { getDb } from '../db/client';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { requireAdviser } from '../middleware/auth';
import { cancelAssignment } from '../services/assignment-writer';
import { auditStmt } from '../services/audit';
import { validate } from '../validate';

const IdParam = z.object({ id: z.coerce.number().int().positive() });

// Mounted at /api/assignments. Creation lives on POST /api/events/:id/assignments.
export const assignments = new Hono<AppEnv>().post(
  '/:id/cancel',
  ...requireAdviser,
  validate('param', IdParam),
  validate('json', CancelAssignmentInput),
  async (c) => {
    const r = await cancelAssignment(getDb(c.env), c.get('member')!.id, c.req.valid('param').id, c.req.valid('json').reason);
    if (!r.ok) return apiError(c, r.status, r.code, r.message, r.details);
    return c.json({ ok: true });
  },
)
  // Keep the member on the shift: clears their "can't make it" request. Confirming one is a normal cancel above.
  .post('/:id/cancel-request/reject', ...requireAdviser, validate('param', IdParam), async (c) => {
    const D = c.env.DB;
    const id = c.req.valid('param').id;
    const a = await D.prepare(`SELECT event_id AS eventId, cancel_request_reason AS reason FROM assignments WHERE id = ?1 AND status = 'assigned' AND cancel_request_at IS NOT NULL`)
      .bind(id)
      .first<{ eventId: number; reason: string }>();
    if (!a) return apiError(c, 409, 'CONFLICT', 'No pending request on this assignment');
    await D.batch([
      D.prepare(`UPDATE assignments SET cancel_request_at = NULL, cancel_request_reason = NULL WHERE id = ?1`).bind(id),
      auditStmt(D, c.get('member')!.id, 'assignment.cancel_request_reject', 'assignment', id, { eventId: a.eventId, reason: a.reason }),
    ]);
    return c.json({ ok: true });
  });
