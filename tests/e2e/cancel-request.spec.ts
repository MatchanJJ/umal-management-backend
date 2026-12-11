import { expect, test } from '@playwright/test';
import { apiAssign, apiEvent, email, ensureTerm, runId, signInAs, userPage } from './helpers';

// Q13: a member can't make a shift → asks from their home page → an adviser keeps them or confirms the removal.
test('member_asks_off_adviser_keeps_one_and_confirms_another', async ({ page, browser }) => {
  await signInAs(page, email('e2e.cr.adviser'), 'adviser', 'Adviser');
  await ensureTerm(page);
  const first = `Cy${runId}`;
  const me = await userPage(browser, email('e2e.cr.member'), { firstName: first });
  const memberId = ((await (await me.request.get('/api/me')).json()) as { member: { id: number } }).member.id;
  const keep = await apiEvent(page, { title: `Keep me ${runId}`, startAt: '2027-08-02T08:00', endAt: '2027-08-02T10:00', requiredVolunteers: 2 });
  const drop = await apiEvent(page, { title: `Drop me ${runId}`, startAt: '2027-08-03T13:00', endAt: '2027-08-03T15:00', requiredVolunteers: 2 });
  await apiAssign(page, keep.id, keep.shifts[0].id, [memberId]);
  await apiAssign(page, drop.id, drop.shifts[0].id, [memberId]);

  // Member asks off both shifts.
  await me.goto('/me/');
  const upcoming = me.getByRole('region', { name: 'Upcoming shifts' });
  for (const title of [`Keep me ${runId}`, `Drop me ${runId}`]) {
    await upcoming.getByRole('listitem').filter({ hasText: title }).getByRole('button', { name: "Can't make it" }).click();
    await me.getByLabel('Reason').fill(`Exam for ${title}`);
    await me.getByRole('button', { name: 'Send request' }).click();
    await expect(me.getByText('Request sent to the advisers')).toBeVisible();
    await expect(upcoming.getByRole('listitem').filter({ hasText: title }).getByText('waiting for an adviser')).toBeVisible();
  }

  // Adviser keeps them on the first shift from the event roster.
  await page.goto(`/events/view/?id=${keep.id}`);
  await expect(page.getByText(`Exam for Keep me ${runId}`)).toBeVisible();
  await page.getByRole('button', { name: 'Keep on shift' }).click();
  await expect(page.getByText(/Kept .* on the shift/)).toBeVisible();
  await expect(page.getByText(`Exam for Keep me ${runId}`)).toHaveCount(0);

  // ...and confirms the second from the dashboard.
  await page.goto('/dashboard/');
  const requests = page.getByRole('region', { name: /Can't make it/ });
  const item = requests.getByRole('listitem').filter({ hasText: `Drop me ${runId}` });
  await item.getByRole('button', { name: 'Confirm removal' }).click();
  await expect(page.getByText(/The shift is open again/)).toBeVisible();
  await expect(requests.getByText(`Drop me ${runId}`)).toHaveCount(0);

  // Member: still on the kept shift (can ask again), gone from the dropped one.
  await me.reload();
  await expect(upcoming.getByRole('listitem').filter({ hasText: `Keep me ${runId}` }).getByRole('button', { name: "Can't make it" })).toBeVisible();
  await expect(upcoming.getByText(`Drop me ${runId}`)).toHaveCount(0);
});
