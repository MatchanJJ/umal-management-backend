import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { apiAssign, apiEvent, email, ensureTerm, runId, signInAs, userPage } from './helpers';

// NFR-6 / Design Brief §8: WCAG 2.2 AA on every route, including colour contrast on the rendered page.
// Fails on serious or critical violations; minor and moderate ones are printed but don't block.
async function audit(page: Page, path: string, navigate = true) {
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

test('public_and_access_screens', async ({ page, browser }) => {
  await audit(page, '/login/');
  const pending = await userPage(browser, email('e2e.a11y.pending'), { access: 'pending' });
  await audit(pending, '/access/pending/');
  const fresh = await userPage(browser, email('e2e.a11y.fresh'), { onboarded: false });
  await audit(fresh, '/privacy/');
  await fresh.getByLabel(/I have read this notice/).check();
  await fresh.getByRole('button', { name: 'Continue' }).click();
  await expect(fresh).toHaveURL(/\/onboarding\/$/);
  await audit(fresh, '/onboarding/');
});

test('member_screens', async ({ page, browser }) => {
  await signInAs(page, email('e2e.a11y.adviser'), 'adviser', 'Adviser');
  await ensureTerm(page);
  const me = await userPage(browser, email('e2e.a11y.member'), { firstName: `Ana${runId}` });
  const memberId = ((await (await me.request.get('/api/me')).json()) as { member: { id: number } }).member.id;
  const ev = await apiEvent(page, { title: `A11y event ${runId}`, venue: 'Gym', startAt: '2027-08-03T08:00', endAt: '2027-08-03T12:00', requiredVolunteers: 3 });
  await apiAssign(page, ev.id, ev.shifts[0].id, [memberId]);

  for (const path of ['/me/', '/me/schedule/', '/me/availability/', '/me/history/', '/me/profile/', '/events/', `/events/view/?id=${ev.id}`]) {
    await audit(me, path);
  }
});

test('adviser_screens', async ({ page, browser }) => {
  await signInAs(page, email('e2e.a11y.adviser'), 'adviser', 'Adviser');
  await ensureTerm(page);
  const member = await userPage(browser, email('e2e.a11y.rostered'), { firstName: `Rio${runId}` });
  const memberId = ((await (await member.request.get('/api/me')).json()) as { member: { id: number } }).member.id;
  const ev = await apiEvent(page, { title: `A11y adviser event ${runId}`, startAt: '2027-08-04T08:00', endAt: '2027-08-04T12:00', requiredVolunteers: 2 });
  await apiAssign(page, ev.id, ev.shifts[0].id, [memberId]);
  // A pending "can't make it" request, so the dashboard section and roster banner are audited too.
  const mine = (await (await member.request.get('/api/me/assignments')).json()) as { upcoming: { assignmentId: number }[] };
  const ask = await member.request.post(`/api/me/assignments/${mine.upcoming.find((a) => a)!.assignmentId}/cancel-request`, { data: { reason: 'Exam' } });
  expect(ask.status(), await ask.text()).toBe(200);

  for (const path of [
    '/dashboard/',
    '/access/',
    '/members/',
    `/members/view/?id=${memberId}`,
    '/events/',
    '/events/new/',
    `/events/edit/?id=${ev.id}`,
    `/events/view/?id=${ev.id}`,
    '/reports/fairness/',
    '/audit/',
    '/settings/',
  ]) {
    await audit(page, path);
  }

  // Tabs whose content only renders when opened.
  await page.goto(`/events/view/?id=${ev.id}`);
  for (const tab of ['AssignAI', 'Attendance']) {
    await page.getByRole('tab', { name: tab }).click();
    await audit(page, `/events/view/ ${tab} tab`, false);
  }
  await page.goto('/settings/');
  for (const tab of ['Teams', 'Tags', 'Roles']) {
    await page.getByRole('tab', { name: tab }).click();
    await audit(page, `/settings/ ${tab} tab`, false);
  }
  await page.getByRole('button', { name: 'New role' }).click();
  await page.getByRole('switch', { name: 'Create and edit events' }).click();
  await page.getByRole('button', { name: 'Add rule' }).click();
  await audit(page, '/settings/ new role dialog', false);
});
