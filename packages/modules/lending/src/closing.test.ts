// Track C (real DB): closing at the counter and closeLoanInTx for every reason. H (3b integration): the payment stand-in
// now passes through to A's real postPaymentInTx.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  actionItems, and, auditLog, customerChecklistItems, customerEvents, documentJobs, eq, goldLots, loanEvents, payments, type Tx,
} from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { trialBalance } from '@mmgc/ledger';
import { ConflictError, ForbiddenError, ValidationError } from '@mmgc/platform';
import { fakePostPaymentInTx } from './test-support/fake-payment';
import { bookedLoan, freezeLot, loanLedgerNet, loanStatus, pledgeOut, setupClosingWorld, type ClosingWorld } from './test-support/closing-world';
import { engineVsLedger, trialBalanceZero } from './test-support/payments-world';

vi.mock('./payments', async (importOriginal) => ({ ...(await importOriginal<typeof import('./payments')>()), postPaymentInTx: fakePostPaymentInTx }));
const { closeLoan, closeLoanInTx, closingView, quoteClosing } = await import('./index');

let t: TestDb;
let w: ClosingWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupClosingWorld(t.db);
});
afterAll(async () => { await t?.drop(); });

const today = () => todayIST();
const quote = (loanId: string) => quoteClosing(t.db, w.ops.actor, { loanId });
const close = (loanId: string, expectedTotalPaise: bigint, who = w.ops) =>
  closeLoan(t.db, who.actor, { loanId, expectedTotalPaise: expectedTotalPaise.toString(), mode: 'UPI', reference: `UTR${randomUUID().slice(0, 10)}` });

describe('quoteClosing', () => {
  it('a loan booked 5 days ago: 15 minimum days of interest (worked example), credit and lot shown', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const q = await quote(l.loanId);
    // ₹90/day × 5 = ₹450 charged; minimum 15 days = ₹1,350 → ₹900 added; total ₹91,350.
    expect(q).toMatchObject({ principalPaise: 9_000_000n, interestPaise: 135_000n, minimumDaysPaise: 90_000n, penalPaise: 0n, totalPaise: 9_135_000n, creditPaise: 0n, lotPledged: false, asOf: today() });
    expect(q.explain.join('\n')).toMatch(/minimum number of days/);
    const v = await closingView(t.db, w.ops.actor, { loanId: l.loanId });
    expect(v.accrual.totalPaise).toBe(9_135_000n);
    expect(v.lot).toMatchObject({ status: 'UNDER_LOAN', frozen: false });
  });
  it('is for today only, needs closing.request and the branch', async () => {
    const l = await bookedLoan(t.db, w, 3);
    await expect(quoteClosing(t.db, w.ops.actor, { loanId: l.loanId, asOf: addDays(today(), 1) })).rejects.toThrow(/today only/);
    await expect(quoteClosing(t.db, w.acc1.actor, { loanId: l.loanId })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(quoteClosing(t.db, { ...w.ops.actor, branchId: randomUUID() }, { loanId: l.loanId })).rejects.toThrow(/not found/);
  });
});

