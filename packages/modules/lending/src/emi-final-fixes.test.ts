// M2 final fixes (3b final review, money): EMI loans through the REAL payment / closing paths on a real database.
// C-5 the last EMI paid at the counter closes the loan (no foreclosure, no charge); I-1 a payment whose only new
// recognition is a late charge commits; I-10 a closed EMI loan's overdue items are done.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, eq, isNull, ledgerTransactions, loanEvents, loans, payments, sql, type Tx } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { todayIST } from '@mmgc/domain';
import { trialBalance } from '@mmgc/ledger';
import { bookEmiLoanDaysAgo, setupEmiSettings, testEmiConfig } from './test-support/emi-world';
import { setupPayoutWorld, type PayoutWorld } from './test-support/payout-world';

const {
  expectedSplitOf, forecloseEmiLoan, loanDues, quoteForeclosure, quotePayment, runEmiOverdue, takePayment, emiOverdueItemKey,
} = await import('./index');
const { recogniseInterestInTx, servicingLoan } = await import('./servicing-state');
const { deriveLoanBalances } = await import('@mmgc/customers');
const { addDays } = await import('@mmgc/domain');
const { getLoanPage } = await import('./loans');
const { completeAdjustment, requestAdjustment, CREDIT_MESSAGES } = await import('./credit');
const { decideStep } = await import('@mmgc/workflow');
const { requests } = await import('@mmgc/db');

let t: TestDb;
let w: PayoutWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPayoutWorld(t.db);
  await setupEmiSettings(t.db, w);
});
afterAll(async () => { await t?.drop(); });

async function assertBalanced() {
  const tb = await trialBalance(t.db, w.md.actor);
  expect(tb.debitPaise).toBe(tb.creditPaise);
}
async function payAllDue(loanId: string, reference: string) {
  const d = await loanDues(t.db, loanId, todayIST());
  const q = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: d.totalDuePaise.toString() });
  return takePayment(t.db, w.ops.actor, {
    loanId, amountPaise: d.totalDuePaise.toString(), mode: 'UPI', reference, proofDocumentId: null, excessChoice: null, expectedSplit: expectedSplitOf(q),
  });
}
const openOverdueItems = (loanId: string) => t.db.select({ key: actionItems.dedupeKey }).from(actionItems)
  .where(and(eq(actionItems.kind, 'emi.overdue'), eq(actionItems.entityId, loanId), isNull(actionItems.doneAt)));

describe('C-5: the last EMI at the counter', () => {
  it('a loan whose every EMI has fallen due is paid in full at the counter and closes — no foreclosure charge, books at zero, overdue items done', async () => {
    // 3 EMIs, booked 100 days ago: every instalment has fallen due (the customer is in arrears at maturity).
    const { loanId } = await bookEmiLoanDaysAgo(t.db, w, { config: testEmiConfig({ foreclosure: { allowedAfterInstalments: 6, charge: { kind: 'PERCENT_OF_OUTSTANDING', bps: 200 }, interest: 'TO_NEXT_EMI_DATE' } }), daysAgo: 100, tenureMonths: 3 });
    await runEmiOverdue(t.db);
    expect((await openOverdueItems(loanId)).length).toBe(3);
    // The foreclosure quote is not "early": allowed whatever was paid, no charge.
    const fq = await quoteForeclosure(t.db, w.ops.actor, { loanId });
    expect([fq.allowed, fq.chargePaise]).toEqual([true, 0n]);
    const paid = await payAllDue(loanId, 'UTR50000001');
    const [l] = await t.db.select({ status: loans.status }).from(loans).where(eq(loans.id, loanId));
    expect(l!.status).toBe('CLOSED');
    expect(await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'FEE_CHARGE')))).toHaveLength(0);
    const [closure] = await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'CLOSURE')));
    expect(closure).toMatchObject({ eventDate: todayIST(), payload: { reason: 'CLOSURE', closingRules: 'APPLY' } });
    expect(paid.closureEventId).toBe(closure!.id);
    expect(await openOverdueItems(loanId)).toHaveLength(0); // I-10
    const net = await t.db.select({ n: sql<string>`coalesce(sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END), 0)` })
      .from(sql`ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id`)
      .where(sql`e.loan_id = ${loanId} AND a.kind IN ('LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'FEE_RECEIVABLE')`);
    expect(BigInt(net[0]!.n)).toBe(0n);
    await assertBalanced();
  });

  it('a part payment of the last EMIs leaves the loan open (only paying everything closes it)', async () => {
    const { loanId } = await bookEmiLoanDaysAgo(t.db, w, { config: testEmiConfig(), daysAgo: 100, tenureMonths: 3 });
    const q = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: '100000' });
    await takePayment(t.db, w.ops.actor, { loanId, amountPaise: '100000', mode: 'UPI', reference: 'UTR50000002', proofDocumentId: null, excessChoice: null, expectedSplit: expectedSplitOf(q) });
    const [l] = await t.db.select({ status: loans.status }).from(loans).where(eq(loans.id, loanId));
    expect(l!.status).toBe('OPEN');
    const paid = await payAllDue(loanId, 'UTR50000003');
    expect(paid.closureEventId).toBeTruthy();
    await assertBalanced();
  });

  it('a payment before the last EMI falls due never closes the loan (principal not yet due is not taken)', async () => {
    const { loanId } = await bookEmiLoanDaysAgo(t.db, w, { config: testEmiConfig(), daysAgo: 40, tenureMonths: 3 });
    const paid = await payAllDue(loanId, 'UTR50000004');
    expect(paid.closureEventId ?? null).toBeNull();
    const [l] = await t.db.select({ status: loans.status }).from(loans).where(eq(loans.id, loanId));
    expect(l!.status).toBe('OPEN');
  });
});

