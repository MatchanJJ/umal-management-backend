import AxeBuilder from '@axe-core/playwright';
import { expect, request, type APIRequestContext, type Browser, type Page } from '@playwright/test';

export const BASE = 'http://localhost:3100';
/** Unique per run: the local D1 keeps data between runs. */
export const runId = Date.now().toString().slice(-6);

/** Signs `page` in through the ENV-gated test login (the cookie lands in the page's context). */
export async function signInAs(page: Page, email: string, role: 'member' | 'adviser', firstName?: string) {
  const res = await page.request.post('/api/test/login', { data: { email, role, firstName } });
  expect(res.status(), await res.text()).toBe(200);
}

/** A separate signed-in API context, so creating members never replaces the page's adviser session. `teams`: names (default Ambassadors). */
export async function apiAs(email: string, role: 'member' | 'adviser', firstName?: string, teams?: string[]): Promise<APIRequestContext> {
  const ctx = await request.newContext({ baseURL: BASE });
  const res = await ctx.post('/api/test/login', { data: { email, role, firstName, teams } });
  expect(res.status(), await res.text()).toBe(200);
  return ctx;
}

/** Unique test email; the x keeps it from looking like a student-number email (6 digits before @). */
export const email = (tag: string) => `${tag}.x${runId}@umindanao.edu.ph`;

type LoginOpts = { role?: 'member' | 'adviser'; firstName?: string; onboarded?: boolean; access?: 'approved' | 'pending' };
/** A second browser user (own cookies) signed in through the test login; returns its page. */
export async function userPage(browser: Browser, address: string, opts: LoginOpts = {}): Promise<Page> {
  const ctx = await browser.newContext({ baseURL: BASE });
  const page = await ctx.newPage();
  const res = await page.request.post('/api/test/login', { data: { email: address, role: opts.role ?? 'member', ...opts } });
  expect(res.status(), await res.text()).toBe(200);
  return page;
}

/** A first sign-in lands on the privacy notice; acknowledge it and wait for onboarding. */
export async function acceptPrivacy(page: Page) {
  await expect(page).toHaveURL(/\/privacy\/$/);
  await page.getByLabel(/I have read this notice/).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/onboarding\/$/);
}

/** Puts the event's shifts on Ambassadors (every test member's team) unless the body names a team. */
export async function onAmbassadors(page: Page, body: { shifts?: object[] }) {
  const teams = (await (await page.request.get('/api/teams')).json()) as { id: number; name: string }[];
  const teamId = teams.find((t) => t.name === 'Ambassadors')!.id;
  return body.shifts ? { ...body, shifts: body.shifts.map((s) => ({ teamId, ...s })) } : { teamId, ...body };
}

/** Creates an event over the API (as the page's adviser) and optionally publishes it; returns the event with shifts. */
export async function apiEvent(page: Page, body: object, publish = true) {
  const res = await page.request.post('/api/events', { data: await onAmbassadors(page, body) });
  expect(res.status(), await res.text()).toBe(201);
  let ev = (await res.json()) as { id: number; version: number; shifts: { id: number; label: string }[] };
  if (publish) {
    const p = await page.request.patch(`/api/events/${ev.id}`, { data: { status: 'published', expectedVersion: ev.version } });
    expect(p.status(), await p.text()).toBe(200);
    ev = await p.json();
  }
  return ev;
}

/** Assigns members to one shift over the API (manual source). */
export async function apiAssign(page: Page, eventId: number, shiftId: number, memberIds: number[]) {
  const ev = (await (await page.request.get(`/api/events/${eventId}`)).json()) as { version: number };
  const res = await page.request.post(`/api/events/${eventId}/assignments`, { data: { expectedVersion: ev.version, source: 'manual', items: [{ shiftId, memberIds }] } });
  expect(res.status(), await res.text()).toBe(201);
}

/** Ensures an active term covers the e2e dates (2027-08-02 … 2027-08-04). */
export async function ensureTerm(page: Page) {
  const terms = (await (await page.request.get('/api/terms')).json()) as { id: number; startDate: string; endDate: string; isActive: boolean }[];
  let term = terms.find((t) => t.startDate <= '2027-08-02' && t.endDate >= '2027-08-04');
  if (!term) {
    const res = await page.request.post('/api/terms', { data: { name: `E2E term ${runId}`, startDate: '2027-07-01', endDate: '2027-12-15' } });
    expect(res.status(), await res.text()).toBe(201);
    term = await res.json();
  }
  if (!term!.isActive) expect((await page.request.post(`/api/terms/${term!.id}/activate`)).status()).toBe(200);
  return term!;
}

// NFR-6 / Design Brief §8: WCAG 2.2 AA on every route, including colour contrast on the rendered page.
// Fails on serious or critical violations; minor and moderate ones are printed but don't block.
export async function audit(page: Page, path: string, navigate = true) {
  if (navigate) await page.goto(path);
  await page.waitForLoadState('networkidle');
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .exclude('nextjs-portal') // Next.js dev overlay, not part of the app
    .analyze();
  const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  for (const v of violations.filter((v) => !blocking.includes(v))) console.log(`[a11y ${v.impact}] ${path} ${v.id}: ${v.help}`);
  const report = blocking.map(
    (v) => `${v.id} (${v.impact}): ${v.help}\n  ${v.nodes.slice(0, 5).map((n) => `${n.html.slice(0, 120)}\n    ${(n.failureSummary ?? '').replace(/\s+/g, ' ')}`).join('\n  ')}`,
  );
  expect.soft(report, `${path} has accessibility violations`).toEqual([]);
}