describe('closeLoan (counter action)', () => {
  it('pays exactly the quote (split = settlementQuote) and closes in one transaction; lot stays for the hand-back', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const r = await close(l.loanId, 9_135_000n);
    expect(r).toMatchObject({ loanId: l.loanId, lotId: l.lotId, ledgerTransactionId: null });
    expect(await loanStatus(t.db, l.loanId)).toBe('CLOSED');
    const evs = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, l.loanId));
    expect(evs.map((e) => e.kind)).toEqual(['DISBURSAL', 'PAYMENT', 'CLOSURE']);
    // I-6: the CLOSURE names exactly the payment that settled it.
    expect(evs[2]!.payload).toEqual({
      reason: 'CLOSURE', closingRules: 'APPLY', paymentIds: [(evs[1]!.payload as { paymentId: string }).paymentId], adjustmentEventIds: [],
    });
    expect((evs[1]!.payload as { split: unknown }).split).toEqual({ interestPaise: '135000', penalPaise: '0', principalPaise: '9000000' });
    // The documents kept with the loan go back to the customer; the closure slip is queued; customer event; audit.
    const items = await t.db.select().from(customerChecklistItems).where(eq(customerChecklistItems.loanId, l.loanId));
    expect(items.find((i) => i.itemCode === 'AADHAAR')!.status).toBe('WITH_CUSTOMER');
    expect(items.find((i) => i.itemCode === 'PHOTO')!.status).toBe('NOT_MARKED');
    const [job] = await t.db.select().from(documentJobs).where(eq(documentJobs.id, r.documentJobId!));
    expect(job).toMatchObject({ kind: 'CLOSURE_SLIP', sourceType: 'loan_event', sourceId: r.closureEventId, loanId: l.loanId });
    expect(await t.db.select().from(customerEvents).where(and(eq(customerEvents.entityId, l.loanId), eq(customerEvents.kind, 'LOAN_CLOSED')))).toHaveLength(1);
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, l.loanId), eq(auditLog.action, 'loan.closed')))).toHaveLength(1);
    // The loan's books are clear and the whole ledger balances.
    expect(await loanLedgerNet(t.db, l.loanId)).toBe(0n);
    const tb = await trialBalance(t.db, w.md.actor);
    expect(tb.debitPaise).toBe(tb.creditPaise);
    const [lot] = await t.db.select({ status: goldLots.status }).from(goldLots).where(eq(goldLots.id, l.lotId));
    expect(lot!.status).toBe('UNDER_LOAN');
  });

  it('a replay (the same action again) closes once: the second is refused and nothing is paid twice', async () => {
    const l = await bookedLoan(t.db, w, 5);
    await close(l.loanId, 9_135_000n);
    await expect(close(l.loanId, 9_135_000n)).rejects.toBeInstanceOf(ConflictError);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toHaveLength(1);
    expect((await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, l.loanId), eq(loanEvents.kind, 'CLOSURE'))))).toHaveLength(1);
  });

  it('two staff closing at once: one closes, the other gets a plain refusal; one payment', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const rs = await Promise.allSettled([close(l.loanId, 9_135_000n, w.ops), close(l.loanId, 9_135_000n, w.oh)]);
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = rs.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(ConflictError);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toHaveLength(1);
    expect(await loanLedgerNet(t.db, l.loanId)).toBe(0n);
  });

  it('refuses an amount that is not today’s quote, and writes nothing', async () => {
    const l = await bookedLoan(t.db, w, 5);
    await expect(close(l.loanId, 9_100_000n)).rejects.toThrow(/now ₹91,350.00/);
    expect(await loanStatus(t.db, l.loanId)).toBe('OPEN');
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toHaveLength(0);
  });

  it('a payment and a closing at the same time: the loan ends consistent (closed and owing nothing, or open with the payment)', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const pay = t.db.transaction((tx) => fakePostPaymentInTx(tx as Tx, w.acc1.actor, {
      loanId: l.loanId, amountPaise: '45000', mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: null,
      expectedSplit: { interestPaise: '45000', penalPaise: '0', principalPaise: '0', feesPaise: '0', excessPaise: '0' },
    }));
    const rs = await Promise.allSettled([pay, close(l.loanId, 9_135_000n)]);
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const closed = await loanStatus(t.db, l.loanId);
    const onLoan = await t.db.select().from(payments).where(eq(payments.loanId, l.loanId));
    expect(onLoan).toHaveLength(1);
    if (closed === 'CLOSED') {
      expect(rs[1]!.status).toBe('fulfilled');
      expect((rs[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError); // a receipt on a closed loan is refused
      expect(onLoan[0]!.amountPaise).toBe(9_135_000n);
      expect(await loanLedgerNet(t.db, l.loanId)).toBe(0n);
    } else {
      expect(rs[0]!.status).toBe('fulfilled');
      expect((rs[1] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError); // the quote moved
      expect(onLoan[0]!.amountPaise).toBe(45_000n);
      expect((await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, l.loanId), eq(loanEvents.kind, 'CLOSURE'))))).toHaveLength(0);
      const cmp = await engineVsLedger(t.db, l.loanId);
      expect(cmp.ledger).toEqual(cmp.engine);
      expect(await loanLedgerNet(t.db, l.loanId)).toBe(9_000_000n);
    }
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('frozen lot: the loan can still be closed (the hand-back is what waits)', async () => {
    const l = await bookedLoan(t.db, w, 5);
    await freezeLot(t.db, w, l.lotId);
    const v = await closingView(t.db, w.ops.actor, { loanId: l.loanId });
    expect(v.quote.explain.join(' ')).toMatch(/frozen/);
    await close(l.loanId, 9_135_000n);
    expect(await loanStatus(t.db, l.loanId)).toBe('CLOSED');
  });

  it('pledged-out lot: closes, and the Banker is asked to bring the gold back (closing.pledgeReleaseNeeded, once)', async () => {
    const l = await bookedLoan(t.db, w, 5);
    await pledgeOut(t.db, w, l.lotId);
    expect((await quote(l.loanId)).lotPledged).toBe(true);
    await close(l.loanId, 9_135_000n);
    const items = await t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'closing.pledgeReleaseNeeded'), eq(actionItems.entityId, l.lotId)));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ assigneeRole: 'BANKER', href: `/loans/${l.loanId}/hand-back` });
  });
});

