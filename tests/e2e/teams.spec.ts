import { expect, test } from '@playwright/test';
import { email, runId, signInAs, userPage } from './helpers';

test('staff_add_a_team_rename_it_and_put_a_member_in_it', async ({ page, browser }) => {
  await signInAs(page, email('e2e.teams.adviser'), 'adviser', 'Adviser');
  const first = `Tea${runId}`;
  const member = await userPage(browser, email('e2e.teams.member'), { firstName: first });
  const memberId = ((await (await member.request.get('/api/me')).json()) as { member: { id: number } }).member.id;

  // Settings → Teams: add, then rename.
  const team = `Video ${runId}`;
  await page.goto('/settings/');
  await page.getByRole('tab', { name: 'Teams' }).click();
  await page.getByLabel('Team name').fill(team);
  await page.getByRole('button', { name: 'Add team' }).click();
  await expect(page.getByText(`Added ${team}`)).toBeVisible();
  await page.getByRole('button', { name: `Rename ${team}` }).click();
  await page.getByLabel(`New name for ${team}`).fill(`${team} crew`);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(`Renamed to ${team} crew`)).toBeVisible();

  // Member profile: they joined Ambassadors on approval; add the new team.
  await page.goto(`/members/view/?id=${memberId}`);
  const teams = page.getByRole('region', { name: 'Teams' });
  await expect(teams.getByLabel('Ambassadors')).toBeChecked();
  await teams.getByLabel(`${team} crew`).check();
  await teams.getByRole('button', { name: 'Save teams' }).click();
  await expect(page.getByText('Teams saved')).toBeVisible();

  // Members list: the Team filter finds them, and the Team column lists both.
  await page.goto('/members/');
  await page.getByLabel('Team').click();
  await page.getByRole('option', { name: `${team} crew` }).click();
  await expect(page.getByRole('row').filter({ hasText: first })).toContainText(`Ambassadors, ${team} crew`);
});
