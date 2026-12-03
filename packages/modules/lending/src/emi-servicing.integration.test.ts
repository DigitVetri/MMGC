// H (3b integration): an EMI loan serviced through the REAL A + C paths (no stand-ins) — a late EMI paid at the
// counter (charges recognised as the difference, interest of the instalment recognised, receivables cleared), then
// foreclosure (E) → A's postPaymentInTx with `settlement` on the foreclosure quote → C's closeLoanInTx on a loan with
// NO gold lot. After each step the books balance and the loan's receivables are what the EMI dues say.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, documentJobs, documents, eq, ledgerAccounts, ledgerEntries, ledgerTransactions, loans, payments, requests, sql, type Tx } from '@mmgc/db';
import { createTestDb, insertTestEmiScheme, type TestDb } from '@mmgc/db/testing';
import { addDays, emiSchemeConfigSchema, todayIST } from '@mmgc/domain';
import { trialBalance } from '@mmgc/ledger';
import { updateSetting } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import { setupPayoutWorld, type PayoutWorld } from './test-support/payout-world';

const { bookEmiLoan, expectedSplitOf, paymentReceiptData, forecloseEmiLoan, registeredDocumentKinds, requestForeclosureQuotePdf, runDocumentJobs, loanDues, preparePayout, quoteForeclosure, quotePayment, submitEmiLoan, takePayment } = await import('./index');

const CONFIG = emiSchemeConfigSchema.parse({
  schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps: 1_200, rateBasis: 'REDUCING_PER_ANNUM', tenureMonths: { min: 3, max: 36 },
  emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' }, firstEmi: { kind: 'ONE_MONTH_AFTER' }, brokenPeriodInterest: { kind: 'NONE' },
  rounding: { mode: 'PAISA', tieBreak: 'HALF_UP', residualOn: 'LAST_INSTALMENT' },
  lateCharge: { kind: 'FIXED_PER_INSTALMENT', paise: '50000', graceDays: 0 }, bounceCharge: { kind: 'NONE' },
  foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'FIXED', paise: '100000' }, interest: 'TO_NEXT_EMI_DATE' },
  allocationOrder: ['FEES', 'INTEREST', 'PRINCIPAL'], minAmountPaise: null, maxAmountPaise: null,
});

let t: TestDb;
let w: PayoutWorld;
let loanId = '';

