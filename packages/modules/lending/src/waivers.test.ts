// Stage 6 · F: waivers against the real database — ask (limits), approve (the chain by amount), use with the payment
// (recognition, WAIVER posting, WAIVER event, the payment planned on the rest), reverse with the payment (DV 6.202).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, ledgerTransactions, loanEvents, requests } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { accountCode } from '@mmgc/domain';
import { updateSetting } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import { quotePayment, requestPaymentReversal, reversePayment, takePayment } from './payments';
import { WAIVER_MESSAGES, requestWaiver, usableWaivers, waiverReport } from './waivers';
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
const dueOf = async (loanId: string) => {
  const q = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: '100' });
  return { interest: q.dues.due.find((x) => x.bucket === 'INTEREST')!.paise, penal: q.dues.due.find((x) => x.bucket === 'PENAL')!.paise };
};

describe('waivers', () => {
  it('is refused until an MD sets the limits', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    await expect(requestWaiver(t.db, w.ops.actor, { loanId, interestPaise: '100', penalPaise: '0', reason: 'HARDSHIP' }))
      .rejects.toThrow(WAIVER_MESSAGES.limitsUnset);
  });

  it('asks within the limits, the OH approves, the counter uses it with the payment, and a reversal undoes both', async () => {
    await updateSetting(t.db, w.md.actor, 'waivers.limits', { items: ['INTEREST', 'PENAL'], maxShareOfDueBps: 5000, maxPerCustomerYearPaise: null });
    await updateSetting(t.db, w.md.actor, 'waivers.approvals', { ohMaxPaise: '10000000' });
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const due = await dueOf(loanId);
    expect(due.interest).toBeGreaterThan(1000n);
    // More than half of the dues is refused (the share cap).
    await expect(requestWaiver(t.db, w.ops.actor, { loanId, interestPaise: due.interest.toString(), penalPaise: '0', reason: 'HARDSHIP' }))
      .rejects.toThrow('share of the dues');
    const waive = due.interest / 4n;
    const r = await requestWaiver(t.db, w.ops.actor, { loanId, interestPaise: waive.toString(), penalPaise: '0', reason: 'GOODWILL' });
    expect(await usableWaivers(t.db, w.ops.actor, loanId)).toEqual([]);
    await approve(r.requestId, w.oh);
    const usable = await usableWaivers(t.db, w.ops.actor, loanId);
    expect(usable.map((x) => x.requestId)).toEqual([r.requestId]);

    // Paying less than the rest of the interest and penal is refused.
    const rest = due.interest - waive + due.penal;
    const short = await confirmedPayment(t.db, w, w.ops.actor, loanId, rest - 1n);
    await expect(takePayment(t.db, w.ops.actor, { ...short, waiverRequestId: r.requestId })).rejects.toThrow('at least the rest');

    // The quote with the waiver plans the payment on what is left.
    const q = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: rest.toString(), waiverRequestId: r.requestId });
    expect(q.dues.due.find((x) => x.bucket === 'INTEREST')!.paise).toBe(due.interest - waive);
    const input = await confirmedPayment(t.db, w, w.ops.actor, loanId, rest);
    const split = {
      interestPaise: (due.interest - waive).toString(), penalPaise: due.penal.toString(), principalPaise: '0', feesPaise: '0', excessPaise: '0',
    };
    const p = await takePayment(t.db, w.ops.actor, { ...input, expectedSplit: split, waiverRequestId: r.requestId });
    const [ev] = await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'WAIVER')));
    expect(ev!.interestPaise).toBe(waive);
    expect(await accountNet(t.db, loanId, accountCode.interestWaived('GRC', 'GOLD'))).toBe(waive);
    const cmp = await engineVsLedger(t.db, loanId);
    expect(cmp.ledger).toEqual(cmp.engine);
    expect(cmp.engine.interestPaise).toBe(0n);
    expect(await trialBalanceZero(t.db)).toBe(true);
    // Used once.
    expect(await usableWaivers(t.db, w.ops.actor, loanId)).toEqual([]);
    const month = (await t.db.select({ d: loanEvents.eventDate }).from(loanEvents).where(eq(loanEvents.id, ev!.id)))[0]!.d.slice(0, 7);
    const report = await waiverReport(t.db, w.md.actor, month);
    expect(report.find((x) => x.ref)).toMatchObject({ interestPaise: waive, reason: 'GOODWILL', reversed: false });

    // DV 6.202: reversing the payment reverses its waiver.
    const rev = await requestPaymentReversal(t.db, w.acc1.actor, { paymentId: p.paymentId, reason: 'Entered on the wrong loan' });
    await approve(rev.requestId, w.md);
    await reversePayment(t.db, w.acc1.actor, { requestId: rev.requestId });
    expect(await accountNet(t.db, loanId, accountCode.interestWaived('GRC', 'GOLD'))).toBe(0n);
    // As for any reversed payment, the interest recognised for it is undone too (recognised again with the next payment).
    const after = await engineVsLedger(t.db, loanId);
    expect(after.ledger.principalPaise).toBe(after.engine.principalPaise);
    expect(after.engine.interestPaise).toBe(due.interest);
    expect(await trialBalanceZero(t.db)).toBe(true);
    expect((await waiverReport(t.db, w.md.actor, month))[0]!.reversed).toBe(true);
  });

  it('the database refuses a WAIVER event without its approved request', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    await expect(t.db.insert(loanEvents).values({
      loanId, seq: 99, kind: 'WAIVER', eventDate: '2026-12-01', principalPaise: 0n, interestPaise: 100n,
      payload: { requestId: '00000000-0000-4000-8000-000000000001', paymentId: '00000000-0000-4000-8000-000000000002', interestPaise: '100', penalPaise: '0' },
      createdBy: w.ops.id,
    })).rejects.toMatchObject({ cause: { message: expect.stringMatching(/approved WAIVER request/) } });
    expect((await t.db.select().from(ledgerTransactions).where(eq(ledgerTransactions.kind, 'WAIVER'))).length).toBeLessThanOrEqual(1);
  });
});
