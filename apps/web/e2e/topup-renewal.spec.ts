// Stage 3b track B (plan §3 B): the gold allows more → the loan is in the top-up eligible list → Operations tops it up
// (figures from the server: the engine's topUpEligibility) → the OH approves on the one-screen summary → Accounts 1
// prepares the payout, Accounts 2 checks it → the TOP_UP is booked (principal grows; the addendum waits in the outbox).
// Renewal: a loan near maturity is in Renewals due; Operations renews a loan (scheme choice, nothing to pay first) → the
// OH approves → the counter step shows the approved figures. Completing a renewal at the counter (payment, old loan
// closed, new loan) is covered by renewal.test.ts. Scheme figures and settings are TEST values, not MMGC's rules.
import { expect, test } from '@playwright/test';
import { and, desc, documentJobs, eq, loanEvents, loans, payouts, requests } from '@mmgc/db';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { openRequestPanel } from './stage3a-journey-flow';
import { seedTopUpRenewal, topUpDb, type TopUpSeed } from './topup-renewal-seed';

test.describe.configure({ mode: 'serial' });

const { db, pool } = topUpDb();
let seed: TopUpSeed;
test.beforeAll(async () => { seed = await seedTopUpRenewal(db); });
test.afterAll(async () => { await pool.end(); });

test('top-up: eligible list → figures → approval summary → two-person payout → TOP_UP booked', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto('/loans/top-up-eligible');
  await expect(page.getByRole('heading', { level: 1, name: 'Top-up eligible' })).toBeVisible();
  // 14 g × ₹7,500 × 75 % = ₹78,750 eligible − ₹60,000 lent = ₹18,750.
  await expect(page.getByRole('row', { name: new RegExp(seed.topUpSubHead) }).getByText('₹18,750')).toBeVisible();

  await page.goto(`/loans/${seed.topUpLoanId}/top-up`);
  await expect(page.getByRole('heading', { level: 1, name: `Top up loan ${seed.topUpSubHead}` })).toBeVisible();
  await expect(page.getByTestId('topup-figures').getByText('₹18,750.00')).toBeVisible();
  await page.getByLabel('Top-up amount (₹)').fill('20,000');
  await page.getByRole('button', { name: 'Check the figures' }).click();
  await expect(page.getByText('The amount is more than this loan can be topped up by today.')).toBeVisible();
  await page.getByLabel('Top-up amount (₹)').fill('10,000');
  await page.getByRole('button', { name: 'Check the figures' }).click();
  const check = page.getByTestId('topup-check');
  await expect(check.getByText('₹70,000.00')).toBeVisible(); // new principal
  await expect(check.getByText('66.67%')).toBeVisible(); // ₹70,000 ÷ ₹1,05,000
  await check.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText(/Top-up REQ\S+ sent for approval\./)).toBeVisible();
  const [req] = await db.select().from(requests).where(and(eq(requests.loanId, seed.topUpLoanId), eq(requests.type, 'LOAN_TOPUP'))).orderBy(desc(requests.raisedAt)).limit(1);
  await logout(page);

  await loginAs(page, E2E.oh);
  const panel = await openRequestPanel(page, req!.id, req!.ref);
  const summary = panel.getByTestId('topup-summary');
  await expect(summary.getByText(seed.topUpSubHead)).toBeVisible();
  await expect(summary.getByText('14.000 g')).toBeVisible();
  await expect(summary.getByText('₹1,05,000')).toBeVisible();
  await expect(summary.getByText('66.67%')).toBeVisible();
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText(/Prepare payout · Waiting for Accounts/)).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.accounts1);
  await page.goto(`/accounts/payouts?open=${req!.id}`);
  const prep = page.getByRole('dialog');
  await expect(prep.getByRole('heading', { name: 'Prepare the payout' })).toBeVisible();
  await prep.getByLabel('Cash', { exact: true }).check();
  await prep.getByRole('button', { name: 'Prepare payout' }).click();
  await expect(page.getByText(`Payout for ${req!.ref} prepared.`, { exact: false })).toBeVisible();
  const [prepared] = await db.select().from(payouts).where(and(eq(payouts.requestId, req!.id), eq(payouts.status, 'PREPARED')));
  expect(prepared).toMatchObject({ purpose: 'TOPUP', amountPaise: 1_000_000n, loanId: seed.topUpLoanId });
  await logout(page);

  await loginAs(page, E2E.accounts2);
  await page.goto(`/accounts/payouts?open=${prepared!.id}`);
  await page.getByRole('dialog').getByRole('button', { name: 'Check and pay' }).click();
  await page.getByRole('button', { name: /^Yes — pay ₹10,000/ }).click();
  await expect.poll(async () => (await db.select().from(loanEvents).where(and(eq(loanEvents.loanId, seed.topUpLoanId), eq(loanEvents.kind, 'TOP_UP')))).length).toBe(1);
  expect(await db.select().from(documentJobs).where(and(eq(documentJobs.loanId, seed.topUpLoanId), eq(documentJobs.kind, 'TOPUP_ADDENDUM')))).toHaveLength(1);
  await logout(page);
});

