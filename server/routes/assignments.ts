import { Hono } from 'hono';
import { z } from 'zod';
import { CancelAssignmentInput } from '../../shared/assignments';
import { getDb } from '../db/client';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { requireLead, requireStaff } from '../middleware/auth';
import { cancelAssignment } from '../services/assignment-writer';
import { auditStmt } from '../services/audit';
import { notify } from '../services/email';
import { eventCan } from '../services/permissions';
import { validate } from '../validate';

const IdParam = z.object({ id: z.coerce.number().int().positive() });

// Mounted at /api/assignments. Creation lives on POST /api/events/:id/assignments.
export const assignments = new Hono<AppEnv>().post(
  '/:id/cancel',
  ...requireLead,
  validate('param', IdParam),
  validate('json', CancelAssignmentInput),
  async (c) => {
    const p = c.get('powers')!;
    if (!p.staff) {
      const D = c.env.DB;
      const a = await D.prepare(
        `SELECT a.shift_id AS shiftId, a.cancel_request_at AS requestAt, s.team_id AS teamId,
                (SELECT json_group_array(json_object('id', tag_id)) FROM event_tag_links WHERE event_id = a.event_id) AS tags
         FROM assignments a JOIN shifts s ON s.id = a.shift_id WHERE a.id = ?1`,
      )
        .bind(c.req.valid('param').id)
        .first<{ shiftId: number; requestAt: string | null; teamId: number | null; tags: string }>();
      if (a && !eventCan(p, { tags: JSON.parse(a.tags), shifts: [{ id: a.shiftId, teamId: a.teamId }] }).staffShiftIds.length) {
        return apiError(c, 403, 'FORBIDDEN', "Your role can't staff this shift");
      }
      // Confirming a "can't make it" request is a cancel too, and those answers stay with staff.
      if (a?.requestAt) return apiError(c, 403, 'FORBIDDEN', "Only staff can answer a can't-make-it request");
    }
    const r = await cancelAssignment(getDb(c.env), c.get('member')!.id, c.req.valid('param').id, c.req.valid('json').reason);
    if (!r.ok) return apiError(c, r.status, r.code, r.message, r.details);
    await notify(c, 'cancelled', [c.req.valid('param').id]);
    return c.json({ ok: true });
  },
)
  // Keep the member on the shift: clears their "can't make it" request. Confirming one is a normal cancel above.
  .post('/:id/cancel-request/reject', ...requireStaff, validate('param', IdParam), async (c) => {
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