/** The loan's net (DR − CR) on each of its subledger account kinds. */
async function loanNet(id: string): Promise<Record<string, bigint>> {
  const rows = await t.db.select({
    kind: ledgerAccounts.kind,
    net: sql<string>`sum(CASE WHEN ${ledgerEntries.side} = 'DR' THEN ${ledgerEntries.amountPaise} ELSE -${ledgerEntries.amountPaise} END)`,
  }).from(ledgerEntries).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .where(eq(ledgerEntries.loanId, id)).groupBy(ledgerAccounts.kind);
  return Object.fromEntries(rows.map((r) => [r.kind, BigInt(r.net)]));
}
async function assertBalanced() {
  const tb = await trialBalance(t.db, w.md.actor);
  expect(tb.debitPaise).toBe(tb.creditPaise);
}

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPayoutWorld(t.db);
  await updateSetting(t.db, w.md.actor, 'loan.series', [{ concernCode: 'GRC', loanType: 'UNSECURED', prefix: 'PL-', nextNumber: 1, padding: 3 }]);
  await updateSetting(t.db, w.md.actor, 'approval.limits', { ohMaxPaise: '20000000' });
  await updateSetting(t.db, w.md.actor, 'closing.roundingTolerancePaise', '0'); // TEST value (H: required MD setting)
  const s = await insertTestEmiScheme(t.db, w.concernId, 'UNSECURED', CONFIG);
  const r = await submitEmiLoan(t.db, w.ops.actor, {
    customerId: w.customerId, loanType: 'UNSECURED', schemeId: s.schemeId, schemeVersion: 1, amountPaise: '10000000', tenureMonths: 12, vehicle: null, checklist: [],
  });
  const v = async () => (await t.db.select({ v: requests.version }).from(requests).where(eq(requests.id, r.requestId)))[0]!.v;
  await decideStep(t.db, w.oh.actor, { requestId: r.requestId, expectedVersion: await v(), decision: 'APPROVE' });
  const [proof] = await t.db.insert(documents).values({
    customerId: w.customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${w.customerId}/payout-proofs/${r.requestId}/${randomUUID()}.png`,
    sha256: 'b'.repeat(64), mime: 'image/png', sizeBytes: 10, uploadedBy: w.acc1.id,
  }).returning();
  const { payoutId } = await preparePayout(t.db, w.acc1.actor, {
    requestId: r.requestId, expectedVersion: await v(), purpose: 'LOAN_DISBURSAL', mode: 'BANK', sourceAccountId: w.bankAccountId,
    beneficiaryKycSecretId: w.bankSecretId, reference: 'UTR55554444', proofDocumentId: proof!.id,
  });
  // Booked 40 days ago: EMI 1 fell due about 10 days ago and is late (no grace) — a ₹500 late charge.
  const done = await t.db.transaction(async (tx) => {
    const [req] = await tx.select().from(requests).where(eq(requests.id, r.requestId));
    const { payouts } = await import('@mmgc/db');
    const [p] = await tx.select().from(payouts).where(eq(payouts.id, payoutId));
    return bookEmiLoan(tx as Tx, w.acc2.actor, { payout: p!, request: req!, businessDate: addDays(todayIST(), -40), referencePhotoKeys: [] });
  });
  loanId = done.loanId!;
});
afterAll(async () => { await t?.drop(); });

describe('EMI loan through the real payment and closing paths', () => {
  it('a late EMI paid at the counter: charges, interest and principal of EMI 1; charge and interest recognised; receivables cleared', async () => {
    const d = await loanDues(t.db, loanId, todayIST());
    const due = (b: string) => d.due.find((x) => x.bucket === b)!.paise;
    expect(due('FEES')).toBe(50_000n);
    expect(due('INTEREST')).toBe(100_000n); // ₹1,00,000 × 12 % ÷ 12
    const amount = d.totalDuePaise;
    const q = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: amount.toString() });
    expect(q.plan.lines.map((l) => [l.bucket, l.paise])).toEqual([['FEES', 50_000n], ['INTEREST', 100_000n], ['PRINCIPAL', due('PRINCIPAL')]]);
    const paid = await takePayment(t.db, w.ops.actor, {
      loanId, amountPaise: amount.toString(), mode: 'UPI', reference: 'UTR90000001', proofDocumentId: null, excessChoice: null, expectedSplit: expectedSplitOf(q),
    });
    expect(paid.recognitionTransactionIds).toHaveLength(2); // interest + the late charge
    const kinds = await t.db.select({ kind: ledgerTransactions.kind }).from(ledgerTransactions)
      .where(and(eq(ledgerTransactions.sourceType, 'payment'), eq(ledgerTransactions.sourceId, paid.paymentId)));
    expect(kinds.map((k) => k.kind).sort()).toEqual(['FEE_CHARGE', 'INTEREST_CHARGE', 'PAYMENT']);
    const net = await loanNet(loanId);
    expect(net.INTEREST_RECEIVABLE ?? 0n).toBe(0n);
    expect(net.FEE_RECEIVABLE ?? 0n).toBe(0n);
    expect(net.FEE_INCOME).toBe(-50_000n);
    expect(net.LOAN_PRINCIPAL).toBe(10_000_000n - due('PRINCIPAL'));
    const after = await loanDues(t.db, loanId, todayIST());
    expect(after.totalDuePaise).toBe(0n);
    // The receipt's "balance after" is E's dues as of that payment (one derivation), not ₹0.
    const { data } = await paymentReceiptData(t.db, paid.paymentId);
    expect(data.balanceAfter.principalPaise).toBe(10_000_000n - due('PRINCIPAL'));
    expect(data.split.feesPaise).toBe(50_000n);
    expect(data.nextDue?.amountPaise).toBeGreaterThan(0n);
    await assertBalanced();
  });

  it('foreclosure: charge + quote paid as a settlement + closed with no gold lot; every receivable and the principal at zero', async () => {
    const q = await quoteForeclosure(t.db, w.ops.actor, { loanId });
    expect(q.chargePaise).toBe(100_000n);
    const r = await forecloseEmiLoan(t.db, w.ops.actor, { loanId, expectedTotalPaise: q.totalPaise.toString(), mode: 'BANK', reference: 'UTR90000002', proofDocumentId: null });
    expect(r.closureEventId).toBeTruthy();
    const [l] = await t.db.select({ status: loans.status }).from(loans).where(eq(loans.id, loanId));
    expect(l!.status).toBe('CLOSED');
    const net = await loanNet(loanId);
    for (const k of ['LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'FEE_RECEIVABLE', 'PENAL_RECEIVABLE']) expect(net[k] ?? 0n, k).toBe(0n);
    const [p] = await t.db.select().from(payments).where(eq(payments.id, r.payment.paymentId));
    expect(p).toMatchObject({ principalPaise: q.principalPaise, interestPaise: q.interestPaise, feesPaise: q.feesPaise + q.chargePaise, excessPaise: 0n });
    await assertBalanced();
  });

  it('every document the journey queued (receipts, the foreclosure quote, the closure slip) is generated by the outbox runner', async () => {
    await requestForeclosureQuotePdf(t.db, w.ops.actor, { loanId }).catch(() => null); // the loan is closed: no new quote
    const run = await runDocumentJobs(t.db, new Date(Date.now() + 60_000));
    expect(run.failed).toBe(0);
    const jobs = await t.db.select().from(documentJobs).where(eq(documentJobs.loanId, loanId));
    // P-M25: exactly the receipts of the two payments and one closure slip (plus the quote when one was queued).
    expect(jobs.filter((j) => j.kind === 'PAYMENT_RECEIPT')).toHaveLength(2);
    expect(jobs.filter((j) => j.kind === 'CLOSURE_SLIP')).toHaveLength(1);
    for (const j of jobs) expect(j.doneAt, j.kind).not.toBeNull();
  });
});

describe('document outbox registry (H)', () => {
  it('every kind a 3b service writes to document_jobs has a generator', () => {
    expect(registeredDocumentKinds()).toEqual([
      'CLOSURE_SLIP', 'FORECLOSURE_QUOTE', 'LOAN_AGREEMENT', 'PART_RELEASE_SLIP', 'PAYMENT_RECEIPT', 'PURCHASE_CONSENT', 'PURCHASE_SLIP', 'TOPUP_ADDENDUM',
    ]);
  });
});
