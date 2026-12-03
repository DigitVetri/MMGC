// Track B: renewal against the database — the quote per allowed scheme, the settings with no default, the closing-rules
// option worked by hand, the one-transaction completion (old loan closed, new sub-head on the same lot, one open loan
// on the lot, ledger balanced, replay refused) and the renewals-due job. Track A's postPaymentInTx and track C's
// closeLoanInTx are stubs on this branch (H wires them): stand-ins record what B passes them; C's writes the CLOSURE.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  actionItems, and, customers, documentJobs, eq, goldLotChanges, ledgerTransactions, loanEvents, loanGoldRates, loans, requests, sql,
} from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { parseStoredSchemeConfig, servicingDues } from '@mmgc/domain';
import { ConflictError, NotFoundError, ValidationError, updateSetting } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import type { PayoutWorld } from './test-support/payout-world';
import { TODAY, TOPUP_SCHEME_CONFIG, approveRate, bookTestLoan, daysAgo, setupTopUpWorld } from './test-support/topup-world';

const calls = vi.hoisted(() => ({ payment: [] as Record<string, unknown>[], close: [] as Record<string, unknown>[] }));
// H (3b integration): A's postPaymentInTx and C's closeLoanInTx are the REAL functions; the wrappers only record inputs.
vi.mock('./payments', async (orig) => {
  const real = await orig<typeof import('./payments')>();
  return {
    ...real,
    postPaymentInTx: async (tx: Parameters<typeof real.postPaymentInTx>[0], actor: Parameters<typeof real.postPaymentInTx>[1], input: Record<string, unknown>) => {
      calls.payment.push(input);
      return real.postPaymentInTx(tx, actor, input);
    },
  };
});
vi.mock('./closing', async (orig) => {
  const real = await orig<typeof import('./closing')>();
  return {
    ...real,
    closeLoanInTx: async (tx: Parameters<typeof real.closeLoanInTx>[0], actor: Parameters<typeof real.closeLoanInTx>[1], input: Parameters<typeof real.closeLoanInTx>[2]) => {
      calls.close.push(input as unknown as Record<string, unknown>);
      return real.closeLoanInTx(tx, actor, input);
    },
  };
});
const { completeRenewal, listRenewalsDue, quoteRenewal, renewalAgreementDocument, requestRenewal, runRenewalsDue } = await import('./index');
const { trialBalance } = await import('@mmgc/ledger');

let t: TestDb;
let w: PayoutWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupTopUpWorld(t.db);
  await approveRate(t.db, w, TODAY, 750_000n);
});
afterAll(async () => { await t.drop(); });

const version = async (id: string) => (await t.db.select({ v: requests.version }).from(requests).where(eq(requests.id, id)))[0]!.v;
const option = (q: Awaited<ReturnType<typeof quoteRenewal>>) => q.schemes.find((s) => s.schemeId === w.scheme.schemeId)!;

async function approvedRenewal(loanDays: number, amountPaise = 6_000_000n) {
  const loan = await bookTestLoan(t.db, w, { amountPaise, loanDate: daysAgo(loanDays) });
  const q = await quoteRenewal(t.db, w.ops.actor, { loanId: loan.loanId });
  const o = option(q);
  const r = await requestRenewal(t.db, w.ops.actor, {
    loanId: loan.loanId, schemeId: o.schemeId, schemeVersion: o.schemeVersion, schemeChoiceReason: null, expectedRequiredPaymentPaise: o.requiredPaymentPaise.toString(),
  });
  await decideStep(t.db, w.oh.actor, { requestId: r.requestId, expectedVersion: await version(r.requestId), decision: 'APPROVE' });
  return { ...loan, quote: q, option: o, requestId: r.requestId };
}

