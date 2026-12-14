import { expect, test, type Page } from '@playwright/test';
import { apiAs, apiEvent, audit, email, ensureTerm, runId, signInAs, userPage } from './helpers';

/** Search the add-volunteers dialog, tick one member and add them. */
async function add(page: Page, shift: string, name: string) {
  await page.getByRole('region', { name: shift }).getByRole('button', { name: 'Add volunteers' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Search members').fill(name);
  await dialog.locator('label', { hasText: name }).getByRole('checkbox').first().check();
  await dialog.getByRole('button', { name: /^Add 1$/ }).click();
  await expect(page.getByText(`Added 1 to ${shift}`)).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
}

// Attendance needs an ended shift (a real-time wait, see smoke.spec); the API tests cover a lead marking it.
test('a_lead_staffs_their_shifts_from_the_manage_page', async ({ page, browser }) => {
  await signInAs(page, email('e2e.lead.adviser'), 'adviser', 'Adviser');
  await ensureTerm(page);
  const teams = (await (await page.request.get('/api/teams')).json()) as { id: number; name: string }[];
  const [amb, prod] = ['Ambassadors', 'Production'].map((n) => teams.find((t) => t.name === n)!.id);
  const tag = (await (await page.request.post('/api/tags', { data: { name: `Video ${runId}` } })).json()) as { id: number };
  const role = await page.request.post('/api/lead-roles', {
    data: { name: `Shoot Lead ${runId}`, canAttendance: true, staffing: [{ teamId: prod, tagId: null }, { teamId: amb, tagId: tag.id }] },
  });
  expect(role.status(), await role.text()).toBe(201);

  const [pax, ama] = [`Pax${runId}`, `Ama${runId}`];
  await apiAs(email('e2e.lead.prod'), 'member', pax, ['Production']);
  await apiAs(email('e2e.lead.amb'), 'member', ama);
  const lead = await userPage(browser, email('e2e.lead'), { firstName: `Leo${runId}` });
  const leadId = ((await (await lead.request.get('/api/me')).json()) as { member: { id: number } }).member.id;
  const given = await page.request.put(`/api/members/${leadId}/lead-roles`, { data: { roleIds: [((await role.json()) as { id: number }).id] } });
  expect(given.status(), await given.text()).toBe(200);

  const shifts = (day: string) => [
    { label: 'Desk', startAt: `2027-08-${day}T08:00`, endAt: `2027-08-${day}T12:00`, requiredVolunteers: 2, teamId: amb },
    { label: 'Camera', startAt: `2027-08-${day}T08:00`, endAt: `2027-08-${day}T12:00`, requiredVolunteers: 2, teamId: prod },
  ];
  const shoot = `Shoot ${runId}`;
  const fair = `Fair ${runId}`;
  await apiEvent(page, { title: shoot, tagIds: [tag.id], shifts: shifts('06') }, false); // a draft: leads see it when it's theirs
  const plain = await apiEvent(page, { title: fair, shifts: shifts('07') });

  // Manage lists both; on the video shoot both shifts are theirs.
  await lead.goto('/me/');
  await lead.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Manage' }).click();
  await expect(lead.getByRole('link', { name: new RegExp(fair) })).toBeVisible();
  await lead.getByRole('link', { name: new RegExp(shoot) }).click();
  await expect(lead.getByRole('heading', { name: shoot })).toBeVisible();
  await expect(lead.getByRole('tab', { name: 'Attendance' })).toBeVisible();
  await expect(lead.getByRole('tab', { name: 'AssignAI' })).toHaveCount(0);
  await expect(lead.getByRole('button', { name: 'Publish' })).toHaveCount(0);
  await add(lead, 'Camera', pax);
  await add(lead, 'Desk', ama);
  await expect(lead.getByRole('region', { name: 'Desk' }).getByText(`${ama} Tester`)).toBeVisible();

  // Untagged event: only the Production shift is theirs; the ambassador desk shows names only.
  await lead.goto(`/events/view/?id=${plain.id}`);
  await expect(lead.getByRole('region', { name: 'Camera' }).getByRole('button', { name: 'Add volunteers' })).toBeVisible();
  await expect(lead.getByRole('region', { name: 'Desk' }).getByRole('button', { name: 'Add volunteers' })).toHaveCount(0);
  const refused = await lead.request.get(`/api/events/${plain.id}/candidates?shiftId=${plain.shifts.find((s) => s.label === 'Desk')!.id}`);
  expect(refused.status()).toBe(403);

  // The lead's screens pass the a11y audit and fit a 360 px phone (NFR-6, NFR-7). SHOTS=<dir> saves screenshots for review.
  const pages = ['/manage/', `/events/view/?id=${plain.id}`];
  const shot = (name: string) => process.env.SHOTS && lead.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
  for (const [i, path] of pages.entries()) {
    await audit(lead, path);
    await shot(`lead-${i}`);
  }
  await lead.setViewportSize({ width: 360, height: 800 });
  for (const [i, path] of pages.entries()) {
    await lead.goto(path);
    await lead.waitForLoadState('networkidle');
    await shot(`lead-${i}-360`);
    const overflow = await lead.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${path} scrolls sideways by ${overflow}px at 360 px`).toBeLessThanOrEqual(0);
  }
});
