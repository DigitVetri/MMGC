// Stage 3a integration (G): the gold loan end to end, through every track's screens — a Stage 2 customer, Operations'
// journey (B's appraisal request), the appraiser's workbench, the approval chain (C), the two-person payout with a bank
// proof (D), the booked loan with its PDFs (E) and balance (A) on the loan page (F), the balanced ledger and the
// Customer 360. Then the two-person refusals, the cash block, and a request sent back and sent again on ANOTHER
// appraisal (decision 30 Nov).
import { expect, test, type Page } from '@playwright/test';
import { appraisals, createDb, desc, eq, requests } from '@mmgc/db';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { goldLoanJourney, openRequestPanel } from './stage3a-journey-flow';
import { retireJourney, seedJourney, seedSecondAppraisal, type JourneySeed } from './stage3a-journey-seed';

test.describe.configure({ mode: 'serial' });


const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
let seed: JourneySeed;
test.beforeAll(async () => { seed = await seedJourney(); });
test.afterAll(async () => {
  await retireJourney(seed);
  await pool.end();
});

const appraisalStatus = async (id: string) => (await db.select({ s: appraisals.status }).from(appraisals).where(eq(appraisals.id, id)))[0]!.s;
const requestStatus = async (id: string) => (await db.select({ s: requests.status }).from(requests).where(eq(requests.id, id)))[0]!.s;

/** The OH raises a ₹50,000 request on a seeded appraisal from the journey; returns the request. */
async function ohRaises(page: Page, appraisalId: string) {
  await loginAs(page, E2E.oh);
  await page.goto(`/loans/new?appraisal=${appraisalId}`);
  await page.getByRole('radio', { name: new RegExp(seed.schemeHigh.name) }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Loan amount (₹)').fill('50,000');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await page.getByRole('button', { name: 'Yes, submit for ₹50,000' }).click();
  await page.waitForURL('**/loans/new?request=*');
  return latestRequest();
}

/** Signs out from the home page (an open side panel can cover the phone menu button). */
async function signOut(page: Page) {
  await page.goto('/');
  await logout(page);
}

const latestRequest = async () =>
  (await db.select().from(requests).where(eq(requests.customerId, seed.customerId)).orderBy(desc(requests.createdAt)).limit(1))[0]!;

test('a gold loan from appraisal to a booked loan: PDFs, balance with its explanation, balanced books, Customer 360', async ({ page }) => {
  await goldLoanJourney(page, db, seed);
});

test('sent back, then sent again on ANOTHER appraisal (decision 30 Nov); the raiser never decides their own request', async ({ page }) => {
  // The OH raises this one (the OH may also check: a raiser never decides their own request).
  const first = await seedSecondAppraisal(seed);
  const other = await seedSecondAppraisal(seed);
  await loginAs(page, E2E.oh);
  await page.goto(`/loans/new?appraisal=${first}`);
  await page.getByRole('radio', { name: new RegExp(seed.schemeHigh.name) }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Loan amount (₹)').fill('50,000');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await page.getByRole('button', { name: 'Yes, submit for ₹50,000' }).click();
  await page.waitForURL('**/loans/new?request=*');
  const req = await latestRequest();
  const mine = await openRequestPanel(page, req.id, req.ref);
  await expect(mine.getByText(/You cannot decide this step/)).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.appraiser);
  const panel = await openRequestPanel(page, req.id, req.ref);
  await panel.getByLabel('Reason').fill('Weigh the bangle again on another appraisal');
  await panel.getByRole('button', { name: 'Send back' }).click();
  await panel.getByRole('button', { name: 'Yes, send back' }).click();
  await expect(panel.getByText('Weigh the bangle again on another appraisal')).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.oh);
  await page.goto(`/loans/new?request=${req.id}`);
  await expect(page.getByText(/Sent back: Weigh the bangle again/)).toBeVisible();
  await page.getByRole('link', { name: 'Use this appraisal instead' }).first().click();
  await page.waitForURL(`**/loans/new?request=${req.id}&use=*`);
  await page.getByRole('radio', { name: new RegExp(seed.schemeHigh.name) }).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Loan amount (₹)').fill('50,000');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Send again for approval' }).click();
  await page.getByRole('button', { name: 'Yes, submit for ₹50,000' }).click();
  await expect(page.getByText('Waiting for approval').first()).toBeVisible();

  const [r2] = await db.select().from(requests).where(eq(requests.id, req.id));
  expect(r2).toMatchObject({ status: 'PENDING', round: 2, currentStep: 'APPRAISER_CHECK' });
  const status = async (id: string) => (await db.select({ s: appraisals.status }).from(appraisals).where(eq(appraisals.id, id)))[0]!.s;
  expect(r2!.appraisalId).toBe(other);
  expect([await status(first), await status(other)]).toEqual(['COMPLETED', 'USED']);
  await logout(page);
});

