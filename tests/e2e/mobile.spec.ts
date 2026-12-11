import { expect, test, type Page } from '@playwright/test';
import { apiAssign, apiEvent, BASE, email, ensureTerm, runId, signInAs } from './helpers';

// NFR-7: every member screen is usable at 360 px. Members open the app from a Messenger link on their phone.
test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });

/** No sideways scrolling; set SHOTS=<dir> to also save a full-page screenshot for review. */
async function check(page: Page, name: string) {
  await page.waitForLoadState('networkidle');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `${name} scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(0);
}

async function memberPage(page: Page, tag: string, data: object) {
  const ctx = await page.context().browser()!.newContext({ baseURL: BASE, viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const res = await p.request.post('/api/test/login', { data: { email: email(tag), role: 'member', ...data } });
  expect(res.status(), await res.text()).toBe(200);
  return { p, memberId: ((await res.json()) as { memberId: number }).memberId };
}

test('first_sign_in_screens_fit_360', async ({ page }) => {
  await signInAs(page, email('e2e.mobile.adviser'), 'adviser', 'Adviser');
  await ensureTerm(page);
  const { p } = await memberPage(page, 'e2e.mobile.new', { onboarded: false, firstName: 'Bea' });
  await p.goto('/');
  await expect(p).toHaveURL(/\/privacy\/$/);
  await check(p, '01-privacy');
  await p.getByLabel(/I have read this notice/).check();
  await p.getByRole('button', { name: 'Continue' }).click();
  await expect(p).toHaveURL(/\/onboarding\/$/);
  await check(p, '02-onboarding-personal');
});

test('member_screens_fit_360', async ({ page }) => {
  await signInAs(page, email('e2e.mobile.adviser'), 'adviser', 'Adviser');
  const term = await ensureTerm(page);
  const { p, memberId } = await memberPage(page, 'e2e.mobile.member', { firstName: `Bea${runId}` });

  // Realistic content: a long event title and venue, classes, and blocked time.
  const long = `University Week Opening Ceremony and Parade ${runId}`;
  const ev = await apiEvent(page, {
    title: long,
    venue: 'UM Matina Gymnasium, Bolton Street Campus Grounds',
    startAt: '2027-08-03T07:00',
    endAt: '2027-08-03T12:00',
    requiredVolunteers: 4,
  });
  await apiAssign(page, ev.id, ev.shifts[0].id, [memberId]);
  const put = await p.request.put('/api/me/schedule', {
    data: {
      termId: term.id,
      entries: [1, 3, 5].flatMap((d) => [
        { dayOfWeek: d, startTime: '08:00', endTime: '09:30', label: 'CS 311 Software Engineering' },
        { dayOfWeek: d, startTime: '13:00', endTime: '14:30', label: 'PE 2' },
      ]),
    },
  });
  expect(put.status(), await put.text()).toBe(200);
  const block = await p.request.post('/api/me/unavailability', { data: { kind: 'weekly', dayOfWeek: 6, startTime: '08:00', endTime: '12:00', reason: 'Family' } });
  expect(block.status(), await block.text()).toBeLessThan(300);

  await p.goto('/me/');
  await check(p, '03-home');
  await p.getByRole('button', { name: 'Open menu' }).click();
  await expect(p.getByRole('dialog')).toBeVisible();
  await p.waitForTimeout(600); // let the sheet finish sliding in before the screenshot
  await check(p, '04-menu');
  await p.keyboard.press('Escape');

  await p.goto('/me/schedule/');
  await check(p, '05-schedule');
  await p.goto('/me/availability/');
  await check(p, '06-availability');
  await p.goto('/me/history/');
  await check(p, '07-history');
  await p.goto('/me/profile/');
  await check(p, '08-profile');
  await p.goto('/events/');
  await check(p, '09-events');
  await p.goto(`/events/view/?id=${ev.id}`);
  await check(p, '10-event-view');

  // Adviser on a phone: the member's history is cards, not a table that scrolls inside its box.
  await page.goto(`/members/view/?id=${memberId}`);
  const history = page.getByRole('region', { name: 'Assignment history' });
  await expect(history.getByRole('listitem').filter({ hasText: long })).toBeVisible();
  await expect(history.getByRole('table')).toBeHidden();
  await check(page, '11-adviser-member-history');
});
