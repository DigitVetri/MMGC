// Stage 3b process review I-12: the money paths raced for real — two calls at once on real Postgres, each in its own
// transaction (Promise.allSettled). Every race asserts exactly one winner (or, where both orders are legitimate, what
// each order must leave), the loser's TYPED refusal, a zero trial balance, and the loan's books against the engine.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  and, appraisalGoldRates, appraisals, auditLog, customerCreditEntries, customerEvents, documents, eq, goldLotChanges, goldPurchases, jewels,
  ledgerAccounts, ledgerEntries, loanEvents, loans, payments, payouts, requests, sql, type Db, type Tx,
} from '@mmgc/db';
import { createTestDb, insertTestEmiScheme, type TestDb } from '@mmgc/db/testing';
import { accountCode, addDays, emiSchemeConfigSchema, todayIST } from '@mmgc/domain';
import { ConflictError, ValidationError, updateSetting } from '@mmgc/platform';
import { makeStaff, saveStage3bTestSettings, type TestStaff } from '@mmgc/platform/testing';
import { addTemplateVersion } from '@mmgc/pdf';
import { decideStep } from '@mmgc/workflow';
import {
  assignImportedScheme, bookEmiLoan, cancelPurchase, checkPayout, closeLoan, completeAdjustment, completeOpeningCorrection, completePartRelease,
  confirmConsent, expectedSplitOf, forecloseEmiLoan, loanDues, preparePayout, quoteClosing, quoteForeclosure, quotePayment, recordConsent,
  requestAdjustment, requestBackdatedPayment, requestOpeningCorrection, requestPartRelease, requestPaymentReversal, requestRefund, reversePayment,
  startPurchase, submitEmiLoan, submitPurchase, takePayment,
} from './index';
import { seedCustomer } from './journey-test-seed';
import { SERVICING_MESSAGES } from './servicing-state';
import { bookedLoan as closingLoan, loanLedgerNet, loanStatus, setupClosingWorld, type ClosingWorld } from './test-support/closing-world';
import { uploadedPartReleasePhoto } from './test-support/part-release-photo';
import {
  accountNet, bookedLoan, confirmedPayment, engineVsLedger, importedLoan, setupPaymentsWorld, trialBalanceZero, type PaymentsWorld,
} from './test-support/payments-world';
import { RATE_DATE, setupPayoutWorld, type PayoutWorld } from './test-support/payout-world';

/** The one fulfilled and the one rejected of a two-way race (fails unless exactly one won). */
function oneWinner<T>(rs: PromiseSettledResult<T>[]): { won: PromiseFulfilledResult<T>; lost: PromiseRejectedResult; wonIndex: number } {
  expect(rs.filter((r) => r.status === 'fulfilled'), 'exactly one winner').toHaveLength(1);
  const wonIndex = rs.findIndex((r) => r.status === 'fulfilled');
  return { won: rs[wonIndex] as PromiseFulfilledResult<T>, lost: rs.find((r) => r.status === 'rejected') as PromiseRejectedResult, wonIndex };
}
const utr = (p = 'UTR') => `${p}${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`;
const version = async (db: Db, id: string) => (await db.select({ v: requests.version }).from(requests).where(eq(requests.id, id)))[0]!.v;
const approve = async (db: Db, requestId: string, by: TestStaff) =>
  decideStep(db, by.actor, { requestId, expectedVersion: await version(db, requestId), decision: 'APPROVE' });
const creditOf = async (db: Db, customerId: string) =>
  (await db.select().from(customerCreditEntries).where(eq(customerCreditEntries.customerId, customerId))).reduce((s, e) => s + e.deltaPaise, 0n);

