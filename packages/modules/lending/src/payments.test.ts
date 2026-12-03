// Track A: counter payments against the real database — quote → post (one transaction), the ledger (recognition as the
// difference, 3a M-7), the cash block, references, replay, races, imported loans, back-dating and reversal.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  actionItems, and, auditLog, customerCreditEntries, customerEvents, documentJobs, eq, ledgerTransactions, loanEvents, loans, payments, requests,
  desc,
} from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { accountCode, addDays, todayIST } from '@mmgc/domain';
import { ConflictError, ValidationError, updateSetting, withIdempotency } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import {
  PAYMENT_MESSAGES, getPayment, listReceipts, quotePayment, requestBackdatedPayment, requestPaymentReversal, reversePayment, takePayment,
} from './payments';
import { SERVICING_MESSAGES } from './servicing-state';
import { dayLabel } from './appraisal';
import { closeLoan, quoteClosing } from './closing';
import { completeAdjustment, requestAdjustment } from './credit';
import {
  accountNet, bookedLoan, confirmedPayment, engineVsLedger, importedLoan, setupPaymentsWorld, trialBalanceZero, type PaymentsWorld,
} from './test-support/payments-world';

let t: TestDb;
let w: PaymentsWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
});
afterAll(async () => { await t.drop(); });

const approveAll = async (requestId: string, by: { actor: PaymentsWorld['md']['actor'] }) => {
  const [r] = await t.db.select().from(requests).where(eq(requests.id, requestId));
  return decideStep(t.db, by.actor, { requestId, expectedVersion: r!.version, decision: 'APPROVE' });
};

describe('quote', () => {
  it('splits interest → penal → principal (the scheme’s order) with explain lines, and shows the cash block and credit', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const q = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: '1000000' });
    const due = (b: string) => q.dues.due.find((x) => x.bucket === b)!.paise;
    expect(due('INTEREST')).toBeGreaterThan(0n);
    const line = (b: string) => q.plan.lines.find((x) => x.bucket === b)!.paise;
    // ₹10,000 = interest due + penal due + the rest to principal.
    expect(line('INTEREST')).toBe(due('INTEREST'));
    expect(line('PENAL')).toBe(due('PENAL'));
    expect(line('INTEREST') + line('PENAL') + line('PRINCIPAL')).toBe(1_000_000n);
    expect(q.plan.excessPaise).toBe(0n);
    expect(q.plan.explain.some((e) => e.startsWith('Interest: due'))).toBe(true);
    expect(q.cashBlockAtPaise).toBe(20_000_000n);
    expect(q.creditPaise).toBe(0n);
  });
});

