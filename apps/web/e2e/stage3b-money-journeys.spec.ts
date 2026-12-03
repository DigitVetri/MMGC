// Final review P-I14: journeys through the money step, with database checks — a UPI payment with its proof attached, an
// EMI paid at the counter and then closed early, a gold purchase cancelled (its appraisal freed). The figures are the
// seeds' TEST values, not MMGC's rules.
import { expect, test, type Page } from '@playwright/test';
import { and, appraisals, desc, documents, eq, goldPurchases, loanEvents, loans, payments, requests } from '@mmgc/db';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { emiDb, seedEmi, type EmiSeed } from './emi-seed';
import { retirePayments, seedPayments, type PaymentsSeed } from './payments-seed';
import { actorOf, purchaseDb, seedAppraisal, seedPurchaseWorld, seedSeller } from './purchase-seed';
import { PNG, openRequestPanel } from './stage3a-journey-flow';

const { db, pool } = emiDb();
test.afterAll(async () => { await pool.end(); });

/** Chooses MMGC's receiving bank account when the form asks (it asks only when there is more than one). */
async function chooseBankIfAsked(scope: ReturnType<Page['getByRole']>) {
  const bank = scope.getByLabel(/bank account the money came into/);
  if (await bank.count()) {
    const value = await bank.locator('option').nth(1).getAttribute('value');
    await bank.selectOption(value!);
  }
}

test.describe('UPI payment with its proof', () => {
  let seed: PaymentsSeed;
  test.beforeAll(async () => {
    seed = await seedPayments();
    // MMGC's bank account (UPI money lands there) — the same TEST account the 3b journey seeds.
    const { ensureAccount } = await import('@mmgc/ledger');
    await ensureAccount(db, { code: 'BANK:E2EMAIN', name: 'Current account', type: 'ASSET', kind: 'BANK', bankName: 'IOB', bankAccountLast4: '9876' });
  });
  test.afterAll(async () => { await retirePayments(seed); });

  test('the proof is uploaded, attached to the payment, filed on the loan; split and reference stored', async ({ page }) => {
    await loginAs(page, E2E.operations);
    await page.goto(`/loans/${seed.loanId}`);
    const panel = page.getByRole('region', { name: 'Take a payment' });
    await panel.locator('#pay-amount').fill('300');
    await panel.getByRole('button', { name: 'Show the split' }).click();
    await panel.getByRole('radio', { name: 'UPI' }).check();
    const utr = `UTR${Date.now().toString().slice(-9)}`;
    await panel.locator('#pay-reference').fill(utr);
    await panel.locator('#pay-proof').setInputFiles({ name: 'upi.png', mimeType: 'image/png', buffer: PNG });
    await expect(panel.getByText('Proof attached.')).toBeVisible();
    await chooseBankIfAsked(panel);
    await panel.getByRole('button', { name: 'Confirm and record the payment' }).click();
    await expect(panel.getByText(/Payment recorded\. Receipt EPAY-R\d+\./)).toBeVisible();
    await expect.poll(async () => (await db.select().from(payments).where(eq(payments.reference, utr))).length).toBe(1);
    const [p] = await db.select().from(payments).where(eq(payments.reference, utr));
    expect(p).toMatchObject({ mode: 'UPI', amountPaise: 30_000n, loanId: seed.loanId });
    expect(p!.interestPaise + p!.penalPaise + p!.principalPaise + p!.feesPaise + p!.excessPaise).toBe(30_000n);
    expect(p!.proofDocumentId).not.toBeNull();
    const [doc] = await db.select().from(documents).where(eq(documents.id, p!.proofDocumentId!));
    expect(doc).toMatchObject({ type: 'PAYMENT_PROOF', loanId: seed.loanId });
    await logout(page);
  });
});

test.describe('EMI at the counter', () => {
  // re-check after M1/M2 merge: money fixers change the EMI payment, late charge and foreclosure (C-5, I-9, I-10).
  let seed: EmiSeed;
  test.beforeAll(async () => { seed = await seedEmi(db); });

  test('an overdue EMI is paid at the counter (charges first), then the loan is closed early; the database follows', async ({ page }) => {
    await loginAs(page, E2E.operations);
    await page.goto(`/loans/${seed.pastLoanId}`);
    const panel = page.getByRole('region', { name: 'Take a payment' });
    await panel.locator('#pay-amount').fill('500');
    await panel.getByRole('button', { name: 'Show the split' }).click();
    await panel.getByRole('button', { name: 'Confirm and record the payment' }).click();
    await expect(panel.getByText(/Payment recorded\. Receipt \S+\./)).toBeVisible();
    const [paid] = await db.select().from(payments).where(eq(payments.loanId, seed.pastLoanId)).orderBy(desc(payments.createdAt)).limit(1);
    expect(paid).toMatchObject({ amountPaise: 50_000n, mode: 'CASH' });
    expect(paid!.feesPaise + paid!.interestPaise + paid!.principalPaise + paid!.penalPaise + paid!.excessPaise).toBe(50_000n);

    await page.reload();
    const fc = page.getByTestId('emi-foreclosure');
    const form = fc.getByRole('form', { name: 'Take the payment and close the loan' });
    await form.getByLabel('How the customer pays').selectOption('BANK');
    await form.getByLabel('UTR / bank reference').fill(`FC${Date.now().toString().slice(-10)}`);
    await chooseBankIfAsked(form);
    await form.getByRole('button', { name: /^Take .* and close the loan$/ }).click();
    await form.getByRole('button', { name: 'Yes, close the loan' }).click();
    // The page re-renders as a closed loan: read the database.
    await expect.poll(async () => (await db.select({ status: loans.status }).from(loans).where(eq(loans.id, seed.pastLoanId)))[0]!.status).toBe('CLOSED');
    await logout(page);
  });
});

