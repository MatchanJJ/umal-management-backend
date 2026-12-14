import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import type { MeResponse, MemberDTO, TermDTO } from '../../shared/api';
import { OnboardingInput, ProfileInput, studentNumberFromEmail } from '../../shared/profile';
import { createAuth } from '../auth';
import * as schema from '../db/schema';
import { getDb } from '../db/client';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { requireApproved, requireMember, requireSession } from '../middleware/auth';
import { ensureMember, isBootstrapAdviser, rerequestAt, type MemberRow } from '../services/access';
import { auditInsert, auditStmt } from '../services/audit';
import { accessFor, NO_ACCESS } from '../services/permissions';
import { validate } from '../validate';
import { hoursBetween, manilaNow } from '../../shared/time';
import { CancelAssignmentInput, isLateCancelRequest } from '../../shared/assignments';
import { z } from 'zod';
import { schedule } from './schedule';
import { unavailability } from './unavailability';

const IdParam = z.object({ id: z.coerce.number().int().positive() });

export function toMemberDTO(m: MemberRow): MemberDTO {
  return {
    id: m.id,
    email: m.email,
    role: m.role,
    status: m.status,
    firstName: m.firstName,
    lastName: m.lastName,
    studentNumber: m.studentNumber,
    gender: m.gender,
    collegeId: m.collegeId,
    courseId: m.courseId,
    yearLevel: m.yearLevel,
    batchYear: m.batchYear,
    heightCm: m.heightCm,
    tshirtSize: m.tshirtSize,
    onboardedAt: m.onboardedAt,
    erasedAt: m.erasedAt,
  };
}

export function toTermDTO(t: typeof schema.terms.$inferSelect): TermDTO {
  return { id: t.id, name: t.name, startDate: t.startDate, endDate: t.endDate, isActive: t.isActive };
}

export const me = new Hono<AppEnv>().get('/', async (c) => {
  const session = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  if (!session) return apiError(c, 401, 'UNAUTHENTICATED', 'Sign in required');

  const db = getDb(c.env);
  const { user } = session;
  const [found, request, activeTerm] = await Promise.all([
    db.select().from(schema.members).where(eq(schema.members.userId, user.id)).get(),
    db.select().from(schema.accessRequests).where(eq(schema.accessRequests.email, user.email)).get(),
    db.select().from(schema.terms).where(eq(schema.terms.isActive, true)).get(),
  ]);
  // Approved but no member row (a bulk approval cut off midway): create it now instead of showing "pending" forever.
  const member = found ?? (request?.status === 'approved' ? await ensureMember(db, user.email, request.role) : undefined);

  const accessStatus = request?.status ?? (member || isBootstrapAdviser(user.email, c.env) ? 'approved' : 'pending');

  const [sched, access] = await Promise.all([
    member && activeTerm
      ? db
          .select({ id: schema.classSchedules.id })
          .from(schema.classSchedules)
          .where(and(eq(schema.classSchedules.memberId, member.id), eq(schema.classSchedules.termId, activeTerm.id)))
          .get()
      : undefined,
    member ? accessFor(c.env.DB, member) : NO_ACCESS,
  ]);

  const body: MeResponse = {
    user: { id: user.id, email: user.email, name: user.name, image: user.image ?? null },
    accessStatus,
    accessRerequestAt: accessStatus === 'rejected' ? rerequestAt(request?.decidedAt ?? null) : null,
    onboarded: !!member?.onboardedAt,
    privacyAcked: !!member?.privacyAckAt,
    member: member ? toMemberDTO(member) : null,
    access,
    activeTerm: activeTerm ? toTermDTO(activeTerm) : null,
    scheduleSubmitted: !!sched,
  };
  return c.json(body);
})
  // Privacy notice acknowledgement (RA 10173). Idempotent: the first acknowledgement time is kept.
  .post('/privacy-ack', requireSession, requireApproved, async (c) => {
    const actor = c.get('member')!;
    const now = new Date().toISOString();
    await getDb(c.env)
      .update(schema.members)
      .set({ privacyAckAt: sql`COALESCE(${schema.members.privacyAckAt}, ${now})`, updatedAt: now })
      .where(eq(schema.members.id, actor.id));
    return c.json({ ok: true });
  })
  .post('/onboarding', requireSession, requireApproved, validate('json', OnboardingInput), async (c) => {
    // Consent comes before collection: no profile data is stored until the notice is acknowledged.
    if (!c.get('member')!.privacyAcked) return apiError(c, 409, 'PRIVACY_ACK_REQUIRED', 'Acknowledge the privacy notice first');
    return saveProfile(c, c.req.valid('json'), true);
  })
  .patch('/profile', ...requireMember, validate('json', ProfileInput), async (c) => saveProfile(c, c.req.valid('json'), false))
  .route('/schedule', schedule)
  .route('/unavailability', unavailability)
  // FR-9: own shifts (one row per shift) + active-term stats in hours served (FR-28a).
  .get('/assignments', ...requireMember, async (c) => {
    const db = getDb(c.env);
    const { assignments: a, shifts: s, events: e } = schema;
    const [rows, term] = await Promise.all([
      db
        .select({
          assignmentId: a.id,
          status: a.status,
          eventId: e.id,
          eventTitle: e.title,
          venue: e.venue,
          termId: e.termId,
          shiftId: s.id,
          shiftLabel: s.label,
          startAt: s.startAt,
          endAt: s.endAt,
          cancelRequestAt: a.cancelRequestAt,
        })
        .from(a)
        .innerJoin(s, eq(s.id, a.shiftId))
        .innerJoin(e, eq(e.id, a.eventId))
        .where(and(eq(a.memberId, c.get('member')!.id), ne(a.status, 'cancelled'), ne(e.status, 'cancelled')))
        .orderBy(asc(s.startAt)),
      db.select({ id: schema.terms.id }).from(schema.terms).where(eq(schema.terms.isActive, true)).limit(1),
    ]);
    const now = manilaNow();
    const items = rows.map((r) => ({
      assignmentId: r.assignmentId,
      status: r.status,
      eventId: r.eventId,
      eventTitle: r.eventTitle,
      venue: r.venue,
      shiftId: r.shiftId,
      shiftLabel: r.shiftLabel,
      startAt: r.startAt,
      endAt: r.endAt,
      hours: hoursBetween(r.startAt, r.endAt),
      cancelRequested: r.status === 'assigned' && r.cancelRequestAt !== null,
    }));
    const counted = rows.filter((r) => r.termId === term[0]?.id && r.status !== 'excused');
    return c.json({
      upcoming: items.filter((r) => r.endAt > now),
      past: items.filter((r) => r.endAt <= now).reverse(),
      termStats: {
        hours: counted.reduce((sum, r) => sum + hoursBetween(r.startAt, r.endAt), 0),
        shifts: counted.length,
        attended: counted.filter((r) => r.status === 'attended').length,
        noShow: counted.filter((r) => r.status === 'no_show').length,
      },
    });
  })
  // "Can't make it": a request an adviser confirms (cancels) or rejects (keeps). Allowed until the shift starts.
  .post('/assignments/:id/cancel-request', ...requireMember, validate('param', IdParam), validate('json', CancelAssignmentInput), async (c) => {
    const D = c.env.DB;
    const actor = c.get('member')!;
    const id = c.req.valid('param').id;
    const { reason } = c.req.valid('json');
    const a = await D.prepare(
      `SELECT a.status, a.cancel_request_at AS requestAt, a.event_id AS eventId, s.start_at AS startAt, e.status AS eventStatus
       FROM assignments a JOIN shifts s ON s.id = a.shift_id JOIN events e ON e.id = a.event_id WHERE a.id = ?1 AND a.member_id = ?2`,
    )
      .bind(id, actor.id)
      .first<{ status: string; requestAt: string | null; eventId: number; startAt: string; eventStatus: string }>();
    if (!a || a.eventStatus !== 'published') return apiError(c, 404, 'NOT_FOUND', 'Assignment not found');
    if (a.status !== 'assigned') return apiError(c, 409, 'CONFLICT', 'This shift is no longer assigned to you');
    if (a.requestAt) return apiError(c, 409, 'CONFLICT', 'You already asked to be taken off this shift');
    const now = manilaNow();
    if (a.startAt <= now) return apiError(c, 409, 'CONFLICT', 'This shift has already started. Contact an adviser.');
    await D.batch([
      D.prepare(`UPDATE assignments SET cancel_request_at = ?2, cancel_request_reason = ?3 WHERE id = ?1 AND status = 'assigned' AND cancel_request_at IS NULL`).bind(
        id,
        now,
        reason,
      ),
      auditStmt(D, actor.id, 'assignment.cancel_request', 'assignment', id, { eventId: a.eventId, reason, late: isLateCancelRequest(now, a.startAt) }),
    ]);
    return c.json({ ok: true });
  });

