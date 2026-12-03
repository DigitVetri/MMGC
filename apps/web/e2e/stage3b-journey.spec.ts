// H (3b integration): the Stage 3b journey across tracks, on the real services (no stubs) — the steps each track's own
// E2E had to stop short of:
//  1. closing to the day (C) → A's payment as a settlement → CLOSED → receipt + closure slip queued → the hand-back can
//     start (C's gate registered as Stage 4's release gate);
//  2. part release (C) → OH approves → payment at the counter (A) with new photos of the jewels kept → the chain released;
//  3. renewal (B) → OH approves → payment of the interest first (A) → old loan CLOSED (C) → new loan on the same gold.
// After each step the whole ledger balances and the loan's books agree with its figures. TEST figures and settings only.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { and, desc, documentJobs, eq, goldLots, jewels, loans, payments, requests } from '@mmgc/db';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { e2eDb } from './payouts-seed';
import { openRequestPanel } from './stage3a-journey-flow';
import { ledgerBalanced, loanBooksNet, seedJourneyLoan, type JourneyLoan } from './stage3b-journey-seed';

test.describe.configure({ mode: 'serial' });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const utr = () => `UTR${Date.now()}${Math.floor(Math.random() * 1e4)}`;
const { db, pool } = e2eDb();
test.afterAll(async () => { await pool.end(); });

/** With more than one MMGC bank account the counter forms ask which one the money came into (the journey's own account). */
async function chooseBank(scope: Page | Locator) {
  const bank = scope.getByLabel('MMGC bank account the money came into');
  if (await bank.count()) await bank.selectOption({ label: 'Current account · IOB ·· 9876' });
}

const latestRequest = async (loanId: string, type: string) =>
  (await db.select().from(requests).where(and(eq(requests.loanId, loanId), eq(requests.type, type))).orderBy(desc(requests.raisedAt)).limit(1))[0]!;

