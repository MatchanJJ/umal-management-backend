import { expect, test } from '@playwright/test';
import { email, runId, signInAs, userPage } from './helpers';

test('staff_define_a_lead_role_and_give_it_to_a_member', async ({ page, browser }) => {
  await signInAs(page, email('e2e.roles.adviser'), 'adviser', 'Adviser');
  const member = await userPage(browser, email('e2e.roles.member'), { firstName: `Lea${runId}` });
  const memberId = ((await (await member.request.get('/api/me')).json()) as { member: { id: number } }).member.id;
  const tag = `Shoot ${runId}`;
  expect((await page.request.post('/api/tags', { data: { name: tag } })).status()).toBe(201);

  // Settings → Roles: a role that staffs Production anywhere and Ambassadors on tagged events, and can create those events.
  const role = `Prod Lead ${runId}`;
  await page.goto('/settings/');
  await page.getByRole('tab', { name: 'Roles' }).click();
  await page.getByRole('button', { name: 'New role' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(role);
  await dialog.getByRole('button', { name: 'Add rule' }).click();
  await dialog.getByRole('combobox', { name: 'Rule 1 team' }).click();
  await page.getByRole('option', { name: 'Production', exact: true }).click();
  await dialog.getByRole('button', { name: 'Add rule' }).click();
  await dialog.getByRole('combobox', { name: 'Rule 2 team' }).click();
  await page.getByRole('option', { name: 'Ambassadors', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Rule 2 events' }).click();
  await page.getByRole('option', { name: tag, exact: true }).click();
  await dialog.getByRole('switch', { name: 'Mark attendance' }).click();
  await dialog.getByRole('switch', { name: 'Create and edit events' }).click();
  await dialog.getByRole('group', { name: 'Event tags' }).getByLabel(tag).check();
  await dialog.getByRole('button', { name: 'Add role' }).click();
  await expect(page.getByText(`Added ${role}`)).toBeVisible();
  const row = page.getByRole('listitem').filter({ hasText: role }).filter({ hasText: 'Staffs' }); // not the toast
  await expect(row).toContainText(`Staffs Ambassadors (${tag}); Production (any event)`);
  await expect(row).toContainText(`Can also mark attendance · create and edit events tagged ${tag}`);

  // Member profile: give them the role.
  await page.goto(`/members/view/?id=${memberId}`);
  const roles = page.getByRole('region', { name: 'Lead roles' });
  await roles.getByLabel(role).check();
  await roles.getByRole('button', { name: 'Save lead roles' }).click();
  await expect(page.getByText('Lead roles saved')).toBeVisible();

  // The member's session now reports the role.
  const me = (await (await member.request.get('/api/me')).json()) as { access: unknown };
  expect(me.access).toEqual({ staff: false, roles: [{ id: expect.any(Number), name: role }], canCreateEvents: true, eventTagIds: [expect.any(Number)] });
});
