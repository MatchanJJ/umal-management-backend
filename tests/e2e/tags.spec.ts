import { expect, test } from '@playwright/test';
import { apiEvent, email, ensureTerm, runId, signInAs } from './helpers';

test('staff_add_a_tag_put_it_on_an_event_and_filter_the_list_by_it', async ({ page }) => {
  await signInAs(page, email('e2e.tags.adviser'), 'adviser', 'Adviser');
  await ensureTerm(page);

  // Settings → Tags: add, then rename.
  const tag = `Drone ${runId}`;
  await page.goto('/settings/');
  await page.getByRole('tab', { name: 'Tags' }).click();
  await page.getByLabel('Tag name').fill(`Dron ${runId}`);
  await page.getByRole('button', { name: 'Add tag' }).click();
  await expect(page.getByText(`Added Dron ${runId}`)).toBeVisible();
  await page.getByRole('button', { name: `Rename Dron ${runId}` }).click();
  await page.getByLabel(`New name for Dron ${runId}`).fill(tag);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(`Renamed to ${tag}`)).toBeVisible();

  // New event with the tag; its page shows it.
  await page.goto('/events/new/');
  await page.getByLabel('Title').fill(`Aerial ${runId}`);
  await page.getByRole('group', { name: 'Tags' }).getByLabel(tag).check();
  await page.getByLabel('Starts').fill('2027-08-11T08:00');
  await page.getByLabel('Ends').fill('2027-08-11T12:00');
  await page.getByLabel('Volunteers needed').fill('2');
  await page.getByRole('button', { name: 'Create event' }).click();
  await expect(page.getByRole('heading', { name: `Aerial ${runId}` })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Tags' })).toHaveText(tag);

  // Events list: filtering by the tag leaves out an untagged event.
  await apiEvent(page, { title: `Desk ${runId}`, startAt: '2027-08-11T08:00', endAt: '2027-08-11T12:00', requiredVolunteers: 2 }, false);
  await page.goto('/events/');
  await expect(page.getByText(`Desk ${runId}`)).toBeVisible();
  await page.getByRole('combobox', { name: 'Tag', exact: true }).click();
  await page.getByRole('option', { name: tag }).click();
  await expect(page.getByRole('link', { name: new RegExp(`Aerial ${runId}`) })).toBeVisible();
  await expect(page.getByText(`Desk ${runId}`)).toHaveCount(0);
});
