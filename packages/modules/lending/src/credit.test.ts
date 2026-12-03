// Track A: customer credit — held from an excess (MMGC 1.2), used on another loan by an approved CREDIT_ADJUSTMENT, paid
// back by a two-person CREDIT_REFUND payout; never below zero; the ledger follows (customer payable).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, customerCreditEntries, eq, inArray, ledgerAccounts, loanEvents, payouts, requests } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { accountCode } from '@mmgc/domain';
import { decideStep } from '@mmgc/workflow';
import { ConflictError } from '@mmgc/platform';
import { makeStaff } from '@mmgc/platform/testing';
import { CREDIT_MESSAGES, completeAdjustment, customerCredit, customerCreditHistory, requestAdjustment, requestRefund } from './credit';
import { checkPayout, preparePayout } from './payout';
import { takePayment } from './payments';
import { accountNet, bookedLoan, confirmedPayment, engineVsLedger, setupPaymentsWorld, trialBalanceZero, type PaymentsWorld } from './test-support/payments-world';

let t: TestDb;
let w: PaymentsWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
});
afterAll(async () => { await t.drop(); });

const approve = async (requestId: string, by: PaymentsWorld['oh']) => {
  const [r] = await t.db.select().from(requests).where(eq(requests.id, requestId));
  return decideStep(t.db, by.actor, { requestId, expectedVersion: r!.version, decision: 'APPROVE' });
};

/** ₹5,000 of credit from a settlement payment's excess on a fresh loan. */
async function creditFromExcess(): Promise<bigint> {
  const { loanId } = await bookedLoan(t.db, w, { daysAgo: 5 });
  const input = await confirmedPayment(t.db, w, w.acc1.actor, loanId, 9_600_000n, {
    mode: 'BANK', reference: `EXC${Math.floor(Math.random() * 1e9)}`, settlement: true, excessChoice: 'CUSTOMER_CREDIT',
  });
  return (await takePayment(t.db, w.acc1.actor, input)).creditPaise;
}