test('1. close to the day: settlement payment (UPI) → CLOSED → receipt and slip queued → the hand-back can start; books balance', async ({ page }) => {
  const s: JourneyLoan = await seedJourneyLoan(db);
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${s.loanId}/close`);
  await expect(page.getByTestId('closing-quote')).toContainText('₹91,350.00');
  await page.getByLabel('How the customer pays').selectOption('UPI');
  await page.getByLabel('UTR / bank reference').fill(utr());
  await chooseBank(page);
  await page.getByRole('button', { name: 'Take ₹91,350.00 and close' }).click();
  await page.getByRole('button', { name: 'Yes, close the loan' }).click();
  // The form's confirmation, or — once the action refreshes the page — the page's own (with the hand-back link).
  await expect(page.getByText(`Loan ${s.subHead} is closed.`).first()).toBeVisible();

  const [l] = await db.select({ status: loans.status }).from(loans).where(eq(loans.id, s.loanId));
  expect(l!.status).toBe('CLOSED');
  const [p] = await db.select().from(payments).where(eq(payments.loanId, s.loanId));
  expect(p).toMatchObject({ amountPaise: 9_135_000n, interestPaise: 135_000n, principalPaise: 9_000_000n, mode: 'UPI' });
  const jobs = await db.select({ kind: documentJobs.kind }).from(documentJobs).where(eq(documentJobs.loanId, s.loanId));
  expect(jobs.map((j) => j.kind).sort()).toEqual(['CLOSURE_SLIP', 'PAYMENT_RECEIPT']);
  expect(await loanBooksNet(db, s.loanId)).toBe(0n);
  expect(await ledgerBalanced(db)).toBe(true);
  await logout(page);

  // The gold may now go back to the customer (Stage 4's gate asks 3b).
  await loginAs(page, E2E.locker1);
  await page.goto(`/loans/${s.loanId}/hand-back`);
  await expect(page.getByRole('heading', { level: 1, name: 'Hand back gold' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start the hand-back' })).toBeVisible();
  await logout(page);
});

test('2. part release: OH approves → payment at the counter with new photos → the chain is released; books balance', async ({ page }) => {
  const s = await seedJourneyLoan(db);
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${s.loanId}/part-release`);
  await page.getByLabel(/1\. Chain/).check();
  await expect(page.getByTestId('part-release-quote')).toContainText('₹50,450.00');
  await page.getByRole('button', { name: 'Ask for approval' }).click();
  await page.getByRole('button', { name: /Ask for approval — ₹50,450.00/ }).click();
  await expect(page.getByText(/Part release \S+ (sent for approval|is waiting for approval)/).first()).toBeVisible();
  const req = await latestRequest(s.loanId, 'LOAN_PART_RELEASE');
  await logout(page);

  await loginAs(page, E2E.oh);
  const panel = await openRequestPanel(page, req.id, req.ref);
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText(/Approved|Completed/).first()).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${s.loanId}/part-release`);
  await expect(page.getByRole('heading', { name: 'Approved: take the payment and release' })).toBeVisible();
  await page.getByLabel('New photos of the jewels kept').setInputFiles({ name: 'kept.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('1 photo taken')).toBeVisible();
  await page.getByLabel('How the customer pays').selectOption('UPI');
  await page.getByLabel('UTR / bank reference').fill(utr());
  await chooseBank(page);
  await page.getByRole('button', { name: 'Take ₹50,450.00 and release' }).click();
  await page.getByRole('button', { name: 'Yes, release them' }).click();
  await expect(page.getByText('The jewels are released from the loan.').first()).toBeVisible();

  const [chain] = await db.select({ releasedAt: jewels.releasedAt }).from(jewels).where(eq(jewels.id, s.chainId));
  expect(chain!.releasedAt).not.toBeNull();
  const [lot] = await db.select({ net: goldLots.referenceNetMg }).from(goldLots).where(eq(goldLots.id, s.lotId));
  expect(lot!.net).toBe(8_000); // the ring stays
  // ₹90,000 − ₹50,000 principal repaid = ₹40,000 left on the books; interest settled.
  expect(await loanBooksNet(db, s.loanId)).toBe(4_000_000n);
  expect(await ledgerBalanced(db)).toBe(true);
  await logout(page);
});

test('3. renewal: OH approves → the interest is paid first → old loan CLOSED → a new loan on the same gold; books balance', async ({ page }) => {
  const s = await seedJourneyLoan(db);
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${s.loanId}/renew`);
  await expect(page.getByRole('heading', { level: 1, name: 'Renew a loan' })).toBeVisible();
  const quote = page.getByTestId('renewal-quote');
  await quote.getByRole('radio', { name: new RegExp(s.schemeCode) }).check();
  await quote.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText(/Renewal REQ\S+ sent for approval\./)).toBeVisible();
  const req = await latestRequest(s.loanId, 'LOAN_RENEWAL');
  await logout(page);

  await loginAs(page, E2E.oh);
  const panel = await openRequestPanel(page, req.id, req.ref);
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText(/Completed/i).first()).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${s.loanId}/renew`);
  const counter = page.getByTestId('renewal-counter');
  await expect(counter.getByRole('heading', { name: `Renewal ${req.ref} is approved` })).toBeVisible();
  // 5 days × ₹90 (₹90,000 at 3 % a month ÷ 30) = ₹450 interest first (TEST setting: old loan's closing rules NOT applied).
  await expect(counter.getByText('₹450.00').first()).toBeVisible();
  await counter.getByRole('radio', { name: 'UPI' }).check();
  await counter.getByLabel('UTR / reference').fill(utr());
  await chooseBank(counter);
  await counter.getByRole('button', { name: 'Take the payment and renew' }).click();
  await page.getByRole('button', { name: 'Yes, renew now' }).click();
  await expect(page.getByText(/Renewed: the new loan is \S+/).first()).toBeVisible();

  const [old] = await db.select({ status: loans.status }).from(loans).where(eq(loans.id, s.loanId));
  expect(old!.status).toBe('CLOSED');
  const [fresh] = await db.select().from(loans).where(eq(loans.renewedFromLoanId, s.loanId));
  expect(fresh).toMatchObject({ status: 'OPEN', goldLotId: s.lotId, principalPaise: 9_000_000n });
  expect(await loanBooksNet(db, s.loanId)).toBe(0n);
  expect(await loanBooksNet(db, fresh!.id)).toBe(9_000_000n);
  expect(await db.select().from(documentJobs).where(and(eq(documentJobs.loanId, fresh!.id), eq(documentJobs.kind, 'LOAN_AGREEMENT')))).toHaveLength(1);
  expect(await ledgerBalanced(db)).toBe(true);
  await logout(page);
});
