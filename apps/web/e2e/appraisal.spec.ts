import { expect, test } from '@playwright/test';
import { CIDS, IDS, TINY_PNG, bestFitRuleNow, maxRateAgeNow, seedAppraisalBasics, seedWaitingAppraisal } from './appraisal-data';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';

// Owner: 3a track B. Appraisal journeys. The second test saves appraisal.bestFitRule (HIGHEST_ELIGIBLE_AMOUNT) in the
// shared E2E database; the first reads the current rule rather than assuming it is unset (order independence).
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await seedAppraisalBasics();
  await seedWaitingAppraisal(IDS.waitingFunctional, CIDS.waiting);
  await seedWaitingAppraisal(IDS.waitingWithdraw, CIDS.withdraw);
});

let photoUrl = '';

test('the appraiser takes a waiting customer, weighs a jewel with a photo and completes at today’s approved rate', async ({ page }) => {
  await loginAs(page, E2E.appraiser);
  await page.goto('/appraisals');
  await expect(page.getByRole('heading', { level: 1, name: 'Appraisals' })).toBeVisible();
  await page.getByRole('button', { name: `Take the appraisal of ${CIDS.waiting}` }).click();
  await page.waitForURL(`**/appraisals/${IDS.waitingFunctional}`);
  await expect(page.getByText(`${CIDS.waiting} · Saroja Devi`)).toBeVisible();
  await expect(page.getByText('Appraiser: Anand Appraiser')).toBeVisible();

  await page.getByLabel('Description').fill('Gold chain');
  await page.getByLabel('Category').selectOption('CHAIN');
  // A comma is never guessed (12,345 could be 12.345 g or 12 kg).
  await page.getByLabel('Gross weight (g)').fill('12,345');
  await page.getByLabel('Stone weight (g)').fill('0.250');
  await page.getByLabel('Test method').selectOption('TOUCHSTONE');
  await page.getByLabel('Tested purity').fill('999');
  await page.getByLabel('Value at purity').selectOption('999');
  await page.getByRole('button', { name: 'Add jewel' }).click();
  await expect(page.getByText('Use a dot for decimals, not a comma, like 12.345')).toBeVisible();
  await page.getByLabel('Gross weight (g)').fill('10.250');
  await page.getByRole('button', { name: 'Add jewel' }).click();
  await expect(page.getByText('Jewel added.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Jewel 1 · Gold chain' })).toBeVisible();
  await expect(page.getByText('10.250 g gross · 0.250 g stone · 10.000 g net')).toBeVisible();

  await page.getByLabel('Add photo of jewel 1').setInputFiles({ name: 'chain.png', mimeType: 'image/png', buffer: TINY_PNG });
  await expect(page.getByText('Photo added.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Photo 1 of jewel 1' })).toBeVisible();
  // The photo is served only to signed-in staff who may see the appraisal.
  photoUrl = `/appraisals/${IDS.waitingFunctional}/photos/${await page.locator('li[data-row-id]').first().getAttribute('data-row-id')}/1`;
  const photo = await page.request.get(photoUrl);
  expect(photo.status()).toBe(200);
  expect(photo.headers()['content-type']).toBe('image/png');

  await page.getByRole('button', { name: 'Complete appraisal' }).click();
  await page.getByRole('button', { name: /Yes, value at today/ }).click();
  // The form is replaced by the result: the status badge and the value.
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
  // 10.000 g of 999 at ₹8,000/g.
  await expect(page.getByText('₹80,000').first()).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'E2E-GOLD' });
  // min(10 g × ₹5,000, 75% of ₹80,000) = ₹50,000.
  await expect(row.getByText('₹50,000')).toBeVisible();
  if ((await bestFitRuleNow()) === null) {
    await expect(page.getByText('The MD has not chosen a best-fit rule yet, so no scheme is recommended.', { exact: false })).toBeVisible();
  }
  await logout(page);
});

test('the MD chooses the best-fit rule (nothing preselected), then a re-completed appraisal recommends a scheme', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/appraisals/settings');
  await expect(page.getByRole('heading', { level: 1, name: 'Appraisal settings' })).toBeVisible();
  const card = page.locator('form').filter({ has: page.getByRole('radio') });
  if ((await bestFitRuleNow()) === null) {
    for (const r of await card.getByRole('radio').all()) await expect(r).not.toBeChecked();
    await card.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Choose how the recommended scheme is picked.')).toBeVisible();
  }
  await card.getByLabel('The highest eligible amount', { exact: true }).check();
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText('Saved.')).toBeVisible();
  await expect(page.getByText('Now: The highest eligible amount')).toBeVisible();
  if ((await maxRateAgeNow()) === null) await expect(page.getByText('Not set yet — loans cannot be booked until an MD sets it.')).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.appraiser);
  await page.goto(`/appraisals/${IDS.waitingFunctional}`);
  await page.getByRole('button', { name: 'Reopen to change jewels' }).click();
  await page.getByRole('button', { name: 'Yes, reopen' }).click();
  await expect(page.getByText('Draft', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Value of the gold' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Complete appraisal' }).click();
  await page.getByRole('button', { name: /Yes, value at today/ }).click();
  await expect(page.getByText('Recommended scheme', { exact: true })).toBeVisible();
  await expect(page.getByText('Why: the highest eligible amount (₹50,000)')).toBeVisible();
});

test('the OH starts an appraisal by CID and cancels it; a cancelled appraisal cannot be changed', async ({ page }) => {
  await loginAs(page, E2E.oh);
  await page.goto('/appraisals');
  await page.getByLabel('Customer CID').fill('CID9999');
  await page.getByRole('button', { name: 'Start appraisal' }).click();
  await expect(page.getByText('No customer with this CID was found in your branch.')).toBeVisible();
  await page.getByLabel('Customer CID').fill(CIDS.start.toLowerCase());
  await page.getByRole('button', { name: 'Start appraisal' }).click();
  await page.waitForURL(/\/appraisals\/[0-9a-f-]{36}$/);
  await expect(page.getByText(`${CIDS.start} · Muthu Kumar`)).toBeVisible();
  const url = page.url();
  // The OH can cancel with a reason.
  await page.getByLabel('Reason', { exact: true }).fill('Customer changed their mind');
  await page.getByRole('button', { name: 'Cancel appraisal' }).click();
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.appraiser);
  await page.goto(url);
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add jewel' })).toHaveCount(0);
});

test('jewel photos are branch-scoped: staff of another branch get 404', async ({ page }) => {
  expect(photoUrl).not.toBe('');
  await loginAs(page, E2E.operationsB2);
  expect((await page.request.get(photoUrl)).status()).toBe(404);
  await logout(page);
  await loginAs(page, E2E.operations);
  expect((await page.request.get(photoUrl)).status()).toBe(200);
});

test('Operations withdraws its own waiting request', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/appraisals/${IDS.waitingWithdraw}`);
  await expect(page.getByText(`${CIDS.withdraw} · Kannan P`)).toBeVisible();
  await page.getByLabel('Reason', { exact: true }).fill('Customer will come next week');
  await page.getByRole('button', { name: 'Withdraw request' }).click();
  await page.getByRole('button', { name: 'Yes, withdraw it' }).click();
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Withdraw request' })).toHaveCount(0);
});