// ================================================================ payments, reversal, back-dating, credit, imported loans
describe('track A money paths (payments world)', () => {
  let t: TestDb;
  let w: PaymentsWorld;
  beforeAll(async () => {
    t = await createTestDb();
    w = await setupPaymentsWorld(t.db);
  });
  afterAll(async () => { await t?.drop(); });

  it('two reversePayment of the same approved request: one reverses, the other is refused (ConflictError); mirrored once', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const before = await engineVsLedger(t.db, loanId);
    const pay = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 300_000n));
    const req = await requestPaymentReversal(t.db, w.acc1.actor, { paymentId: pay.paymentId, reason: 'Entered on the wrong loan' });
    await approve(t.db, req.requestId, w.md);
    const rs = await Promise.allSettled([
      reversePayment(t.db, w.acc1.actor, { requestId: req.requestId }), reversePayment(t.db, w.oh.actor, { requestId: req.requestId }),
    ]);
    const { lost } = oneWinner(rs);
    expect(lost.reason).toBeInstanceOf(ConflictError);
    expect((lost.reason as Error).message).toBe('This payment has already been reversed.');
    expect(await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'REVERSAL')))).toHaveLength(1);
    const [p] = await t.db.select().from(payments).where(eq(payments.id, pay.paymentId));
    expect(p!.reversedByRequestId).toBe(req.requestId);
    const after = await engineVsLedger(t.db, loanId);
    expect(after.engine).toEqual(before.engine);
    expect(after.ledger.principalPaise).toBe(after.engine.principalPaise);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('a reversal and a new payment on the same loan: the loan lock orders them, and exactly one goes through', async () => {
    const { PAYMENT_MESSAGES } = await import('./payments');
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    // The first payment clears the interest and some principal; the next one (quoted after it) is principal only.
    const first = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 600_000n));
    const next = await confirmedPayment(t.db, w, w.ops2.actor, loanId, 100_000n);
    expect((next.expectedSplit as { interestPaise: string }).interestPaise).toBe('0');
    const req = await requestPaymentReversal(t.db, w.acc1.actor, { paymentId: first.paymentId, reason: 'Duplicate entry' });
    await approve(t.db, req.requestId, w.md);
    const [rev, pay] = await Promise.allSettled([reversePayment(t.db, w.acc1.actor, { requestId: req.requestId }), takePayment(t.db, w.ops2.actor, next)]);
    // 3b merge (M1 I-17): whichever takes the loan lock first wins. The reversal first: interest is owed again, so the
    // principal-only split shown has moved and the payment is refused. The payment first: the earlier payment now has a
    // later one in force, so its reversal is refused ("the latest first").
    expect([rev.status, pay.status].sort()).toEqual(['fulfilled', 'rejected']);
    const evs = await t.db.select({ kind: loanEvents.kind }).from(loanEvents).where(eq(loanEvents.loanId, loanId)).orderBy(loanEvents.seq);
    if (rev.status === 'fulfilled') {
      expect((pay as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
      expect(evs.map((e) => e.kind)).toEqual(['DISBURSAL', 'PAYMENT', 'REVERSAL']);
    } else {
      expect(rev.reason).toBeInstanceOf(ConflictError);
      expect((rev.reason as Error).message).toBe(PAYMENT_MESSAGES.reverseLater);
      expect(evs.map((e) => e.kind)).toEqual(['DISBURSAL', 'PAYMENT', 'PAYMENT']);
    }
    const live = (await t.db.select().from(payments).where(eq(payments.loanId, loanId))).filter((p) => p.reversedByRequestId === null);
    expect(live).toHaveLength(rev.status === 'fulfilled' ? 0 : 2);
    const cmp = await engineVsLedger(t.db, loanId);
    expect(cmp.ledger.principalPaise).toBe(cmp.engine.principalPaise);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('two back-dated posts of one approved PAYMENT_BACKDATE: one posts, the other is refused (ConflictError)', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 40 });
    const date = addDays(todayIST(), -2);
    const req = await requestBackdatedPayment(t.db, w.ops.actor, { loanId, businessDate: date, amountPaise: '100000', mode: 'CASH', reason: 'Paid at the camp' });
    await approve(t.db, req.requestId, w.oh);
    const input = await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n, { businessDate: date, backdateRequestId: req.requestId });
    const rs = await Promise.allSettled([takePayment(t.db, w.ops.actor, input), takePayment(t.db, w.ops2.actor, input)]);
    const { won, lost } = oneWinner(rs);
    expect(lost.reason).toBeInstanceOf(ConflictError);
    const rows = await t.db.select().from(payments).where(eq(payments.loanId, loanId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: won.value.paymentId, businessDate: date, amountPaise: 100_000n });
    const cmp = await engineVsLedger(t.db, loanId, date);
    expect(cmp.ledger).toEqual(cmp.engine);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('a refund payout and a credit adjustment of the same credit: one takes it, the other is refused (ConflictError); credit exactly zero', async () => {
    const customerId = (await seedCustomer(t.db, w.branchId, 'Refund Race')).id;
    const { loanId: src } = await bookedLoan(t.db, w, { daysAgo: 5, customerId });
    const excess = await takePayment(t.db, w.acc1.actor, await confirmedPayment(t.db, w, w.acc1.actor, src, 9_600_000n, {
      mode: 'BANK', reference: utr('EXC'), settlement: true, excessChoice: 'CUSTOMER_CREDIT',
    }));
    const credit = excess.creditPaise;
    expect(credit).toBeGreaterThan(0n);
    const { loanId: target } = await bookedLoan(t.db, w, { daysAgo: 30, customerId });
    const adj = await requestAdjustment(t.db, w.ops.actor, { toLoanId: target, amountPaise: credit.toString(), reason: 'Use the credit' });
    await approve(t.db, adj.requestId, w.oh);
    const refund = await requestRefund(t.db, w.acc1.actor, { customerId, concernId: w.concernId, amountPaise: credit.toString(), mode: 'CASH', reason: 'Customer asked' });
    await approve(t.db, refund.requestId, w.oh);
    const [cashAcc] = await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, accountCode.cash(w.branchCode)));
    await preparePayout(t.db, w.acc2.actor, { requestId: refund.requestId, expectedVersion: await version(t.db, refund.requestId), purpose: 'REFUND', mode: 'CASH', sourceAccountId: cashAcc!.id });
    const [p] = await t.db.select().from(payouts).where(eq(payouts.requestId, refund.requestId));
    const checker = await makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Three' });
    const rs = await Promise.allSettled([
      checkPayout(t.db, checker.actor, { payoutId: p!.id, expectedVersion: p!.version }),
      completeAdjustment(t.db, w.ops.actor, { requestId: adj.requestId }),
    ]);
    const { lost, wonIndex } = oneWinner<unknown>(rs);
    expect(lost.reason).toBeInstanceOf(ConflictError);
    expect(await creditOf(t.db, customerId)).toBe(0n);
    const adjIn = await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, target), eq(loanEvents.kind, 'ADJUSTMENT_IN')));
    const refunds = await t.db.select().from(customerCreditEntries).where(and(eq(customerCreditEntries.customerId, customerId), eq(customerCreditEntries.source, 'REFUND')));
    const [payout] = await t.db.select().from(payouts).where(eq(payouts.id, p!.id));
    if (wonIndex === 0) {
      expect([adjIn.length, refunds.length, payout!.status]).toEqual([0, 1, 'PAID']);
    } else {
      expect([adjIn.length, refunds.length, payout!.status]).toEqual([1, 0, 'PREPARED']);
    }
    const cmp = await engineVsLedger(t.db, target);
    // Adjusted: the books follow the engine (recognised at the adjustment). Refunded: nothing written on the loan.
    if (wonIndex === 1) expect(cmp.ledger).toEqual(cmp.engine);
    else expect(cmp.ledger).toEqual({ interestPaise: 0n, penalPaise: 0n, principalPaise: 9_000_000n });
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('two completeOpeningCorrection of one approved correction: applied once, the other is refused (ConflictError)', async () => {
    const { loanId } = await importedLoan(t.db, w, { assign: true, postOpening: true });
    const req = await requestOpeningCorrection(t.db, w.acc1.actor, { loanId, direction: 'UP', principalPaise: '200000', interestPaise: '10000', reason: 'Sheet typo' });
    await approve(t.db, req.requestId, w.md);
    const rs = await Promise.allSettled([
      completeOpeningCorrection(t.db, w.acc1.actor, { requestId: req.requestId }), completeOpeningCorrection(t.db, w.md.actor, { requestId: req.requestId }),
    ]);
    const { lost } = oneWinner(rs);
    expect(lost.reason).toBeInstanceOf(ConflictError);
    expect((lost.reason as Error).message).toBe('This correction has already been applied.');
    expect(await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'ADJUSTMENT_OUT')))).toHaveLength(1);
    expect(await accountNet(t.db, loanId, accountCode.loanPrincipal('GRC', 'GOLD'))).toBe(5_200_000n);
    const cmp = await engineVsLedger(t.db, loanId);
    expect(cmp.ledger.principalPaise).toBe(cmp.engine.principalPaise);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('two MDs assigning a scheme to the same imported loan at once: assigned once, the other is refused (ConflictError)', async () => {
    const { loanId } = await importedLoan(t.db, w);
    const assign = (md: TestStaff, reason: string) => assignImportedScheme(t.db, md.actor, { loanId, ...w.scheme, openingAnchor: 'AS_OF_DATE', reason });
    const rs = await Promise.allSettled([assign(w.md, 'Matches the sheet'), assign(w.md2, 'Matches the sheet too')]);
    const { lost } = oneWinner(rs);
    expect(lost.reason).toBeInstanceOf(ConflictError);
    expect((lost.reason as Error).message).toBe('This imported loan already has its scheme.');
    const [l] = await t.db.select().from(loans).where(eq(loans.id, loanId));
    expect(l).toMatchObject({ schemeId: w.scheme.schemeId, schemeVersion: w.scheme.schemeVersion, openingAnchor: 'AS_OF_DATE' });
    expect(await t.db.select().from(customerEvents).where(and(eq(customerEvents.entityId, loanId), eq(customerEvents.kind, 'IMPORTED_SCHEME_ASSIGNED')))).toHaveLength(1);
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, loanId), eq(auditLog.action, 'loan.imported_scheme_assigned')))).toHaveLength(1);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });
});