/** Writes the caller's own profile (FR-5). Role and email are never accepted here (schemas are strict). */
async function saveProfile(c: Context<AppEnv>, input: ProfileInput, onboard: boolean) {
  const actor = c.get('member')!;
  const db = getDb(c.env);
  const current = (await db.select().from(schema.members).where(eq(schema.members.id, actor.id)).get())!;

  // Schema §9 rule 5: the course must belong to the college (checked against the merged result).
  const collegeId = input.collegeId ?? current.collegeId;
  const courseId = input.courseId === undefined ? current.courseId : input.courseId;
  if (courseId !== null) {
    const course = await db
      .select({ id: schema.courses.id })
      .from(schema.courses)
      .where(and(eq(schema.courses.id, courseId), eq(schema.courses.collegeId, collegeId ?? -1), eq(schema.courses.active, true)))
      .get();
    if (!course) return apiError(c, 422, 'VALIDATION', 'Pick a course from the selected college', { field: 'courseId' });
  }

  const now = new Date().toISOString();
  const set = {
    ...input,
    updatedAt: now,
    ...(onboard ? { studentNumber: studentNumberFromEmail(current.email) } : {}),
    ...(onboard && !current.onboardedAt ? { onboardedAt: now } : {}),
  };
  try {
    await db.batch([
      db.update(schema.members).set(set).where(eq(schema.members.id, actor.id)),
      ...(onboard ? [auditInsert(db, actor.id, 'member.onboard', 'member', actor.id)] : []),
    ]);
  } catch (e) {
    if (String((e as Error)?.cause ?? e).includes('members.student_number')) {
      return apiError(c, 409, 'STUDENT_NUMBER_TAKEN', 'Already registered, contact an adviser', { field: 'studentNumber' });
    }
    throw e;
  }
  const saved = (await db.select().from(schema.members).where(eq(schema.members.id, actor.id)).get())!;
  return c.json(toMemberDTO(saved));
}