describe('post', () => {
  it('writes the payment, its PAYMENT event, the recognition (the difference) then the PAYMENT posting, the receipt outbox; audit last', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const input = await confirmedPayment(t.db, w, w.ops.actor, loanId, 500_000n, { mode: 'UPI', reference: 'utr123456789a' });
    const r = await takePayment(t.db, w.ops.actor, input);
    expect(r.receiptNo).toMatch(/^GRC-R\d{6}$/);
    expect(r.refundRequestId).toBeNull();
    const [p] = await t.db.select().from(payments).where(eq(payments.id, r.paymentId));
    expect(p!.reference).toBe('UTR123456789A');
    expect(p!.amountPaise).toBe(500_000n);
    expect(p!.interestPaise + p!.penalPaise + p!.principalPaise).toBe(500_000n);
    const [ev] = await t.db.select().from(loanEvents).where(eq(loanEvents.id, r.loanEventId));
    expect(ev!.kind).toBe('PAYMENT');
    // The ledger holds what the engine says is still due (recognised as the difference, then the receipt credited).
    const cmp = await engineVsLedger(t.db, loanId);
    expect(cmp.ledger).toEqual(cmp.engine);
    expect(r.recognitionTransactionIds.length).toBeGreaterThan(0);
    const recog = await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.sourceType, 'payment'), eq(ledgerTransactions.sourceId, r.paymentId)));
    expect(recog.map((x) => x.kind).sort()).toEqual(expect.arrayContaining(['INTEREST_CHARGE', 'PAYMENT']));
    // UPI money lands in MMGC's (only) bank account.
    const [posting] = await t.db.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, r.ledgerTransactionId));
    expect(posting!.kind).toBe('PAYMENT');
    const [job] = await t.db.select().from(documentJobs).where(eq(documentJobs.id, r.documentJobId));
    expect(job).toMatchObject({ kind: 'PAYMENT_RECEIPT', sourceType: 'payment', sourceId: r.paymentId, loanId });
    const [ce] = await t.db.select().from(customerEvents).where(and(eq(customerEvents.entityId, r.paymentId), eq(customerEvents.kind, 'PAYMENT_RECEIVED')));
    expect(ce).toBeTruthy();
    const [audit] = await t.db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1);
    expect(audit!.action).toBe('payment.posted');
    expect(await trialBalanceZero(t.db)).toBe(true);
    // Receipts list (my branch, today) and the receipt row.
    expect((await listReceipts(t.db, w.ops.actor, {})).some((x) => x.paymentId === r.paymentId)).toBe(true);
    expect(await getPayment(t.db, w.ops.actor, r.paymentId)).toMatchObject({ receiptNo: r.receiptNo, reversed: false, mode: 'UPI' });
  });

  it('refuses a split that moved since the quote (another payment in between)', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const first = await confirmedPayment(t.db, w, w.ops.actor, loanId, 300_000n);
    const second = await confirmedPayment(t.db, w, w.ops2.actor, loanId, 300_000n);
    await takePayment(t.db, w.ops.actor, first);
    await expect(takePayment(t.db, w.ops2.actor, second)).rejects.toThrow(PAYMENT_MESSAGES.splitMoved);
  });

  it('two staff posting on one loan at once serialise on the loan: one posts, the other sees the moved split', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 40 });
    const a = await confirmedPayment(t.db, w, w.ops.actor, loanId, 200_000n);
    const b = await confirmedPayment(t.db, w, w.ops2.actor, loanId, 200_000n);
    const results = await Promise.allSettled([takePayment(t.db, w.ops.actor, a), takePayment(t.db, w.ops2.actor, b)]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(ConflictError);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, loanId))).toHaveLength(1);
  });

  it('a double tap with the same idempotency key (both at once, then a retry) posts once; every answer is the first payment', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 20 });
    const input = await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n);
    const key = randomUUID();
    // What the counter action runs: takePayment inside withIdempotency with the form's key.
    const run = () => withIdempotency(t.db, w.ops.actor, key, 'payments.take', (tx) => takePayment(tx, w.ops.actor, input));
    const both = await Promise.allSettled([run(), run()]);
    const ok = both.filter((x): x is PromiseFulfilledResult<Awaited<ReturnType<typeof run>>> => x.status === 'fulfilled');
    expect(ok.length).toBeGreaterThanOrEqual(1);
    // A tap that overlaps the first is refused while it runs (never queued into a second payment).
    for (const x of both) if (x.status === 'rejected') expect(x.reason).toBeInstanceOf(ConflictError);
    const rows = await t.db.select().from(payments).where(eq(payments.loanId, loanId));
    expect(rows).toHaveLength(1);
    for (const x of ok) expect(x.value.paymentId).toBe(rows[0]!.id);
    const again = await run();
    expect(again.paymentId).toBe(rows[0]!.id);
    expect(again.receiptNo).toBe(rows[0]!.receiptNo);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, loanId))).toHaveLength(1);
    expect(await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'PAYMENT')))).toHaveLength(1);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('cash: one paisa below the receipt block posts; at the block it is refused (service and DB)', async () => {
    await updateSetting(t.db, w.md.actor, 'cash.limits', { receiptBlockAtPaise: '300000', loanCashBlockAtPaise: '2000000' });
    try {
      const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
      await expect(takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 300_000n))).rejects.toThrow(/Cash receipts must be below ₹3,000/);
      const ok = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 299_999n));
      expect(ok.paymentId).toBeTruthy();
    } finally {
      await updateSetting(t.db, w.md.actor, 'cash.limits', { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '2000000' });
    }
  });

  it('a UTR is used once among live payments (case does not matter); a UPI payment needs one', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n, { mode: 'UPI', reference: 'SAMEUTR0001' }));
    await expect(takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n, { mode: 'UPI', reference: 'sameutr0001' })))
      .rejects.toThrow(PAYMENT_MESSAGES.referenceUsed);
    await expect(takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n, { mode: 'BANK', reference: null })))
      .rejects.toThrow(PAYMENT_MESSAGES.referenceNeeded);
  });

  it('an ordinary payment never pays the whole loan off (AM-17): that is closing', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 10 });
    const q = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: '20000000', excessChoice: 'CUSTOMER_CREDIT' });
    expect(q.plan.explain).toContain(PAYMENT_MESSAGES.fullPayoff);
    await expect(takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 9_100_000n, { mode: 'BANK', reference: 'BANKREF0001', excessChoice: 'CUSTOMER_CREDIT' })))
      .rejects.toThrow(PAYMENT_MESSAGES.fullPayoff);
  });

  it('a settlement payment with an excess asks the customer every time (MMGC 1.2): refused without a choice; credit or refund both hold it as credit first', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 10 });
    const noChoice = await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: '9500000', settlement: true });
    expect(noChoice.plan.excessPaise).toBeGreaterThan(0n);
    expect(noChoice.plan.lines).toEqual([]);
    await expect(takePayment(t.db, w.ops.actor, {
      loanId, amountPaise: '9500000', mode: 'BANK', reference: 'BANKREF0002', proofDocumentId: null, settlement: true, excessChoice: null,
      expectedSplit: { interestPaise: '0', penalPaise: '0', principalPaise: '0', feesPaise: '0', excessPaise: '0' },
    })).rejects.toThrow(PAYMENT_MESSAGES.excessChoice);
    const r = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 9_500_000n, {
      mode: 'BANK', reference: 'BANKREF0003', settlement: true, excessChoice: 'REFUND',
    }));
    expect(r.creditPaise).toBeGreaterThan(0n);
    expect(r.refundRequestId).toBeNull(); // AM-13: Accounts / OH raise the refund from the credit list
    const [entry] = await t.db.select().from(customerCreditEntries).where(eq(customerCreditEntries.sourceId, r.paymentId));
    expect(entry).toMatchObject({ source: 'PAYMENT_EXCESS', deltaPaise: r.creditPaise });
    const [item] = await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `payments.creditHeld:${r.paymentId}`));
    expect(item).toMatchObject({ kind: 'payments.creditHeld', assigneeRole: 'ACCOUNTS' });
    expect(await accountNet(t.db, loanId, accountCode.customerPayable('GRC'))).toBe(-r.creditPaise);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('a loan in another branch is not found for a branch-bound person', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 30 });
    await expect(quotePayment(t.db, { ...w.ops.actor, branchId: randomUUID() }, { loanId, amountPaise: '1000' })).rejects.toThrow(SERVICING_MESSAGES.notFound);
  });
});