// ================================================================ part release and closing (gold loans with a lot)
describe('part release races (closing world)', () => {
  let t: TestDb;
  let w: ClosingWorld;
  beforeAll(async () => {
    t = await createTestDb();
    w = await setupClosingWorld(t.db);
  });
  afterAll(async () => { await t?.drop(); });

  async function approvedRelease(loanId: string, chainId: string) {
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId, jewelIds: [chainId] });
    await approve(t.db, requestId, w.oh);
    return { requestId, key: await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId) };
  }
  const complete = (requestId: string, key: string, who = w.ops) =>
    completePartRelease(t.db, who.actor, { requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: [key] });

  it('two completePartRelease of one approved request: released once, the other is refused (ConflictError)', async () => {
    const l = await closingLoan(t.db, w, 5);
    const { requestId, key } = await approvedRelease(l.loanId, l.chainId);
    const rs = await Promise.allSettled([complete(requestId, key, w.ops), complete(requestId, key, w.oh)]);
    const { lost } = oneWinner(rs);
    expect(lost.reason).toBeInstanceOf(ConflictError);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toHaveLength(1);
    expect(await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, l.loanId), eq(loanEvents.kind, 'PART_RELEASE')))).toHaveLength(1);
    expect(await t.db.select().from(goldLotChanges).where(and(eq(goldLotChanges.lotId, l.lotId), eq(goldLotChanges.kind, 'PART_RELEASE')))).toHaveLength(1);
    expect(await loanLedgerNet(t.db, l.loanId)).toBe(4_000_000n);
    const cmp = await engineVsLedger(t.db, l.loanId);
    expect(cmp.ledger).toEqual(cmp.engine);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('a part release and closeLoan on the same loan: exactly one goes through, the other sees the amount move or the loan closed (ConflictError)', async () => {
    const l = await closingLoan(t.db, w, 5);
    const { requestId, key } = await approvedRelease(l.loanId, l.chainId);
    const q = await quoteClosing(t.db, w.ops.actor, { loanId: l.loanId });
    expect(q.totalPaise).toBe(9_135_000n);
    const rs = await Promise.allSettled([
      complete(requestId, key), closeLoan(t.db, w.oh.actor, { loanId: l.loanId, expectedTotalPaise: q.totalPaise.toString(), mode: 'UPI', reference: utr() }),
    ]);
    const { lost, wonIndex } = oneWinner<unknown>(rs);
    expect(lost.reason).toBeInstanceOf(ConflictError);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toHaveLength(1);
    const released = (await t.db.select().from(jewels).where(eq(jewels.id, l.chainId)))[0]!.releasedAt !== null;
    const kinds = (await t.db.select({ kind: loanEvents.kind }).from(loanEvents).where(eq(loanEvents.loanId, l.loanId)).orderBy(loanEvents.seq)).map((e) => e.kind);
    if (wonIndex === 0) {
      expect([released, await loanStatus(t.db, l.loanId)]).toEqual([true, 'OPEN']);
      expect(kinds).toEqual(['DISBURSAL', 'PAYMENT', 'PART_RELEASE']);
      expect(await loanLedgerNet(t.db, l.loanId)).toBe(4_000_000n);
      const cmp = await engineVsLedger(t.db, l.loanId);
      expect(cmp.ledger).toEqual(cmp.engine);
    } else {
      expect([released, await loanStatus(t.db, l.loanId)]).toEqual([false, 'CLOSED']);
      expect(kinds).toEqual(['DISBURSAL', 'PAYMENT', 'CLOSURE']);
      expect(await t.db.select().from(goldLotChanges).where(and(eq(goldLotChanges.lotId, l.lotId), eq(goldLotChanges.kind, 'PART_RELEASE')))).toHaveLength(0);
      expect(await loanLedgerNet(t.db, l.loanId)).toBe(0n);
    }
    expect(await trialBalanceZero(t.db)).toBe(true);
  });
});

