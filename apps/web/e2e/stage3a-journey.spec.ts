// Stage 3a integration (G): the gold loan end to end, through every track's screens — a Stage 2 customer, Operations'
// journey (B's appraisal request), the appraiser's workbench, the approval chain (C), the two-person payout with a bank
// proof (D), the booked loan with its PDFs (E) and balance (A) on the loan page (F), the balanced ledger and the
// Customer 360. Then the two-person refusals, the cash block, and a request sent back and sent again on ANOTHER
// appraisal (decision 30 Nov).
import { expect, test } from '@playwright/test';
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