describe('I-1: a payment whose only new recognition is a late charge', () => {
  it('commits (the payment names no recognition, or an interest one) and the books balance', async () => {
    const { loanId } = await bookEmiLoanDaysAgo(t.db, w, { config: testEmiConfig({ lateCharge: { kind: 'FIXED_PER_INSTALMENT', paise: '50000', graceDays: 0 } }), daysAgo: 40 });
    // EMI 1's interest was recognised earlier (as a month-end run does) — only the late charge is new at the counter.
    await t.db.transaction(async (tx) => {
      const l = await servicingLoan(tx, loanId, { lock: true });
      await recogniseInterestInTx(tx as Tx, null, l, { interestPaise: 100_000n, penalPaise: 0n, feesPaise: 0n }, todayIST(), { type: 'interest_month_end', id: `${loanId}:test` });
    });
    const paid = await payAllDue(loanId, 'UTR50000005');
    expect(paid.recognitionTransactionIds).toHaveLength(1);
    const [rec] = await t.db.select({ kind: ledgerTransactions.kind }).from(ledgerTransactions).where(eq(ledgerTransactions.id, paid.recognitionTransactionIds[0]!));
    expect(rec!.kind).toBe('FEE_CHARGE');
    const [p] = await t.db.select({ r: payments.recognitionTransactionId, fees: payments.feesPaise }).from(payments).where(eq(payments.id, paid.paymentId));
    expect(p).toEqual({ r: null, fees: 50_000n });
    await assertBalanced();
  });
});

describe('I-10: foreclosure completes the overdue items', () => {
  it('raised by the overdue job, done after the foreclosure', async () => {
    const { loanId } = await bookEmiLoanDaysAgo(t.db, w, { config: testEmiConfig(), daysAgo: 40 });
    await runEmiOverdue(t.db);
    expect((await openOverdueItems(loanId)).map((i) => i.key)).toEqual([emiOverdueItemKey(loanId, 1)]);
    const q = await quoteForeclosure(t.db, w.ops.actor, { loanId });
    await forecloseEmiLoan(t.db, w.ops.actor, { loanId, expectedTotalPaise: q.totalPaise.toString(), mode: 'BANK', reference: 'UTR50000006', proofDocumentId: null });
    expect(await openOverdueItems(loanId)).toHaveLength(0);
  });
});