// ================================================================ EMI foreclosure
describe('EMI foreclosure races (payout world, a personal loan booked 40 days ago)', () => {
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
  let scheme: { schemeId: string; schemeVersion: number };
  beforeAll(async () => {
    t = await createTestDb();
    w = await setupPayoutWorld(t.db);
    await updateSetting(t.db, w.md.actor, 'loan.series', [{ concernCode: 'GRC', loanType: 'UNSECURED', prefix: 'PL-', nextNumber: 1, padding: 3 }]);
    await updateSetting(t.db, w.md.actor, 'approval.limits', { ohMaxPaise: '20000000' });
    await updateSetting(t.db, w.md.actor, 'closing.roundingTolerancePaise', '0'); // TEST value
    scheme = await insertTestEmiScheme(t.db, w.concernId, 'UNSECURED', CONFIG);
  });
  afterAll(async () => { await t?.drop(); });

  async function emiLoan(): Promise<string> {
    const r = await submitEmiLoan(t.db, w.ops.actor, {
      customerId: w.customerId, loanType: 'UNSECURED', schemeId: scheme.schemeId, schemeVersion: scheme.schemeVersion, amountPaise: '10000000', tenureMonths: 12, vehicle: null, checklist: [],
    });
    await approve(t.db, r.requestId, w.oh);
    const [proof] = await t.db.insert(documents).values({
      customerId: w.customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${w.customerId}/payout-proofs/${r.requestId}/${randomUUID()}.png`,
      sha256: randomUUID().replace(/-/g, '').padEnd(64, 'b'), mime: 'image/png', sizeBytes: 10, uploadedBy: w.acc1.id,
    }).returning();
    const { payoutId } = await preparePayout(t.db, w.acc1.actor, {
      requestId: r.requestId, expectedVersion: await version(t.db, r.requestId), purpose: 'LOAN_DISBURSAL', mode: 'BANK', sourceAccountId: w.bankAccountId,
      beneficiaryKycSecretId: w.bankSecretId, reference: utr(), proofDocumentId: proof!.id,
    });
    const done = await t.db.transaction(async (tx) => {
      const [req] = await tx.select().from(requests).where(eq(requests.id, r.requestId));
      const [p] = await tx.select().from(payouts).where(eq(payouts.id, payoutId));
      return bookEmiLoan(tx as Tx, w.acc2.actor, { payout: p!, request: req!, businessDate: addDays(todayIST(), -40), referencePhotoKeys: [] });
    });
    return done.loanId!;
  }
  /** The loan's net (DR − CR) per subledger account kind. */
  async function loanNet(loanId: string): Promise<Record<string, bigint>> {
    const rows = await t.db.select({
      kind: ledgerAccounts.kind, net: sql<string>`sum(CASE WHEN ${ledgerEntries.side} = 'DR' THEN ${ledgerEntries.amountPaise} ELSE -${ledgerEntries.amountPaise} END)`,
    }).from(ledgerEntries).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId)).where(eq(ledgerEntries.loanId, loanId)).groupBy(ledgerAccounts.kind);
    return Object.fromEntries(rows.map((r) => [r.kind, BigInt(r.net)]));
  }
  async function cleared(loanId: string) {
    const net = await loanNet(loanId);
    for (const k of ['LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'FEE_RECEIVABLE', 'PENAL_RECEIVABLE']) expect(net[k] ?? 0n, k).toBe(0n);
  }
  const foreclose = (loanId: string, totalPaise: bigint, who = w.ops) =>
    forecloseEmiLoan(t.db, who.actor, { loanId, expectedTotalPaise: totalPaise.toString(), mode: 'BANK', reference: utr(), proofDocumentId: null });

  it('two forecloseEmiLoan at once: closed once (one charge, one payment), the other is refused (ValidationError: already closed)', async () => {
    const loanId = await emiLoan();
    const q = await quoteForeclosure(t.db, w.ops.actor, { loanId });
    const rs = await Promise.allSettled([foreclose(loanId, q.totalPaise, w.ops), foreclose(loanId, q.totalPaise, w.acc1)]);
    const { lost } = oneWinner(rs);
    expect(lost.reason).toBeInstanceOf(ValidationError);
    expect((lost.reason as Error).message).toBe('This loan is already closed.');
    const kinds = (await t.db.select({ kind: loanEvents.kind }).from(loanEvents).where(eq(loanEvents.loanId, loanId)).orderBy(loanEvents.seq)).map((e) => e.kind);
    expect(kinds.filter((k) => k === 'FEE_CHARGE')).toHaveLength(1);
    expect(kinds.filter((k) => k === 'CLOSURE')).toHaveLength(1);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, loanId))).toHaveLength(1);
    expect((await t.db.select({ status: loans.status }).from(loans).where(eq(loans.id, loanId)))[0]!.status).toBe('CLOSED');
    await cleared(loanId);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('a foreclosure and an EMI payment (takePayment) at once: exactly one goes through, the other is refused (ConflictError)', async () => {
    const loanId = await emiLoan();
    const q = await quoteForeclosure(t.db, w.ops.actor, { loanId });
    const d = await loanDues(t.db, loanId, todayIST());
    const pq = await quotePayment(t.db, w.acc1.actor, { loanId, amountPaise: d.totalDuePaise.toString() });
    const rs = await Promise.allSettled([
      foreclose(loanId, q.totalPaise),
      takePayment(t.db, w.acc1.actor, {
        loanId, amountPaise: d.totalDuePaise.toString(), mode: 'UPI', reference: utr(), proofDocumentId: null, excessChoice: null, expectedSplit: expectedSplitOf(pq),
      }),
    ]);
    const { lost, wonIndex } = oneWinner<unknown>(rs);
    expect(lost.reason).toBeInstanceOf(ConflictError);
    const rows = await t.db.select().from(payments).where(eq(payments.loanId, loanId));
    expect(rows).toHaveLength(1);
    const status = (await t.db.select({ status: loans.status }).from(loans).where(eq(loans.id, loanId)))[0]!.status;
    if (wonIndex === 0) {
      expect(status).toBe('CLOSED');
      expect((lost.reason as Error).message).toBe(SERVICING_MESSAGES.closed);
      await cleared(loanId);
    } else {
      // The EMI was paid; the foreclosure amount shown moved. Principal in the books = lent − principal paid.
      expect(status).toBe('OPEN');
      expect((lost.reason as Error).message).toMatch(/changed since the quote/);
      const net = await loanNet(loanId);
      expect(net.LOAN_PRINCIPAL).toBe(10_000_000n - rows[0]!.principalPaise);
      expect(net.INTEREST_RECEIVABLE ?? 0n).toBe(0n);
      expect(net.FEE_RECEIVABLE ?? 0n).toBe(0n);
      expect((await loanDues(t.db, loanId, todayIST())).totalDuePaise).toBe(0n);
    }
    expect(await trialBalanceZero(t.db)).toBe(true);
  });
});

// ================================================================ gold purchase
describe('gold purchase races (payout world)', () => {
  const CONSENT_BODY = '## Consent to sell gold\n\nI, {{customerName}}, sell these jewels:\n\n{{jewelTable}}\n\n{{totalNetWeight}} at {{goldRate}}.\n\n{{deductionTable}}\n\nNet {{netPayable}}.';
  const SLIP_BODY = '## Purchase slip\n\n{{customerName}} {{purchaseRef}} {{netPayable}} paid by {{payoutMode}}.';
  let t: TestDb;
  let w: PayoutWorld;
  let ops2: TestStaff;
  beforeAll(async () => {
    t = await createTestDb();
    w = await setupPayoutWorld(t.db);
    ops2 = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops Two' });
    await addTemplateVersion(t.db, w.md.actor, { kind: 'PURCHASE_CONSENT', language: 'en', body: CONSENT_BODY, isDraft: false, expectedVersion: 0 });
    await addTemplateVersion(t.db, w.md.actor, { kind: 'PURCHASE_SLIP', language: 'en', body: SLIP_BODY, isDraft: false, expectedVersion: 0 });
    await saveStage3bTestSettings(t.db, w.md.id);
  });
  afterAll(async () => { await t?.drop(); });

  /** A COMPLETED appraisal: one Ring of 2 g net at the world's 916 rate (₹14,000 — a cash-sized payout). */
  async function smallAppraisal(): Promise<string> {
    const [a] = await t.db.insert(appraisals).values({ customerId: w.customerId, branchId: w.branchId, appraiserStaffId: w.appraiser.id, requestedBy: w.ops.id }).returning();
    await t.db.insert(jewels).values([{ appraisalId: a!.id, lineNo: 1, description: 'Ring', category: 'RING', grossMg: 2_000, stoneMg: 0, netMg: 2_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: w.appraiser.id, photoKeys: [`vault/appraisals/${a!.id}/jewels/x/1.jpg`] }]);
    await t.db.insert(appraisalGoldRates).values({ appraisalId: a!.id, purity: 916, goldRateId: w.rateId });
    await t.db.update(appraisals).set({ status: 'COMPLETED', completedAt: new Date(), rateDate: RATE_DATE, valuation: {}, eligibility: {}, totalNetMg: 2_000, metalValuePaise: 1_400_000n })
      .where(eq(appraisals.id, a!.id));
    return a!.id;
  }
  async function consentDoc(by: TestStaff): Promise<string> {
    const [d] = await t.db.insert(documents).values({
      customerId: w.customerId, type: 'PURCHASE_CONSENT', category: 'GOLD', s3Key: `vault/customers/${w.customerId}/purchase-consents/x/${randomUUID()}.jpg`, sha256: 'a'.repeat(64),
      mime: 'image/jpeg', sizeBytes: 10, uploadedBy: by.id,
    }).returning({ id: documents.id });
    return d!.id;
  }
  /** Start → consent (ops) → confirmed (ops2) → submitted: the request waits for the MD. */
  async function submitted() {
    const appraisalId = await smallAppraisal();
    const { purchaseId } = await startPurchase(t.db, w.ops.actor, { source: 'FRESH_APPRAISAL', customerId: w.customerId, appraisalId });
    await recordConsent(t.db, w.ops.actor, { purchaseId, documentId: await consentDoc(w.ops), expectedVersion: 1 });
    await confirmConsent(t.db, ops2.actor, { purchaseId, expectedVersion: 2 });
    const { requestId } = await submitPurchase(t.db, w.ops.actor, { purchaseId, expectedVersion: 3 });
    return { purchaseId, requestId, appraisalId };
  }
  const purchase = async (id: string) => (await t.db.select().from(goldPurchases).where(eq(goldPurchases.id, id)))[0]!;

  it('a GOLD_PURCHASE payout checked twice at once: completed once (one lot, one payout), the other is refused (ConflictError)', async () => {
    const { purchaseId, requestId } = await submitted();
    await approve(t.db, requestId, w.md);
    const { payoutId } = await preparePayout(t.db, w.acc1.actor, {
      requestId, expectedVersion: await version(t.db, requestId), purpose: 'GOLD_PURCHASE', mode: 'CASH', sourceAccountId: w.cashAccountId,
    });
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    const rs = await Promise.allSettled([
      checkPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: p!.version }), checkPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: p!.version }),
    ]);
    const { lost } = oneWinner(rs);
    expect(lost.reason).toBeInstanceOf(ConflictError);
    expect((lost.reason as Error).message).toBe('This payout was already checked or cancelled.');
    const g = await purchase(purchaseId);
    expect(g.status).toBe('COMPLETED');
    expect(g.lotId).not.toBeNull();
    expect((await t.db.select().from(payouts).where(eq(payouts.id, payoutId)))[0]!.status).toBe('PAID');
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, payoutId), eq(auditLog.action, 'payout.checked')))).toHaveLength(1);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('cancelPurchase while the MD approves it: the approval stands, the cancel is refused (ConflictError); nothing cancelled', async () => {
    const { purchaseId, requestId, appraisalId } = await submitted();
    const v = (await purchase(purchaseId)).version;
    const rs = await Promise.allSettled([
      cancelPurchase(t.db, w.ops.actor, { purchaseId, expectedVersion: v, reason: 'Customer changed mind' }),
      approve(t.db, requestId, w.md),
    ]);
    const { lost, wonIndex } = oneWinner<unknown>(rs);
    expect(wonIndex).toBe(1);
    expect(lost.reason).toBeInstanceOf(ConflictError);
    const g = await purchase(purchaseId);
    expect([g.status, g.version]).toEqual(['SUBMITTED', v]);
    const [r] = await t.db.select().from(requests).where(eq(requests.id, requestId));
    expect([r!.status, r!.currentStep]).toEqual(['PENDING', 'PAYOUT_PREPARE']);
    expect((await t.db.select().from(appraisals).where(eq(appraisals.id, appraisalId)))[0]!.status).toBe('USED');
    expect(await t.db.select().from(payouts).where(eq(payouts.requestId, requestId))).toHaveLength(0);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });
});