describe('quoteRenewal', () => {
  it('lists every active scheme of the concern (servicing.renewal.scheme ANY_ACTIVE) with the engine’s requirement', async () => {
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(25) });
    const q = await quoteRenewal(t.db, w.ops.actor, { loanId });
    expect([q.oldLoanClosingRules, q.renewalDayInterest, q.rateDate]).toEqual(['NOT_APPLY', 'BOTH_LOANS', TODAY]);
    expect(q.schemes.length).toBeGreaterThanOrEqual(2);
    const o = option(q);
    // 25 days × ₹60 = ₹1,500 interest paid first (never capitalised); ₹60,000 is within ₹78,750, so all of it moves.
    expect(o).toMatchObject({
      ok: true, eligiblePaise: 7_875_000n, interestToPayPaise: 150_000n, penalToPayPaise: 0n, principalReductionPaise: 0n,
      requiredPaymentPaise: 150_000n, carriedPrincipalPaise: 6_000_000n, ltvAfterBps: 5714,
    });
  });

  it('worked example of servicing.renewal.oldLoanClosingRules: a 5-day-old loan pays 5 days (NOT_APPLY) or the 15 minimum days (APPLY)', async () => {
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(5) });
    // NOT_APPLY: 5 days × ₹60 = ₹300.
    expect(option(await quoteRenewal(t.db, w.ops.actor, { loanId })).interestToPayPaise).toBe(30_000n);
    await updateSetting(t.db, w.md.actor, 'servicing.renewal.oldLoanClosingRules', 'APPLY');
    try {
      // APPLY: the scheme's minimum 15 days × ₹60 = ₹900 (as a closing would).
      expect(option(await quoteRenewal(t.db, w.ops.actor, { loanId })).interestToPayPaise).toBe(90_000n);
    } finally {
      await updateSetting(t.db, w.md.actor, 'servicing.renewal.oldLoanClosingRules', 'NOT_APPLY');
    }
  });

  it('SAME_SCHEME_LATEST_VERSION offers only the loan’s own scheme', async () => {
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(5) });
    await updateSetting(t.db, w.md.actor, 'servicing.renewal.scheme', 'SAME_SCHEME_LATEST_VERSION');
    try {
      expect((await quoteRenewal(t.db, w.ops.actor, { loanId })).schemes.map((s) => s.schemeId)).toEqual([w.scheme.schemeId]);
    } finally {
      await updateSetting(t.db, w.md.actor, 'servicing.renewal.scheme', 'ANY_ACTIVE');
    }
  });

  it('principal above the new scheme’s eligibility is repaid with the interest (never carried)', async () => {
    // ₹78,000 lent; a rate of ₹7,000 gives ₹73,500 → ₹4,500 of principal to repay.
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 7_800_000n, loanDate: daysAgo(2) });
    await approveRate(t.db, w, TODAY, 700_000n);
    try {
      const o = option(await quoteRenewal(t.db, w.ops.actor, { loanId }));
      expect([o.principalReductionPaise, o.carriedPrincipalPaise]).toEqual([450_000n, 7_350_000n]);
      // 2 days × ₹78 = ₹156 + ₹4,500.
      expect(o.requiredPaymentPaise).toBe(15_600n + 450_000n);
    } finally {
      await approveRate(t.db, w, TODAY, 750_000n);
    }
  });
});