describe('imported loans (product owner 2 Dec: no processing until an MD assigns the scheme)', () => {
  it('refuses a payment before the scheme is assigned; after assignment (and the opening posted) it posts and the ledger follows the engine', async () => {
    const before = await importedLoan(t.db, w);
    await expect(quotePayment(t.db, w.ops.actor, { loanId: before.loanId, amountPaise: '100000' })).rejects.toThrow(SERVICING_MESSAGES.schemeNotAssigned);
    const unposted = await importedLoan(t.db, w, { assign: true });
    await expect(quotePayment(t.db, w.ops.actor, { loanId: unposted.loanId, amountPaise: '100000' })).rejects.toThrow(SERVICING_MESSAGES.openingNotPosted);
    const ready = await importedLoan(t.db, w, { assign: true, postOpening: true });
    const r = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, ready.loanId, 200_000n));
    expect(r.paymentId).toBeTruthy();
    const cmp = await engineVsLedger(t.db, ready.loanId);
    expect(cmp.ledger).toEqual(cmp.engine);
  });
});

describe('back-dated payments (PAYMENT_BACKDATE, bounded by payments.backdate)', () => {
  it('needs an approved request (OH), within maxDaysBack; posts exactly the approved payment once', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 40 });
    const date = addDays(todayIST(), -2);
    await expect(takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n, { businessDate: date })))
      .rejects.toThrow(PAYMENT_MESSAGES.backdateNeeded);
    await expect(requestBackdatedPayment(t.db, w.ops.actor, { loanId, businessDate: addDays(todayIST(), -4), amountPaise: '100000', mode: 'CASH', reason: 'Paid at the camp' }))
      .rejects.toThrow('at most 3 day(s) back');
    const req = await requestBackdatedPayment(t.db, w.ops.actor, { loanId, businessDate: date, amountPaise: '100000', mode: 'CASH', reason: 'Paid at the camp' });
    const input = await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n, { businessDate: date, backdateRequestId: req.requestId });
    await expect(takePayment(t.db, w.ops.actor, input)).rejects.toThrow(PAYMENT_MESSAGES.backdateNotApproved);
    await approveAll(req.requestId, w.oh);
    // H: the raiser is told the approved back-dated payment waits to be posted; posting it closes the item.
    const item = async () => (await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `payments.backdateApproved:${req.requestId}`)))[0];
    expect(await item()).toMatchObject({ kind: 'payments.backdateApproved', assigneeStaffId: w.ops.id, doneAt: null, href: `/loans/${loanId}` });
    const r = await takePayment(t.db, w.ops.actor, input);
    expect((await item())!.doneAt).not.toBeNull();
    const [p] = await t.db.select().from(payments).where(eq(payments.id, r.paymentId));
    expect(p!.businessDate).toBe(date);
    await expect(takePayment(t.db, w.ops.actor, input)).rejects.toThrow(ConflictError);
    // Recognition happens at money events only (AM-17 (4)): the ledger matches the engine as of the payment's date.
    const cmp = await engineVsLedger(t.db, loanId, date);
    expect(cmp.ledger).toEqual(cmp.engine);
  });
});

