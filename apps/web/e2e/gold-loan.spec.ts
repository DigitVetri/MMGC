// Owner: 3a track F. The journey screens up to the review, and the loans list / loan page, on directly seeded data.
// Submitting runs the workflow (track C) and paying out runs track D: the end-to-end journey is the integration spec's.
import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { retireGoldLoanSeed, seedGoldLoan, type GoldLoanSeed } from './gold-loan-seed';
import { goldLoanRequestHref } from '../src/lib/loan-links';
import { loginAs } from './helpers';

let seed: GoldLoanSeed;
test.beforeAll(async () => { seed = await seedGoldLoan(); });
test.afterAll(async () => { await retireGoldLoanSeed(seed); });

test('Operations starts a gold loan: customer by CID (never in the URL), completed appraisal, scheme, amount, documents, review; the draft survives a reload', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto('/loans/new');
  await expect(page.getByRole('heading', { level: 1, name: 'What does the customer want?' })).toBeVisible();
  // Stage 3b: the nav also has "Top-up eligible" — the start screen's own entry.
  await expect(page.getByRole('link', { name: 'Top-up', exact: true })).toBeVisible();
  // Stage 5 is built: the takeover entry is a real link now (no "Stage 5" placeholder).
  await expect(page.getByRole('link', { name: /Takeover from another lender/ })).toHaveAttribute('href', '/takeovers/new');
  await page.getByRole('link', { name: /Gold loan/ }).click();
  // Registering a new customer comes back to the journey (a same-site `next`, never personal data).
  await expect(page.getByRole('link', { name: 'Register a new customer' })).toHaveAttribute('href', '/customers/new?next=%2Floans%2Fnew%3Fservice%3Dgold');

  // A CID no spec ever creates (registration specs take the low numbers; seeds draw below 99999999).
  await page.getByLabel('Customer ID (CID)').fill('CID99999999');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText(/No customer with this CID/)).toBeVisible();
  await page.getByLabel('Customer ID (CID)').fill(seed.cid.toLowerCase());
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(`**/loans/new?customer=${seed.customerId}`);
  expect(page.url()).not.toContain(seed.cid);
  await expect(page.getByText(seed.customerName)).toBeVisible();

  await page.getByRole('link', { name: 'Use this appraisal' }).click();
  await page.waitForURL(`**/loans/new?appraisal=${seed.appraisalId}`);
  // One step indicator for the whole journey, the live step marked.
  const steps = page.getByRole('navigation', { name: 'Gold loan steps' });
  await expect(steps).toHaveCount(1);
  await expect(steps.locator('[aria-current="step"]')).toHaveText(/Scheme/);
  // The gold rate's age against the MD's limit (the same limit booking applies).
  await expect(page.getByText(/Valued at the gold rate of/)).toBeVisible();
  // Scheme: the recommendation is pre-selected; the ineligible scheme cannot be chosen.
  await expect(page.getByRole('radio', { name: new RegExp(`Gold Plus ${seed.run}`) })).toBeChecked();
  await expect(page.getByRole('radio', { name: new RegExp(`Gold Saver ${seed.run}`) })).toBeDisabled();
  await expect(page.getByText('LTV above the scheme’s limit')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(steps.locator('[aria-current="step"]')).toHaveText(/Amount/);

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
  // The chosen scheme with its version, rate, tenure and eligible amount.
  await expect(page.getByText(new RegExp(`Gold Plus ${seed.run} \\(E2EA${seed.run} · version 1\\)`))).toBeVisible();
  await expect(page.getByText('3% a month · 12 months · Up to ₹1,00,000')).toBeVisible();
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(page.getByRole('button', { name: 'Yes, submit for ₹72,000' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Submit for approval' })).toBeVisible();
});

test('opening the choice screen and reloading without a change leaves no draft behind', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/new?appraisal=${seed.appraisalId}`);
  await expect(page.getByRole('heading', { name: 'Choose a scheme' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Choose a scheme' })).toBeVisible();
  await expect(page.getByText('Your unfinished choices for this appraisal were restored.')).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('mmgc.goldLoanDraft')))).toEqual([]);
});

test('with no scheme chosen, Continue puts focus on the first scheme that can be chosen, never a disabled one', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/new?appraisal=${seed.second.noBestAppraisalId}`);
  const saver = page.getByRole('radio', { name: new RegExp(`Gold Saver ${seed.run}`) });
  const plus = page.getByRole('radio', { name: new RegExp(`Gold Plus ${seed.run}`) });
  await expect(saver).toBeDisabled(); // listed first
  await expect(plus).not.toBeChecked();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(plus).toBeFocused();
  await expect(page.locator('fieldset[aria-describedby="scheme-error"]')).toHaveCount(1);
  await expect(page.locator('#scheme-error')).toBeVisible();
});