describe('requestRenewal refusals with no default', () => {
  it('each unset renewal setting refuses with its own message; the quote says which', async () => {
    const t2 = await createTestDb();
    try {
      const w2 = await setupTopUpWorld(t2.db, { settings: false });
      await approveRate(t2.db, w2, TODAY, 750_000n);
      const { loanId } = await bookTestLoan(t2.db, w2, { amountPaise: 6_000_000n, loanDate: daysAgo(5) });
      const q = await quoteRenewal(t2.db, w2.ops.actor, { loanId });
      expect(q.schemes).toEqual([]);
      expect([q.oldLoanClosingRules, q.renewalDayInterest]).toEqual([null, null]);
      expect(q.explain.join(' ')).toContain('An MD must choose whether the renewal day is charged');
      // P-M17: the screen reads the unset settings from this list, not by matching the words.
      expect(q.notSet).toHaveLength(3);
      expect(q.notSet.every((l) => q.explain.includes(l))).toBe(true);
      const ask = () => requestRenewal(t2.db, w2.ops.actor, { loanId, schemeId: w2.scheme.schemeId, schemeVersion: 1, expectedRequiredPaymentPaise: '30000' });
      await expect(ask()).rejects.toThrow('An MD must choose whether the closing rules apply to the old loan on a renewal, in Settings.');
      await updateSetting(t2.db, w2.md.actor, 'servicing.renewal.oldLoanClosingRules', 'NOT_APPLY');
      await expect(ask()).rejects.toThrow('An MD must choose whether the renewal day is charged on the old loan only or on both loans, in Settings.');
      await updateSetting(t2.db, w2.md.actor, 'servicing.renewal.renewalDayInterest', 'OLD_LOAN_ONLY');
      await expect(ask()).rejects.toThrow('An MD must choose which schemes a renewal may use, in Settings.');
    } finally {
      await t2.drop();
    }
  });
});

