import { Hono } from 'hono';
import { FairnessQuery } from '../../shared/reports';
import type { AppEnv } from '../env';
import { apiError } from '../errors';
import { requireStaff } from '../middleware/auth';
import { aiHealth, dashboard } from '../services/dashboard';
import { fairnessCsv, fairnessReport } from '../services/fairness';
import { hardRuleAuditPage, nameViolations } from '../services/hard-rule-audit';
import { getDb } from '../db/client';
import { z } from 'zod';
import { validate } from '../validate';

const AuditPageQuery = z.object({ after: z.coerce.number().int().min(0).default(0), termId: z.coerce.number().int().positive().optional() });

// FR-29 term fairness report and its CSV export; the adviser dashboard and AI health (App Flow §2, §10).
export const reports = new Hono<AppEnv>()
  .get('/dashboard', ...requireStaff, async (c) => c.json(await dashboard(c.env.DB)))
  .get('/ai-health', ...requireStaff, async (c) => c.json(await aiHealth(c.env.DB)))
  // Success metric G1 on production data. Paged (free-plan query cap): call again with ?after=nextAfter until it's null.
  .get('/hard-rule-audit', ...requireStaff, validate('query', AuditPageQuery), async (c) => {
    const { after, termId } = c.req.valid('query');
    const page = await hardRuleAuditPage(getDb(c.env), after, { termId });
    return c.json({ ...page, violations: await nameViolations(c.env.DB, page.violations) });
  })
  .get('/fairness', ...requireStaff, validate('query', FairnessQuery), async (c) => {
    const { termId, teamId } = c.req.valid('query');
    const r = await fairnessReport(c.env.DB, termId, teamId);
    return r ? c.json(r) : apiError(c, 404, 'NOT_FOUND', 'Term not found');
  })
  .get('/fairness.csv', ...requireStaff, validate('query', FairnessQuery), async (c) => {
    const { termId, teamId } = c.req.valid('query');
    const r = await fairnessReport(c.env.DB, termId, teamId);
    if (!r) return apiError(c, 404, 'NOT_FOUND', 'Term not found');
    const file = `fairness-${r.term.name.replace(/[^\w-]+/g, '-')}.csv`;
    return c.body(fairnessCsv(r), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${file}"` });
  });