// Final review M7 + product owner 30 Nov (Q1/Q2): the ways a request ends without a loan, each freeing its appraisal.
test('rejected: the appraisal is freed at once and a new request can use it (Q2)', async ({ page }) => {
  const a = await seedSecondAppraisal(seed);
  const req = await ohRaises(page, a);
  await signOut(page);
  await loginAs(page, E2E.appraiser);
  const panel = await openRequestPanel(page, req.id, req.ref);
  await panel.getByLabel('Reason').fill('The bangle is gold-plated');
  await panel.getByRole('button', { name: 'Reject', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, reject' }).click();
  await expect.poll(async () => [await requestStatus(req.id), await appraisalStatus(a)]).toEqual(['REJECTED', 'COMPLETED']);
  await expect(panel.getByText('Rejected', { exact: true }).first()).toBeVisible();
  await signOut(page);
  // Operations can start a new request on it (the rate is still young enough).
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/new?customer=${seed.customerId}`);
  await expect(page.locator(`a[href*="appraisal=${a}"]`).first()).toBeVisible();
  await signOut(page);
});

test('cancelled from the Approvals panel by the person who raised it: the appraisal is freed (I1)', async ({ page }) => {
  const a = await seedSecondAppraisal(seed);
  const req = await ohRaises(page, a);
  const panel = await openRequestPanel(page, req.id, req.ref);
  await panel.getByLabel('Reason').last().fill('Customer changed their mind');
  await panel.getByRole('button', { name: 'Cancel request' }).click();
  await panel.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect.poll(async () => [await requestStatus(req.id), await appraisalStatus(a)]).toEqual(['CANCELLED', 'COMPLETED']);
  await expect(panel.getByText('Cancelled', { exact: true }).first()).toBeVisible();
  await signOut(page);
});

test('the customer walks away after approval: an MD who did not raise it closes the request; the appraisal is freed (Q1)', async ({ page }) => {
  const a = await seedSecondAppraisal(seed);
  const req = await ohRaises(page, a);
  await signOut(page);
  await loginAs(page, E2E.appraiser);
  let panel = await openRequestPanel(page, req.id, req.ref);
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText(/OH approval · Waiting for/)).toBeVisible();
  await signOut(page);
  await loginAs(page, E2E.md1);
  panel = await openRequestPanel(page, req.id, req.ref);
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText(/Prepare payout · Waiting for Accounts/)).toBeVisible();
  await signOut(page);
  // The raiser can no longer cancel it (a step is approved) and is not offered "Close request" either.
  await loginAs(page, E2E.oh);
  panel = await openRequestPanel(page, req.id, req.ref);
  await expect(panel.getByRole('button', { name: 'Close request' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Cancel request' })).toHaveCount(0);
  await signOut(page);
  await loginAs(page, E2E.md1);
  panel = await openRequestPanel(page, req.id, req.ref);
  await panel.getByLabel('Reason').last().fill('Customer walked away before the payout');
  await panel.getByRole('button', { name: 'Close request' }).click();
  await panel.getByRole('button', { name: 'Yes, close it' }).click();
  await expect.poll(async () => [await requestStatus(req.id), await appraisalStatus(a)]).toEqual(['CANCELLED', 'COMPLETED']);
  await expect(panel.getByText('Customer walked away before the payout')).toBeVisible(); // the reason in the history
  await signOut(page);
});