describe('completeRenewal', () => {
  it('same-day renewal (nothing to pay): old loan CLOSED, a new sub-head on the same lot, linked, balanced; replay refused', async () => {
    const a = await approvedRenewal(0);
    expect(a.option.requiredPaymentPaise).toBe(0n);
    const [req] = await t.db.select().from(requests).where(eq(requests.id, a.requestId));
    expect(req!.status).toBe('COMPLETED');
    // Someone outside the branch cannot complete it; nobody can before approval (covered below).
    await expect(completeRenewal(t.db, { ...w.ops.actor, branchId: '00000000-0000-4000-8000-00000000ffff' }, { requestId: a.requestId, expectedPaymentPaise: '0', payment: null }))
      .rejects.toBeInstanceOf(NotFoundError);
    const before = calls.payment.length;
    const done = await completeRenewal(t.db, w.ops.actor, { requestId: a.requestId, expectedPaymentPaise: '0', payment: null });
    expect(calls.payment.length).toBe(before); // nothing to pay, no payment
    expect(calls.close.at(-1)).toMatchObject({ loanId: a.loanId, asOf: TODAY, reason: 'RENEWAL', closingRules: 'NOT_APPLY', paymentIds: [], requestId: a.requestId });
    expect(done.oldLoanId).toBe(a.loanId);
    expect(done.newSubHead).not.toBe(a.subHead);
    const [oldLoan] = await t.db.select().from(loans).where(eq(loans.id, a.loanId));
    const [newLoan] = await t.db.select().from(loans).where(eq(loans.id, done.newLoanId));
    expect(oldLoan!.status).toBe('CLOSED');
    expect(newLoan).toMatchObject({
      status: 'OPEN', subHead: done.newSubHead, renewedFromLoanId: a.loanId, goldLotId: a.lotId, principalPaise: 6_000_000n, loanDate: TODAY,
      schemeId: w.scheme.schemeId, schemeVersion: 1, source: 'NATIVE', appraisalId: null,
    });
    expect(newLoan!.agreementTemplateId).not.toBeNull();
    // Exactly one open loan on the lot.
    expect(await t.db.select({ id: loans.id }).from(loans).where(and(eq(loans.goldLotId, a.lotId), sql`${loans.status} <> 'CLOSED'`))).toEqual([{ id: done.newLoanId }]);
    // RENEWAL OUT before the CLOSURE on the old loan; RENEWAL IN starts the new one with the approved renewal-day rule.
    const oldEvents = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, a.loanId));
    expect(oldEvents.map((e) => e.kind)).toEqual(['DISBURSAL', 'RENEWAL', 'CLOSURE']);
    expect(oldEvents[1]!.payload).toMatchObject({ direction: 'OUT', otherLoanId: done.newLoanId, principalPaise: '6000000', renewalDayInterest: null });
    const newEvents = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, done.newLoanId));
    expect(newEvents).toMatchObject([{ seq: 1, kind: 'RENEWAL', principalPaise: 6_000_000n, payload: { direction: 'IN', otherLoanId: a.loanId, renewalDayInterest: 'BOTH_LOANS' } }]);
    // The new loan's figures come from the engine like any loan's: ₹60,000 principal, nothing due on its first day.
    const dues = servicingDues(newEvents, parseStoredSchemeConfig(TOPUP_SCHEME_CONFIG), TODAY);
    expect([dues.principalPaise, dues.interestDuePaise]).toEqual([6_000_000n, 0n]);
    // Lot re-pointed (Stage 4), today's rate pinned, the agreement in the outbox.
    expect(await t.db.select().from(goldLotChanges).where(eq(goldLotChanges.lotId, a.lotId))).toMatchObject([{ kind: 'RENEWAL_REPOINT', loanFromId: a.loanId, loanToId: done.newLoanId, requestId: a.requestId }]);
    expect(await t.db.select().from(loanGoldRates).where(eq(loanGoldRates.loanId, done.newLoanId))).toHaveLength(1);
    const jobs = await t.db.select().from(documentJobs).where(eq(documentJobs.loanId, done.newLoanId));
    expect(jobs).toMatchObject([{ kind: 'LOAN_AGREEMENT', sourceType: 'loan', sourceId: done.newLoanId }]);
    const doc = await renewalAgreementDocument(t.db, jobs[0]!);
    expect(doc).toMatchObject({ kind: 'LOAN_AGREEMENT', loanId: done.newLoanId, templateVersionId: newLoan!.agreementTemplateId, isDraft: false });
    expect(Buffer.from(doc.bytes.slice(0, 5)).toString()).toBe('%PDF-');
    // Ledger: the principal moves from the old loan to the new (same account), balanced.
    const [renewalTxn] = await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.kind, 'RENEWAL'), eq(ledgerTransactions.loanId, done.newLoanId)));
    expect(done.ledgerTransactionIds).toEqual([renewalTxn!.id]);
    const tb = await trialBalance(t.db, w.md.actor);
    expect(tb.debitPaise).toBe(tb.creditPaise);
    // Replay (double tap after the commit): refused; still one renewal.
    await expect(completeRenewal(t.db, w.ops.actor, { requestId: a.requestId, expectedPaymentPaise: '0', payment: null })).rejects.toBeInstanceOf(ConflictError);
    expect(await t.db.select().from(loans).where(eq(loans.renewedFromLoanId, a.loanId))).toHaveLength(1);
  });

  it('with interest due: pays exactly the requirement’s split through track A first (never capitalised); stale amount refused', async () => {
    const a = await approvedRenewal(25);
    await expect(completeRenewal(t.db, w.ops.actor, { requestId: a.requestId, expectedPaymentPaise: '149999', payment: { mode: 'CASH', reference: null, proofDocumentId: null } }))
      .rejects.toBeInstanceOf(ConflictError);
    await expect(completeRenewal(t.db, w.ops.actor, { requestId: a.requestId, expectedPaymentPaise: '150000', payment: null })).rejects.toBeInstanceOf(ValidationError);
    const done = await completeRenewal(t.db, w.ops.actor, { requestId: a.requestId, expectedPaymentPaise: '150000', payment: { mode: 'CASH', reference: null, proofDocumentId: null } });
    expect(calls.payment.at(-1)).toEqual({
      loanId: a.loanId, amountPaise: '150000', mode: 'CASH', reference: null, proofDocumentId: null, businessDate: TODAY, excessChoice: null,
      settlement: false, receivingAccountId: null, // NOT_APPLY: the old loan's ordinary dues (APPLY: the settlement's)
      expectedSplit: { interestPaise: '150000', penalPaise: '0', principalPaise: '0', feesPaise: '0', excessPaise: '0' },
    });
    expect((calls.close.at(-1) as { paymentIds: string[] }).paymentIds).toHaveLength(1);
    const [newLoan] = await t.db.select().from(loans).where(eq(loans.id, done.newLoanId));
    expect(newLoan!.principalPaise).toBe(6_000_000n); // the interest was paid, not added
  });

  it('two people completing the same renewal at once: one new loan', async () => {
    const a = await approvedRenewal(0);
    const go = () => completeRenewal(t.db, w.ops.actor, { requestId: a.requestId, expectedPaymentPaise: '0', payment: null });
    const out = await Promise.allSettled([go(), go()]);
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(await t.db.select().from(loans).where(eq(loans.renewedFromLoanId, a.loanId))).toHaveLength(1);
  });

  it('refuses a renewal that is not approved yet', async () => {
    const loan = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(0) });
    const o = option(await quoteRenewal(t.db, w.ops.actor, { loanId: loan.loanId }));
    const r = await requestRenewal(t.db, w.ops.actor, { loanId: loan.loanId, schemeId: o.schemeId, schemeVersion: o.schemeVersion, expectedRequiredPaymentPaise: '0' });
    await expect(completeRenewal(t.db, w.ops.actor, { requestId: r.requestId, expectedPaymentPaise: '0', payment: null })).rejects.toThrow('This renewal is not approved yet.');
    // One open servicing request per loan.
    await expect(requestRenewal(t.db, w.ops.actor, { loanId: loan.loanId, schemeId: o.schemeId, schemeVersion: o.schemeVersion, expectedRequiredPaymentPaise: '0' }))
      .rejects.toBeInstanceOf(ConflictError);
  });
});