test.describe('gold purchase cancelled', () => {
  // re-check after M1/M2 merge: m-D4 changes closing / rejecting a purchase request (this cancels a draft).
  test('Operations cancels a started purchase with a reason: CANCELLED, the appraisal is free again', async ({ page }) => {
    const pdb = purchaseDb();
    let purchaseId = '';
    let appraisalId = '';
    try {
      const w = await seedPurchaseWorld(pdb.db);
      const seller = await seedSeller(pdb.db, w);
      appraisalId = await seedAppraisal(pdb.db, w, seller.customerId);
      const lending = await import('@mmgc/lending');
      ({ purchaseId } = await lending.startPurchase(pdb.db, await actorOf(pdb.db, E2E.operations) as never, { source: 'FRESH_APPRAISAL', customerId: seller.customerId, appraisalId }));
    } finally {
      await pdb.pool.end();
    }
    await loginAs(page, E2E.operations);
    await page.goto(`/purchases/${purchaseId}`);
    await page.getByLabel('Why is it cancelled?').fill('Customer changed their mind');
    await page.getByRole('button', { name: 'Cancel purchase' }).click();
    await page.getByRole('button', { name: 'Yes, cancel' }).click();
    await expect.poll(async () => (await db.select({ status: goldPurchases.status }).from(goldPurchases).where(eq(goldPurchases.id, purchaseId)))[0]!.status)
      .toBe('CANCELLED');
    const [a] = await db.select({ status: appraisals.status }).from(appraisals).where(and(eq(appraisals.id, appraisalId)));
    expect(a!.status).toBe('COMPLETED');
    await logout(page);
  });
});

test.describe('opening-balance correction of an imported loan', () => {
  // re-check after M1/M2 merge: money fixers touch imported loans and opening balances (C-8, m-G2).
  let seed: PaymentsSeed;
  test.beforeAll(async () => {
    seed = await seedPayments();
    const lending = await import('@mmgc/lending');
    const { postLoanOpeningBalance } = await import('@mmgc/ledger');
    await lending.assignImportedScheme(db, await actorOf(db, E2E.md1) as never, {
      loanId: seed.importedLoanId, schemeId: seed.schemeId, schemeVersion: 1, openingAnchor: 'AS_OF_DATE', reason: 'Matches the sheet',
    });
    await postLoanOpeningBalance(db, null, seed.importedLoanId);
  });
  test.afterAll(async () => { await retirePayments(seed); });

  test('Accounts asks, an MD approves, Accounts applies it: one correction event on the loan', async ({ page }) => {
    await loginAs(page, E2E.accounts1);
    await page.goto(`/loans/${seed.importedLoanId}`);
    const panel = page.getByRole('region', { name: 'Take a payment' });
    await panel.getByText('Correct the opening balance from Excel').click();
    await panel.getByLabel('The opening balance was too low: increase it').check();
    await panel.getByLabel('Principal difference (₹)').fill('100');
    await panel.getByLabel('What was wrong, and where the right figure comes from').fill('Sheet typo; the ledger card shows the right figure');
    await panel.getByRole('button', { name: 'Ask for approval' }).click();
    await expect(panel.getByText(/Correction request \S+ sent for approval\./)).toBeVisible();
    const [r] = await db.select().from(requests).where(and(eq(requests.loanId, seed.importedLoanId), eq(requests.type, 'OPENING_CORRECTION'))).orderBy(desc(requests.raisedAt)).limit(1);
    await logout(page);

    await loginAs(page, E2E.md1);
    const approvals = await openRequestPanel(page, r!.id, r!.ref);
    await approvals.getByRole('button', { name: 'Approve', exact: true }).click();
    await approvals.getByRole('button', { name: 'Yes, approve' }).click();
    await expect(approvals.getByText('Completed', { exact: true }).first()).toBeVisible();
    await logout(page);

    await loginAs(page, E2E.accounts1);
    await page.goto(`/loans/${seed.importedLoanId}`);
    const p2 = page.getByRole('region', { name: 'Take a payment' });
    await p2.getByText('Correct the opening balance from Excel').click();
    await p2.getByRole('button', { name: 'Apply the correction' }).click();
    await p2.getByRole('button', { name: 'Yes, apply it' }).click();
    await expect.poll(async () => (await db.select({ payload: loanEvents.payload }).from(loanEvents).where(eq(loanEvents.loanId, seed.importedLoanId)))
      .filter((e) => (e.payload as { requestId?: string }).requestId === r!.id).length).toBe(1);
    await logout(page);
  });
});