describe('credit adjustment (credit → another loan of the same customer and concern)', () => {
  it('raised within the credit, approved by the OH, applied once: ADJUSTMENT_IN split by the scheme order, credit −, the ledger follows', async () => {
    const credit = await creditFromExcess();
    expect(credit).toBeGreaterThan(0n);
    expect((await customerCredit(t.db, w.ops.actor, w.customerId)).find((c) => c.concernCode === 'GRC')!.balancePaise).toBe(credit);
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    await expect(requestAdjustment(t.db, w.ops.actor, { toLoanId: loanId, amountPaise: (credit + 1n).toString(), reason: 'Use the credit' }))
      .rejects.toThrow(CREDIT_MESSAGES.notEnough(credit));
    const req = await requestAdjustment(t.db, w.ops.actor, { toLoanId: loanId, amountPaise: credit.toString(), reason: 'Use the credit' });
    await expect(completeAdjustment(t.db, w.ops.actor, { requestId: req.requestId })).rejects.toThrow('not approved yet');
    await approve(req.requestId, w.oh);
    const r = await completeAdjustment(t.db, w.ops.actor, { requestId: req.requestId });
    const [ev] = await t.db.select().from(loanEvents).where(eq(loanEvents.id, r.loanEventId));
    expect(ev!.kind).toBe('ADJUSTMENT_IN');
    expect((ev!.payload as { reason: string; creditEntryId: string }).creditEntryId).toBe(r.creditEntryId);
    expect((await customerCredit(t.db, w.ops.actor, w.customerId)).find((c) => c.concernCode === 'GRC')!.balancePaise).toBe(0n);
    const cmp = await engineVsLedger(t.db, loanId);
    expect(cmp.ledger).toEqual(cmp.engine);
    expect(await accountNet(t.db, null, accountCode.customerPayable('GRC'))).toBe(0n);
    await expect(completeAdjustment(t.db, w.ops.actor, { requestId: req.requestId })).rejects.toThrow('already been applied');
    expect((await customerCreditHistory(t.db, w.ops.actor, w.customerId)).map((h) => h.source)).toEqual(expect.arrayContaining(['PAYMENT_EXCESS', 'ADJUSTMENT']));
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('two adjustments of the same credit at once: the advisory lock lets one through; the credit never goes below zero', async () => {
    const credit = await creditFromExcess();
    const a = await bookedLoan(t.db, w, { daysAgo: 30 });
    const b = await bookedLoan(t.db, w, { daysAgo: 30 });
    const ra = await requestAdjustment(t.db, w.ops.actor, { toLoanId: a.loanId, amountPaise: credit.toString(), reason: 'Use it' });
    const rb = await requestAdjustment(t.db, w.ops.actor, { toLoanId: b.loanId, amountPaise: credit.toString(), reason: 'Use it' });
    await approve(ra.requestId, w.oh);
    await approve(rb.requestId, w.oh);
    const results = await Promise.allSettled([
      completeAdjustment(t.db, w.ops.actor, { requestId: ra.requestId }), completeAdjustment(t.db, w.ops.actor, { requestId: rb.requestId }),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(ConflictError);
    expect((lost.reason as Error).message).toBe(CREDIT_MESSAGES.notEnough(0n));
    // The whole credit went to exactly one loan: the balance is zero (not merely not negative), one ADJUSTMENT_IN.
    const total = (await t.db.select().from(customerCreditEntries).where(eq(customerCreditEntries.customerId, w.customerId))).reduce((s, e) => s + e.deltaPaise, 0n);
    expect(total).toBe(0n);
    const ins = await t.db.select().from(loanEvents).where(and(inArray(loanEvents.loanId, [a.loanId, b.loanId]), eq(loanEvents.kind, 'ADJUSTMENT_IN')));
    expect(ins).toHaveLength(1);
    // The winner's loan: the books follow the engine (recognised at the adjustment); the loser's: nothing written.
    const winner = ins[0]!.loanId;
    const cmp = await engineVsLedger(t.db, winner);
    expect(cmp.ledger).toEqual(cmp.engine);
    const untouched = await engineVsLedger(t.db, winner === a.loanId ? b.loanId : a.loanId);
    expect(untouched.ledger).toEqual({ interestPaise: 0n, penalPaise: 0n, principalPaise: 9_000_000n });
    expect(await accountNet(t.db, null, accountCode.customerPayable('GRC'))).toBe(0n);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });
});

describe('credit refund (CREDIT_REFUND → OH → two-person REFUND payout)', () => {
  it('the payout checker completes it: REFUND posting from the payout’s account, credit −, customer payable back to zero', async () => {
    const credit = await creditFromExcess();
    const before = (await customerCredit(t.db, w.acc1.actor, w.customerId)).find((c) => c.concernCode === 'GRC')!.balancePaise;
    await expect(requestRefund(t.db, w.acc1.actor, { customerId: w.customerId, concernId: w.concernId, amountPaise: (before + 1n).toString(), mode: 'CASH', reason: 'Refund' }))
      .rejects.toThrow(CREDIT_MESSAGES.notEnough(before));
    const req = await requestRefund(t.db, w.acc1.actor, { customerId: w.customerId, concernId: w.concernId, amountPaise: credit.toString(), mode: 'CASH', reason: 'Customer asked' });
    await approve(req.requestId, w.oh);
    const [r] = await t.db.select().from(requests).where(eq(requests.id, req.requestId));
    const [cashAcc] = await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, accountCode.cash(w.branchCode)));
    await preparePayout(t.db, w.acc2.actor, { requestId: r!.id, expectedVersion: r!.version, purpose: 'REFUND', mode: 'CASH', sourceAccountId: cashAcc!.id });
    const [p] = await t.db.select().from(payouts).where(eq(payouts.requestId, r!.id));
    const acc3 = await makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Three' });
    const done = await checkPayout(t.db, acc3.actor, { payoutId: p!.id, expectedVersion: p!.version });
    expect(done.kind).toBe('REFUND_COMPLETED');
    expect((await customerCredit(t.db, w.acc1.actor, w.customerId)).find((c) => c.concernCode === 'GRC')!.balancePaise).toBe(before - credit);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });
});