test('an appraisal still held by a sent-back request links to that request instead of being used again', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/new?customer=${seed.second.customerId}`);
  const openRequest = page.getByRole('link', { name: `Open request ${seed.second.heldRequestRef}` });
  await expect(openRequest).toHaveAttribute('href', goldLoanRequestHref(seed.second.heldRequestId));
  await expect(page.getByRole('link', { name: 'Use this appraisal' })).toHaveCount(1); // only the free one
  await page.goto(`/loans/new?appraisal=${seed.second.heldAppraisalId}`);
  await expect(page.getByRole('link', { name: `Open request ${seed.second.heldRequestRef}` })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Choose a scheme' })).toHaveCount(0);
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
  // Rounding is part of the interest (track A), so it is not a separate line of the amount due.
  const due = page.locator('dl').filter({ hasText: 'Total due' }).first();
  await expect(due).toBeVisible();
  await expect(due.getByText('Interest', { exact: true })).toBeVisible();
  await expect(due.getByText(/Rounding/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Explain this amount' }).click();
  const drawer = page.getByRole('dialog', { name: 'How the amount is worked out' });
  await expect(drawer.getByText('Interest', { exact: true }).first()).toBeVisible();
  await drawer.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByText('Rope chain')).toBeVisible();
  await expect(page.getByText('(Chain)', { exact: true })).toBeVisible(); // the category's label from appraisal.jewelCategories, not its code
  await expect(page.getByText('HUID AB12CD')).toBeVisible();
  await expect(page.getByText('3% a month').first()).toBeVisible();
  await expect(page.getByText('monthly rate ÷ 30 per day')).toBeVisible();
  await expect(page.getByText('the loan day, not the closing day')).toBeVisible();
  await expect(page.getByText('Paid out')).toBeVisible();
  await expect(page.getByText('Draft wording')).toBeVisible();

  // I-2: the loan's PDFs open through the documents route only (a signed link bound to the document and this person).
  const href = (await page.getByRole('link', { name: 'Download Loan agreement' }).getAttribute('href'))!;
  expect(href).toMatch(/^\/api\/documents\/[0-9a-f-]{36}\/file\?t=/);
  const pdf = await page.request.get(href);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect(pdf.headers()['cache-control']).toContain('no-store');
  expect((await page.request.get(`/api/documents/${seed.otherLoanDocumentId}/file?t=${href.split('t=')[1]}`)).status()).toBe(403);
  expect((await page.request.get(`/loans/${seed.loanId}/documents/${seed.otherLoanDocumentId}`)).status()).toBe(404);
  // Gold photos come only through their own loan, never cached.
  const photo = await page.request.get(`/loans/${seed.loanId}/lot-photos/1`);
  expect(photo.status()).toBe(200);
  expect(photo.headers()['content-type']).toBe('image/png');
  expect(photo.headers()['cache-control']).toBe('private, no-store');
  expect((await page.request.get(`/loans/${seed.loanId}/lot-photos/2`)).status()).toBe(404);
});

test('a missing loan shows an in-page message, not a crash', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto('/loans/00000000-0000-4000-8000-000000000000');
  await expect(page.getByText('This loan was not found, or it is not in your branch.')).toBeVisible();
});
