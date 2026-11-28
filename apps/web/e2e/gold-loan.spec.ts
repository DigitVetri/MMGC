// Owner: 3a track F. The journey screens up to the review, and the loans list / loan page, on directly seeded data.
// Submitting runs the workflow (track C) and paying out runs track D: the end-to-end journey is the integration spec's.
import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { seedGoldLoan, type GoldLoanSeed } from './gold-loan-seed';
import { loginAs } from './helpers';

let seed: GoldLoanSeed;
test.beforeAll(async () => { seed = await seedGoldLoan(); });

test('Operations starts a gold loan: customer by CID (never in the URL), completed appraisal, scheme, amount, documents, review; the draft survives a reload', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto('/loans/new');
  await expect(page.getByRole('heading', { level: 1, name: 'What does the customer want?' })).toBeVisible();
  await expect(page.getByText('Top-up')).toBeVisible();
  await expect(page.getByText('Stage 5')).toBeVisible();
  await page.getByRole('link', { name: /Gold loan/ }).click();

  await page.getByLabel('Customer ID (CID)').fill('CID00000001');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText(/No customer with this CID/)).toBeVisible();
  await page.getByLabel('Customer ID (CID)').fill(seed.cid.toLowerCase());
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(`**/loans/new?customer=${seed.customerId}`);
  expect(page.url()).not.toContain(seed.cid);
  await expect(page.getByText(seed.customerName)).toBeVisible();

  await page.getByRole('link', { name: 'Use this appraisal' }).click();
  await page.waitForURL(`**/loans/new?appraisal=${seed.appraisalId}`);
  // Scheme: the recommendation is pre-selected; the ineligible scheme cannot be chosen.
  await expect(page.getByRole('radio', { name: new RegExp(`Gold Plus ${seed.run}`) })).toBeChecked();
  await expect(page.getByRole('radio', { name: new RegExp(`Gold Saver ${seed.run}`) })).toBeDisabled();
  await expect(page.getByText('LTV above the scheme’s limit')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();

  // Amount: more than eligible is refused on the screen; the LTV follows the amount.
  const amount = page.getByLabel('Loan amount (₹)');
  await amount.fill('1,00,001');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('This is more than the gold is eligible for under the chosen scheme.')).toBeVisible();
  await amount.fill('72,000');
  await expect(page.getByText(/LTV at this amount: 50% of the gold’s value ₹1,44,000/)).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();

  // Documents: no GOLD_LOAN checklist is set up (the PDF does not list one) → the screen says so.
  await expect(page.getByText(/No gold-loan document checklist is set up yet/)).toBeVisible();

  // The draft is autosaved: a reload comes back to the same step with the same amount.
  await page.reload();
  await expect(page.getByText('Your unfinished choices for this appraisal were restored.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();

  // Review: an in-app summary and a two-step submit (no browser dialogs).
  await expect(page.getByRole('heading', { name: 'Check and submit' })).toBeVisible();
  await expect(page.getByText('₹72,000', { exact: true })).toBeVisible();
  await expect(page.getByText(/2 jewels · 20.000 g net · ₹1,44,000/)).toBeVisible();
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(page.getByRole('button', { name: 'Yes, submit for ₹72,000' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Submit for approval' })).toBeVisible();
});

test('the loans list searches by POST and opens the loan page with its gold, scheme rules and documents', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto('/loans');
  await expect(page.getByRole('heading', { level: 1, name: 'Loans' })).toBeVisible();
  await page.getByLabel('Search loans').fill(seed.customerName);
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText(/2 loans match/)).toBeVisible();
  expect(page.url()).not.toContain('Murugan');
  await page.getByText(seed.subHead, { exact: true }).click();
  await expect(page.getByRole('dialog', { name: seed.subHead })).toBeVisible();
  await page.getByRole('dialog').getByRole('link', { name: 'Open the loan page' }).click();
  await page.waitForURL(`**/loans/${seed.loanId}`);

  await expect(page.getByRole('heading', { level: 1, name: `Loan ${seed.subHead}` })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Amount due today' })).toBeVisible();
  await expect(page.getByText('Rope chain')).toBeVisible();
  await expect(page.getByText('HUID AB12CD')).toBeVisible();
  await expect(page.getByText('2% a month').first()).toBeVisible();
  await expect(page.getByText('monthly rate ÷ 30 per day')).toBeVisible();
  await expect(page.getByText('Paid out')).toBeVisible();
  await expect(page.getByText('Draft wording')).toBeVisible();

  // Files come only through their own loan.
  const pdf = await page.request.get(`/loans/${seed.loanId}/documents/${(await page.getByRole('link', { name: 'Download Loan agreement' }).getAttribute('href'))!.split('/').pop()}`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect(pdf.headers()['cache-control']).toContain('no-store');
  expect((await page.request.get(`/loans/${seed.loanId}/documents/${seed.otherLoanDocumentId}`)).status()).toBe(404);
  const photo = await page.request.get(`/loans/${seed.loanId}/lot-photos/1`);
  expect(photo.status()).toBe(200);
  expect(photo.headers()['content-type']).toBe('image/png');
  expect((await page.request.get(`/loans/${seed.loanId}/lot-photos/2`)).status()).toBe(404);
});

test('a missing loan shows an in-page message, not a crash', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto('/loans/00000000-0000-4000-8000-000000000000');
  await expect(page.getByText('This loan was not found, or it is not in your branch.')).toBeVisible();
});