describe('final review C-1: a back-dated payment never goes in before something recorded later', () => {
  const backdate = async (loanId: string, date: string, amount: bigint) => {
    const req = await requestBackdatedPayment(t.db, w.ops.actor, { loanId, businessDate: date, amountPaise: amount.toString(), mode: 'CASH', reason: 'Paid at the camp' });
    await approveAll(req.requestId, w.oh);
    return confirmedPayment(t.db, w, w.ops.actor, loanId, amount, { businessDate: date, backdateRequestId: req.requestId });
  };
  const said = (date: string) => PAYMENT_MESSAGES.backdateLater(dayLabel(date));

  it('a payment already recorded today: the back-dated request is refused (the same interest would be settled twice)', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 200_000n));
    const date = addDays(todayIST(), -2);
    await expect(requestBackdatedPayment(t.db, w.ops.actor, { loanId, businessDate: date, amountPaise: '200000', mode: 'CASH', reason: 'Paid at the camp' }))
      .rejects.toThrow(said(date));
  });

  it('approved first, then a payment taken today: posting the back-dated one is refused and nothing is written; the loan stays readable', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const date = addDays(todayIST(), -2);
    const input = await backdate(loanId, date, 200_000n);
    await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 200_000n));
    await expect(takePayment(t.db, w.ops.actor, input)).rejects.toThrow(ConflictError);
    await expect(takePayment(t.db, w.ops.actor, input)).rejects.toThrow(said(date));
    expect(await t.db.select().from(payments).where(eq(payments.loanId, loanId))).toHaveLength(1);
    const cmp = await engineVsLedger(t.db, loanId);
    expect(cmp.ledger).toEqual(cmp.engine);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('two back-dated payments: the one dated earlier cannot follow the later-dated one', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const one = await backdate(loanId, addDays(todayIST(), -1), 100_000n);
    const two = await backdate(loanId, addDays(todayIST(), -3), 100_000n);
    await takePayment(t.db, w.ops.actor, one);
    await expect(takePayment(t.db, w.ops.actor, two)).rejects.toThrow(said(addDays(todayIST(), -3)));
  });

  it('a later payment that was reversed does not block (it is no longer in force)', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const date = addDays(todayIST(), -2);
    const input = await backdate(loanId, date, 200_000n);
    const p = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 300_000n));
    const rev = await requestPaymentReversal(t.db, w.acc1.actor, { paymentId: p.paymentId, reason: 'Entered on the wrong loan' });
    await approveAll(rev.requestId, w.md);
    await reversePayment(t.db, w.acc1.actor, { requestId: rev.requestId });
    const r = await takePayment(t.db, w.ops.actor, input);
    expect(r.paymentId).toBeTruthy();
    const cmp = await engineVsLedger(t.db, loanId);
    expect(cmp.ledger.principalPaise).toBe(cmp.engine.principalPaise);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });
});