describe('closeLoanInTx (B, D, E call it)', () => {
  const inTx = (input: Parameters<typeof closeLoanInTx>[2]) => t.db.transaction((tx) => closeLoanInTx(tx, w.ops.actor, input));
  const payAll = async (loanId: string, interest: bigint, principal: bigint) => t.db.transaction((tx) => fakePostPaymentInTx(tx, w.ops.actor, {
    loanId, amountPaise: (interest + principal).toString(), mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: null, settlement: true,
    expectedSplit: { interestPaise: interest.toString(), penalPaise: '0', principalPaise: principal.toString(), feesPaise: '0', excessPaise: '0' },
  }));

  it('refuses while anything is owed after the given payments (no payment = the whole quote)', async () => {
    const l = await bookedLoan(t.db, w, 5);
    await expect(inTx({ loanId: l.loanId, asOf: today(), reason: 'CLOSURE', closingRules: 'APPLY', adjustmentEventIds: [], paymentIds: [], requestId: null }))
      .rejects.toThrow(/still owes ₹91,350.00/);
    expect(await loanStatus(t.db, l.loanId)).toBe('OPEN');
  });

  it('refuses a payment that is not this loan’s, a renewal without its request, and a purchase not under the closing rules', async () => {
    const l = await bookedLoan(t.db, w, 5);
    await expect(inTx({ loanId: l.loanId, asOf: today(), reason: 'CLOSURE', closingRules: 'APPLY', adjustmentEventIds: [], paymentIds: [randomUUID()], requestId: null }))
      .rejects.toThrow(/live payment of this loan/);
    await expect(inTx({ loanId: l.loanId, asOf: today(), reason: 'RENEWAL', closingRules: 'NOT_APPLY', adjustmentEventIds: [], paymentIds: [], requestId: null }))
      .rejects.toBeInstanceOf(ValidationError);
    await expect(inTx({ loanId: l.loanId, asOf: today(), reason: 'PURCHASE', closingRules: 'NOT_APPLY', adjustmentEventIds: [], paymentIds: [], requestId: randomUUID() }))
      .rejects.toThrow(/closing rules/);
  });

  // RENEWAL under NOT_APPLY runs end to end (RENEWAL OUT, then closeLoanInTx) in renewal.test.ts on the real A + C paths (H).

  it('PURCHASE under the closing rules: settled with the minimum days; lot left for D to move to stock', async () => {
    const l = await bookedLoan(t.db, w, 5);
    // H: real A — settlement payments are planned on settlementQuote (₹1,350 minimum-days interest first).
    const short = await payAll(l.loanId, 135_000n, 8_910_000n);
    await expect(inTx({ loanId: l.loanId, asOf: today(), reason: 'PURCHASE', closingRules: 'APPLY', adjustmentEventIds: [], paymentIds: [short.paymentId], requestId: randomUUID() }))
      .rejects.toThrow(/still owes ₹900.00/);
    const top = await payAll(l.loanId, 0n, 90_000n);
    const r = await inTx({ loanId: l.loanId, asOf: today(), reason: 'PURCHASE', closingRules: 'APPLY', adjustmentEventIds: [], paymentIds: [short.paymentId, top.paymentId], requestId: randomUUID() });
    expect(r).toMatchObject({ lotId: l.lotId, documentJobId: null });
    expect(await loanStatus(t.db, l.loanId)).toBe('CLOSED');
  });

  // The lot-less closing (an EMI loan's foreclosure) runs on real EMI dues in emi-servicing.integration.test.ts (H).

  it('refuses a closing whose books do not match the figures (money never written off silently)', async () => {
    const l = await bookedLoan(t.db, w, 5);
    // A payment recorded on the loan but its principal posting missing: simulate by paying in two receipts and the
    // ledger holding a principal difference — here, a second disbursal posting the engine never saw.
    // H: the settling payment, the stray posting and the closing in ONE transaction (as closeLoan runs them), so the
    // refusal rolls the payment back too (a settlement payment never stands without its CLOSURE).
    const { post, postDisbursal } = await import('@mmgc/ledger');
    const [cash] = await t.db.execute<{ code: string }>(`SELECT code FROM ledger_accounts WHERE id = '${w.cashAccountId}'` as never).then((r) => r.rows as { code: string }[]);
    await expect(t.db.transaction(async (tx) => {
      const p = await fakePostPaymentInTx(tx as Tx, w.ops.actor, {
        loanId: l.loanId, amountPaise: '9135000', mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: null, settlement: true,
        expectedSplit: { interestPaise: '135000', penalPaise: '0', principalPaise: '9000000', feesPaise: '0', excessPaise: '0' },
      });
      await post(tx, w.md.actor, postDisbursal({
        loanId: l.loanId, subHead: l.subHead, concernId: w.concernId, concernCode: 'GRC', loanType: 'GOLD', branchId: w.branchId, businessDate: today(),
        amountPaise: 100n, sourceAccountCode: cash!.code, payoutId: randomUUID(),
      }));
      await closeLoanInTx(tx, w.ops.actor, { loanId: l.loanId, asOf: today(), reason: 'CLOSURE', closingRules: 'APPLY', adjustmentEventIds: [], paymentIds: [p.paymentId], requestId: null });
    })).rejects.toThrow(/books of loan .* do not match/);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toHaveLength(0);
    expect(await loanStatus(t.db, l.loanId)).toBe('OPEN');
  });
});