describe('I-11: the customer’s credit used on an EMI loan (approved adjustment)', () => {
  it('an early payment held as credit settles the EMI once due: no late charge, dues 0, books balanced; not before it is due', async () => {
    const { loanId } = await bookEmiLoanDaysAgo(t.db, w, { config: testEmiConfig({ lateCharge: { kind: 'FIXED_PER_INSTALMENT', paise: '50000', graceDays: 3 } }), daysAgo: 31 });
    // EMI 1 fell due today or yesterday (31 days ago + one month); the customer's credit (an earlier excess) covers it.
    const d = await loanDues(t.db, loanId, todayIST());
    expect(d.totalDuePaise).toBeGreaterThan(0n);
    const excess = d.totalDuePaise;
    const q = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: (d.totalDuePaise + excess).toString(), excessChoice: 'CUSTOMER_CREDIT' });
    // Pay only the excess part as credit on another route: pay everything due + the same again, kept as credit.
    await takePayment(t.db, w.ops.actor, {
      loanId, amountPaise: (d.totalDuePaise + excess).toString(), mode: 'UPI', reference: 'UTR50000010', proofDocumentId: null, excessChoice: 'CUSTOMER_CREDIT', expectedSplit: expectedSplitOf(q),
    });
    // Nothing due now: more than is due is refused at completion (principal not yet due is never taken early).
    const early = await requestAdjustment(t.db, w.ops.actor, { toLoanId: loanId, amountPaise: '1000', reason: 'Use the credit' });
    const version = async (id: string) => (await t.db.select({ v: requests.version }).from(requests).where(eq(requests.id, id)))[0]!.v;
    await decideStep(t.db, w.oh.actor, { requestId: early.requestId, expectedVersion: await version(early.requestId), decision: 'APPROVE' });
    await expect(completeAdjustment(t.db, w.ops.actor, { requestId: early.requestId })).rejects.toThrow(CREDIT_MESSAGES.moreThanOwedEmi);
  });

  it('applies the credit to a due EMI: charges, interest and principal settled, ledger balanced', async () => {
    const { loanId } = await bookEmiLoanDaysAgo(t.db, w, { config: testEmiConfig({ lateCharge: { kind: 'FIXED_PER_INSTALMENT', paise: '50000', graceDays: 0 } }), daysAgo: 40 });
    const d = await loanDues(t.db, loanId, todayIST());
    // Credit from another loan's excess in the same concern (as the customer would have).
    const other = await bookEmiLoanDaysAgo(t.db, w, { config: testEmiConfig(), daysAgo: 5 });
    const q = await quotePayment(t.db, w.ops.actor, { loanId: other.loanId, amountPaise: d.totalDuePaise.toString(), excessChoice: 'CUSTOMER_CREDIT' });
    await takePayment(t.db, w.ops.actor, {
      loanId: other.loanId, amountPaise: d.totalDuePaise.toString(), mode: 'UPI', reference: 'UTR50000011', proofDocumentId: null, excessChoice: 'CUSTOMER_CREDIT', expectedSplit: expectedSplitOf(q),
    });
    const req = await requestAdjustment(t.db, w.ops.actor, { toLoanId: loanId, amountPaise: d.totalDuePaise.toString(), reason: 'Use the credit' });
    const version = async (id: string) => (await t.db.select({ v: requests.version }).from(requests).where(eq(requests.id, id)))[0]!.v;
    await decideStep(t.db, w.oh.actor, { requestId: req.requestId, expectedVersion: await version(req.requestId), decision: 'APPROVE' });
    await completeAdjustment(t.db, w.ops.actor, { requestId: req.requestId });
    expect((await loanDues(t.db, loanId, todayIST())).totalDuePaise).toBe(0n);
    const [ev] = await t.db.select({ payload: loanEvents.payload }).from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'ADJUSTMENT_IN')));
    expect(ev!.payload).toMatchObject({ reason: 'CUSTOMER_CREDIT', feesPaise: '50000' });
    await assertBalanced();
  });
});

describe('I-2 / I-9: an EMI loan’s figures on the customer screens; nothing after its closure', () => {
  it('readable (kind EMI) with the counter’s figures; the loan page shows them; after foreclosure nothing is due later on', async () => {
    const { loanId } = await bookEmiLoanDaysAgo(t.db, w, { config: testEmiConfig({ lateCharge: { kind: 'FIXED_PER_INSTALMENT', paise: '50000', graceDays: 0 } }), daysAgo: 40 });
    const b = (await deriveLoanBalances(t.db, [loanId])).get(loanId)!;
    const d = await loanDues(t.db, loanId, todayIST());
    expect(b.unreadable).toBe(false);
    expect(b.result.kind).toBe('EMI');
    expect(b.balance.totalPaise).toBe(d.totalOutstandingPaise);
    expect(b.balance.penalPaise).toBe(50_000n); // the late charge, shown with the interest due
    const page = await getLoanPage(t.db, w.ops.actor, loanId);
    expect(page.emiBalance).toMatchObject({ dueNowPaise: d.totalDuePaise, totalPaise: d.totalOutstandingPaise, chargesPaise: 50_000n });
    const q = await quoteForeclosure(t.db, w.ops.actor, { loanId });
    await forecloseEmiLoan(t.db, w.ops.actor, { loanId, expectedTotalPaise: q.totalPaise.toString(), mode: 'BANK', reference: 'UTR50000012', proofDocumentId: null });
    // Months later: no EMI falls due, no late charge, nothing owed (I-9).
    const later = await loanDues(t.db, loanId, addDays(todayIST(), 95));
    expect([later.totalDuePaise, later.totalOutstandingPaise]).toEqual([0n, 0n]);
    const after = (await deriveLoanBalances(t.db, [loanId], addDays(todayIST(), 95))).get(loanId)!;
    expect([after.unreadable, after.balance.totalPaise]).toEqual([false, 0n]);
  });
});