test('renewal: renewals due → scheme choice → approval summary → the approved renewal waits at the counter', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto('/loans/renewals-due');
  await expect(page.getByRole('heading', { level: 1, name: 'Renewals due' })).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(seed.dueSubHead) })).toBeVisible();

  await page.goto(`/loans/${seed.renewLoanId}`);
  await page.getByTestId('topup-renew-actions').getByRole('link', { name: 'Renew' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Renew a loan' })).toBeVisible();
  const quote = page.getByTestId('renewal-quote');
  await quote.getByRole('radio', { name: /E2ETOPUP/ }).check();
  await quote.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText(/Renewal REQ\S+ sent for approval\./)).toBeVisible();
  const [req] = await db.select().from(requests).where(and(eq(requests.loanId, seed.renewLoanId), eq(requests.type, 'LOAN_RENEWAL'))).orderBy(desc(requests.raisedAt)).limit(1);
  await logout(page);

  await loginAs(page, E2E.oh);
  const panel = await openRequestPanel(page, req!.id, req!.ref);
  const summary = panel.getByTestId('renewal-summary');
  await expect(summary.getByText(/E2ETOPUP/)).toBeVisible();
  await expect(summary.getByText('₹50,000')).toBeVisible(); // the new loan's principal: nothing capitalised
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText(/Completed/i).first()).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${seed.renewLoanId}/renew`);
  const counter = page.getByTestId('renewal-counter');
  await expect(counter.getByRole('heading', { name: `Renewal ${req!.ref} is approved` })).toBeVisible();
  await expect(counter.getByText('Nothing to pay: the renewal can be done now.')).toBeVisible();
  // Final review P-I14: carried out at the counter — old loan CLOSED, the new loan OPEN on the same gold, linked.
  // re-check after M1/M2 merge: money fixers change the renewal completion (I-14, I-15, I-18, m-B3).
  await counter.getByRole('button', { name: 'Renew now' }).click();
  await counter.getByRole('button', { name: 'Yes, renew now' }).click();
  await expect(page.getByText(/Renewed: the new loan is \S+/)).toBeVisible();
  const [old] = await db.select({ status: loans.status }).from(loans).where(eq(loans.id, seed.renewLoanId));
  expect(old!.status).toBe('CLOSED');
  const [fresh] = await db.select().from(loans).where(eq(loans.renewedFromLoanId, seed.renewLoanId));
  expect(fresh).toMatchObject({ status: 'OPEN', goldLotId: expect.any(String) });
  const kinds = (await db.select({ kind: loanEvents.kind }).from(loanEvents).where(eq(loanEvents.loanId, seed.renewLoanId))).map((e) => e.kind);
  expect(kinds).toContain('RENEWAL');
  await logout(page);
});