describe('H: the document outbox', () => {
  it('every document job this file queued is generated by the runner (no kind without a generator, none failing)', async () => {
    const { runDocumentJobs: run } = await import('./index');
    const { documentJobs: dj, isNull: none, and: both, sql: q } = await import('@mmgc/db');
    for (let i = 0; i < 10; i++) if ((await run(t.db, new Date(Date.now() + 60_000))).done === 0) break;
    const pending = await t.db.select({ kind: dj.kind, attempts: dj.attempts }).from(dj).where(both(none(dj.doneAt), q`${dj.nextAttemptAt} < 'infinity'`));
    expect(pending).toEqual([]);
  });
});

describe('H: closing.roundingTolerancePaise (required MD setting, no default)', () => {
  it('final review m-C1: unset, a closing whose books are exactly 0 is not held up by it (read only when there is a difference to clear)', async () => {
    const t2 = await createTestDb();
    try {
      const w2 = await setupClosingWorld(t2.db, { roundingTolerancePaise: null });
      const l = await bookedLoan(t2.db, w2, 5);
      const q = await quoteClosing(t2.db, w2.ops.actor, { loanId: l.loanId });
      const r = await closeLoan(t2.db, w2.ops.actor, { loanId: l.loanId, expectedTotalPaise: q.totalPaise.toString(), mode: 'UPI', reference: 'UTR4455667788' });
      expect(r.ledgerTransactionId).toBeNull();
      expect(await loanStatus(t2.db, l.loanId)).toBe('CLOSED');
    } finally {
      await t2.drop();
    }
  });
});

describe('final review m-C4: a closing cancels the loan’s part release / top-up still waiting for a decision', () => {
  it('a PENDING part release is CANCELLED with the closing (it could never be carried out)', async () => {
    const { requestPartRelease } = await import('./index');
    const { requests: rq, eq: is } = await import('@mmgc/db');
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    await closeLoan(t.db, w.ops.actor, { loanId: l.loanId, expectedTotalPaise: '9135000', mode: 'CASH' });
    const [r] = await t.db.select().from(rq).where(is(rq.id, requestId));
    expect(r!.status).toBe('CANCELLED');
  });
});