describe('reversal (PAYMENT_REVERSAL, an MD approves)', () => {
  it('re-derives the loan as if the payment never happened; the postings are mirrored; the receipt is marked once', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const before = await engineVsLedger(t.db, loanId);
    const utr = `REUSE${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
    const r = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 600_000n, { mode: 'UPI', reference: utr }));
    // While the payment is live its UTR is taken.
    await expect(takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n, { mode: 'UPI', reference: utr })))
      .rejects.toThrow(PAYMENT_MESSAGES.referenceUsed);
    const req = await requestPaymentReversal(t.db, w.acc1.actor, { paymentId: r.paymentId, reason: 'Entered on the wrong loan' });
    await expect(reversePayment(t.db, w.acc1.actor, { requestId: req.requestId })).rejects.toThrow('not approved yet');
    await approveAll(req.requestId, w.md);
    const rev = await reversePayment(t.db, w.acc1.actor, { requestId: req.requestId });
    expect(rev.ledgerTransactionIds.length).toBeGreaterThanOrEqual(2);
    const after = await engineVsLedger(t.db, loanId);
    expect(after.engine).toEqual(before.engine); // the balance without the payment
    expect(after.ledger.principalPaise).toBe(after.engine.principalPaise);
    const [p] = await t.db.select().from(payments).where(eq(payments.id, r.paymentId));
    expect(p!.reversedByRequestId).toBe(req.requestId);
    expect(await getPayment(t.db, w.ops.actor, r.paymentId)).toMatchObject({ reversed: true });
    await expect(reversePayment(t.db, w.acc1.actor, { requestId: req.requestId })).rejects.toThrow('already been reversed');
    expect(await trialBalanceZero(t.db)).toBe(true);
    // The freed reference may be used again (a UPI payment with the SAME UTR is accepted); the next payment recognises
    // the difference again.
    const next = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 600_000n, { mode: 'UPI', reference: utr }));
    const [np] = await t.db.select().from(payments).where(eq(payments.id, next.paymentId));
    expect(np!.reference).toBe(utr);
    const again = await engineVsLedger(t.db, loanId);
    expect(again.ledger).toEqual(again.engine);
  });

  it('final review I-17: a payment with a later payment in force is not reversed (its split was made with it); the latest first, then it', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const a = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n));
    // Raised before the later payment exists (allowed then), refused when it is carried out.
    const reqA = await requestPaymentReversal(t.db, w.oh.actor, { paymentId: a.paymentId, reason: 'Duplicate entry' });
    const b = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n));
    await approveAll(reqA.requestId, w.md);
    await expect(reversePayment(t.db, w.oh.actor, { requestId: reqA.requestId })).rejects.toThrow(PAYMENT_MESSAGES.reverseLater);
    const [stillLive] = await t.db.select().from(payments).where(eq(payments.id, a.paymentId));
    expect(stillLive!.reversedByRequestId).toBeNull();
    // Reverse B first (the latest), then A goes through.
    const reqB = await requestPaymentReversal(t.db, w.oh.actor, { paymentId: b.paymentId, reason: 'Duplicate entry' });
    await approveAll(reqB.requestId, w.md);
    await reversePayment(t.db, w.oh.actor, { requestId: reqB.requestId });
    // P's I-12 finding: with the latest payment reversed, the books (receivables included) equal the engine.
    const afterLatest = await engineVsLedger(t.db, loanId);
    expect(afterLatest.ledger).toEqual(afterLatest.engine);
    await reversePayment(t.db, w.oh.actor, { requestId: reqA.requestId });
    // Both reversed: the principal matches; interest is recognised again only by the next payment (as above).
    const cmp = await engineVsLedger(t.db, loanId);
    expect(cmp.ledger.principalPaise).toBe(cmp.engine.principalPaise);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('reversing a payment whose excess credit was already used on another loan is refused; the credit and the payment stay', async () => {
    // A settlement payment with an excess held as the customer's credit.
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 5 });
    const src = await takePayment(t.db, w.acc1.actor, await confirmedPayment(t.db, w, w.acc1.actor, loanId, 9_600_000n, {
      mode: 'BANK', reference: `EXC${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`, settlement: true, excessChoice: 'CUSTOMER_CREDIT',
    }));
    expect(src.creditPaise).toBeGreaterThan(0n);
    // The credit is used on another loan of the customer (approved CREDIT_ADJUSTMENT, completed).
    const other = await bookedLoan(t.db, w, { daysAgo: 30 });
    const adj = await requestAdjustment(t.db, w.ops.actor, { toLoanId: other.loanId, amountPaise: src.creditPaise.toString(), reason: 'Use the credit' });
    await approveAll(adj.requestId, w.oh);
    await completeAdjustment(t.db, w.ops.actor, { requestId: adj.requestId });
    const creditNow = async () => (await t.db.select().from(customerCreditEntries).where(eq(customerCreditEntries.customerId, w.customerId))).reduce((a, e) => a + e.deltaPaise, 0n);
    const creditBefore = await creditNow();
    const eventsBefore = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, loanId));
    // Now the source payment's reversal: approved, then refused when carried out.
    const req = await requestPaymentReversal(t.db, w.acc1.actor, { paymentId: src.paymentId, reason: 'Entered twice' });
    await approveAll(req.requestId, w.md);
    const e = await reversePayment(t.db, w.acc1.actor, { requestId: req.requestId }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as Error).message).toMatch(/credit this payment left has already been used or refunded/);
    // Nothing written: the credit, the payment, the loan's events and the books are as they were.
    expect(await creditNow()).toBe(creditBefore);
    const [p] = await t.db.select().from(payments).where(eq(payments.id, src.paymentId));
    expect(p!.reversedByRequestId).toBeNull();
    expect(await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, loanId))).toHaveLength(eventsBefore.length);
    const cmp = await engineVsLedger(t.db, other.loanId);
    expect(cmp.ledger).toEqual(cmp.engine);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('final review I-17: raising a reversal of a payment that has a later one in force is refused up front', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const a = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n));
    await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n));
    await expect(requestPaymentReversal(t.db, w.oh.actor, { paymentId: a.paymentId, reason: 'Duplicate entry' })).rejects.toThrow(PAYMENT_MESSAGES.reverseLater);
    void ValidationError;
  });
});

describe('payment vs closing at the same time (the loan lock serialises them)', () => {
  it('the real closeLoan and a counter payment race: exactly one wins, the other is refused (ConflictError), nothing half-written', async () => {
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 20 });
    const q = await quoteClosing(t.db, w.ops.actor, { loanId });
    const counterInput = await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n);
    const closing = closeLoan(t.db, w.ops2.actor, { loanId, expectedTotalPaise: q.totalPaise.toString(), mode: 'BANK', reference: `CLOSEREF${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` });
    const [c, p] = await Promise.allSettled([closing, takePayment(t.db, w.ops.actor, counterInput)]);
    expect([c, p].filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = [c, p].find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(ConflictError);
    const [loan] = await t.db.select({ status: loans.status }).from(loans).where(eq(loans.id, loanId));
    const paymentsOnLoan = await t.db.select().from(payments).where(eq(payments.loanId, loanId));
    expect(paymentsOnLoan).toHaveLength(1);
    const kinds = (await t.db.select({ kind: loanEvents.kind }).from(loanEvents).where(eq(loanEvents.loanId, loanId))).map((e) => e.kind);
    if (c.status === 'fulfilled') {
      // The closing won: one settlement payment of the quote, the CLOSURE, the loan's books clear.
      expect(loan!.status).toBe('CLOSED');
      expect(paymentsOnLoan[0]!.amountPaise).toBe(q.totalPaise);
      expect(kinds).toEqual(['DISBURSAL', 'PAYMENT', 'CLOSURE']);
      expect((lost.reason as Error).message).toBe(SERVICING_MESSAGES.closed);
      for (const code of [accountCode.loanPrincipal('GRC', 'GOLD'), accountCode.interestReceivable('GRC', 'GOLD'), accountCode.penalReceivable('GRC', 'GOLD')]) {
        expect(await accountNet(t.db, loanId, code), code).toBe(0n);
      }
    } else {
      // The counter payment won: the loan is open with that payment; the closing saw the amount move.
      expect(loan!.status).toBe('OPEN');
      expect(paymentsOnLoan[0]!.id).toBe((p as PromiseFulfilledResult<{ paymentId: string }>).value.paymentId);
      expect(kinds).toEqual(['DISBURSAL', 'PAYMENT']);
      expect((lost.reason as Error).message).toMatch(/changed since it was shown/);
      const cmp = await engineVsLedger(t.db, loanId);
      expect(cmp.ledger).toEqual(cmp.engine);
    }
    expect(await trialBalanceZero(t.db)).toBe(true);
  });
});

describe('final review I-5: a closed loan’s payment is not reversed (a closing cannot be undone yet) — the message says so', () => {
  it('raising the reversal of the closing payment is refused with the plain message', async () => {
    const { closeLoan, quoteClosing } = await import('./closing');
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 20 });
    const q = await quoteClosing(t.db, w.ops.actor, { loanId });
    await closeLoan(t.db, w.ops.actor, { loanId, expectedTotalPaise: q.totalPaise.toString(), mode: 'BANK', reference: 'CLOSEREF0009' });
    const [p] = await t.db.select().from(payments).where(eq(payments.loanId, loanId));
    await expect(requestPaymentReversal(t.db, w.acc1.actor, { paymentId: p!.id, reason: 'The transfer bounced' })).rejects.toThrow(PAYMENT_MESSAGES.reverseClosed);
  });
});

describe('final review m-A3: a back-dated UPI payment keeps the proof its request was raised with', () => {
  it('the proof uploaded with the request is on the posted payment (posted by another person)', async () => {
    const { documents } = await import('@mmgc/db');
    const { paymentProofPrefix } = await import('./payments');
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const [doc] = await t.db.insert(documents).values({
      customerId: w.customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `${paymentProofPrefix(w.customerId, loanId)}${randomUUID()}.png`,
      sha256: 'b'.repeat(64), mime: 'image/png', sizeBytes: 10, uploadedBy: w.ops.id,
    }).returning({ id: documents.id });
    const date = addDays(todayIST(), -1);
    const req = await requestBackdatedPayment(t.db, w.ops.actor, {
      loanId, businessDate: date, amountPaise: '100000', mode: 'UPI', reference: 'UTRPROOF0001', proofDocumentId: doc!.id, reason: 'Paid by UPI on Sunday',
    });
    await approveAll(req.requestId, w.oh);
    const r = await takePayment(t.db, w.ops2.actor, await confirmedPayment(t.db, w, w.ops2.actor, loanId, 100_000n, {
      businessDate: date, backdateRequestId: req.requestId, mode: 'UPI', reference: 'UTRPROOF0001',
    }));
    const [p] = await t.db.select().from(payments).where(eq(payments.id, r.paymentId));
    expect(p!.proofDocumentId).toBe(doc!.id);
  });
});

describe('final review m-A5: a reversal closes the payment’s "credit held" item', () => {
  it('the payments.creditHeld item of the reversed payment is done', async () => {
    const { createActionItem } = await import('@mmgc/platform');
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 45 });
    const r = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n));
    // The item as a payment with an excess raises it (an ordinary gold payment has none; an EMI one can).
    await createActionItem(t.db, {
      kind: 'payments.creditHeld', assigneeRole: 'ACCOUNTS', branchId: w.branchId, entityType: 'customer', entityId: w.customerId, href: '/customers',
      params: { customer: 'Kumar Selvam', amount: '₹1.00', concern: 'GRC' }, dedupeKey: `payments.creditHeld:${r.paymentId}`,
    });
    const req = await requestPaymentReversal(t.db, w.acc1.actor, { paymentId: r.paymentId, reason: 'Bounced' });
    await approveAll(req.requestId, w.md);
    await reversePayment(t.db, w.acc1.actor, { requestId: req.requestId });
    const [item] = await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `payments.creditHeld:${r.paymentId}`));
    expect(item!.doneAt).not.toBeNull();
  });
});