describe('renewals due', () => {
  it('lists loans within servicing.renewalOfferDaysBeforeMaturity of maturity; the job raises one item per loan (idempotent)', async () => {
    // A 12-month loan booked 12 months − 3 days ago matures in 3 days (within the 7-day placeholder); one booked 30 days ago does not.
    const near = await bookTestLoan(t.db, w, { amountPaise: 3_000_000n, loanDate: daysAgo(362) });
    const far = await bookTestLoan(t.db, w, { amountPaise: 3_000_000n, loanDate: daysAgo(30) });
    const rows = await listRenewalsDue(t.db, w.ops.actor, { pageSize: 500 });
    expect(rows.find((r) => r.loanId === near.loanId)).toBeDefined();
    expect(rows.find((r) => r.loanId === far.loanId)).toBeUndefined();
    expect((await runRenewalsDue(t.db)).raised).toBeGreaterThanOrEqual(1);
    expect((await runRenewalsDue(t.db)).raised).toBe(0);
    const items = await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, near.loanId), eq(actionItems.kind, 'renewal.due')));
    expect(items).toMatchObject([{ assigneeRole: 'OPERATIONS', href: `/loans/${near.loanId}/renew`, dedupeKey: `renewal.due:${near.loanId}`, doneAt: null }]);
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, far.loanId), eq(actionItems.kind, 'renewal.due')))).toEqual([]);
  });

  // H: the kind is `renewal.topUpOffer` (the platform pattern and the DB check refuse a camelCase first segment such as
  // `topUp.offer`); the renewals-due job raises the offers, once per loan and month, for opted-in customers only.
  it('raises a top-up offer only for customers who opted in, from the renewals-due job, once per loan and month', async () => {
    const { raiseTopUpOffers } = await import('./topup');
    const optedOut = await bookTestLoan(t.db, w, { amountPaise: 3_000_000n, loanDate: daysAgo(3) });
    expect(await raiseTopUpOffers(t.db, TODAY)).toBe(0);
    await t.db.update(customers).set({ marketingOptIn: true, marketingOptInAt: new Date(), marketingOptInSource: 'COUNTER' }).where(eq(customers.id, w.customerId));
    await runRenewalsDue(t.db, new Date(`${TODAY}T03:00:00Z`));
    const offers = await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, optedOut.loanId), eq(actionItems.kind, 'renewal.topUpOffer')));
    expect(offers).toMatchObject([{ assigneeRole: 'OPERATIONS', href: `/loans/${optedOut.loanId}/top-up`, doneAt: null }]);
    expect(await raiseTopUpOffers(t.db, TODAY)).toBe(0);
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
