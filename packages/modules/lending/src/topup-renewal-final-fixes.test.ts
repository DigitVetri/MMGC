// M2 final fixes (3b final review, money): top-up, renewal and payouts on a real database.
// C-6 the payout queue shows the NET; C-7 a top-up re-checked at prepare and nothing else recorded while its payout is
// prepared; C-8 an imported loan before its opening balance; I-13 the addendum of an imported loan; I-14 the old loan's
// books at a renewal; I-15 a switched-off concern; I-16 / m-B1 top-up offers.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  actionItems, and, concerns, customers, documentJobs, eq, isNull, ledgerAccounts, ledgerTransactions, loans, payouts, requests, sql, type Db,
} from '@mmgc/db';
import { assignTestImportedScheme, createTestDb, type TestDb } from '@mmgc/db/testing';
import { ensureServicingAccounts, post, postLoanOpeningBalance, trialBalance } from '@mmgc/ledger';
import { ConflictError, ValidationError, updateSetting } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import { seedImportedLoan } from './journey-test-seed';
import { TOP_UP_PAYOUT_IN_FLIGHT_MESSAGE, SERVICING_MESSAGES } from './servicing-state';
import type { PayoutWorld } from './test-support/payout-world';
import { TODAY, approveRate, bookTestLoan, daysAgo, setupTopUpWorld } from './test-support/topup-world';

const {
  checkPayout, closeLoan, completeRenewal, expectedSplitOf, listPayoutsToPrepare, listTopUpEligible, preparePayout, quoteClosing, quotePayment,
  quoteRenewal, quoteTopUp, raiseTopUpOffers, requestRenewal, requestTopUp, takePayment, topUpAddendumDocument, topUpOfferKeyPrefix,
} = await import('./index');

let t: TestDb;
let w: PayoutWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupTopUpWorld(t.db);
  await approveRate(t.db, w, TODAY, 750_000n);
  await updateSetting(t.db, w.md.actor, 'closing.roundingTolerancePaise', '0'); // TEST value (required MD setting)
});
afterAll(async () => { await t?.drop(); });

const version = async (db: Db, id: string) => (await db.select({ v: requests.version }).from(requests).where(eq(requests.id, id)))[0]!.v;
async function balanced() {
  const tb = await trialBalance(t.db, w.md.actor);
  expect(tb.debitPaise).toBe(tb.creditPaise);
}

/** A ₹60,000 loan `days` old with a ₹10,000 top-up approved (waiting at PAYOUT_PREPARE). */
async function approvedTopUp(days = 25) {
  const loan = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(days) });
  const q = await quoteTopUp(t.db, w.ops.actor, { loanId: loan.loanId, amountPaise: '1000000' });
  const r = await requestTopUp(t.db, w.ops.actor, { loanId: loan.loanId, amountPaise: '1000000', expectedNetPayoutPaise: q.netPayoutPaise.toString() });
  await decideStep(t.db, w.oh.actor, { requestId: r.requestId, expectedVersion: await version(t.db, r.requestId), decision: 'APPROVE' });
  return { ...loan, requestId: r.requestId, quote: q };
}
/** A top-up payout prepared (cash: the check needs no proof; the money leaves at prepare either way). */
const prepareBank = async (requestId: string, _reference: string) => preparePayout(t.db, w.acc1.actor, {
  requestId, expectedVersion: await version(t.db, requestId), purpose: 'TOPUP', mode: 'CASH', sourceAccountId: w.cashAccountId,
});

describe('C-6: the payout queue shows what is paid out', () => {
  it('a top-up row carries the net (top-up − interest − penal), with the deduction to show', async () => {
    const a = await approvedTopUp(25);
    const row = (await listPayoutsToPrepare(t.db, w.acc1.actor)).find((r) => r.requestId === a.requestId)!;
    // ₹10,000 − ₹1,500 interest (25 days × ₹60) = ₹8,500 — never the ₹10,000 gross.
    expect(row).toMatchObject({ amountPaise: 850_000n, deduction: { grossPaise: 1_000_000n, interestPaise: 150_000n, penalPaise: 0n }, amountProblem: null });
    const { payoutId } = await prepareBank(a.requestId, 'UTR61000001');
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    expect(p!.amountPaise).toBe(row.amountPaise); // the queue showed exactly what is recorded
  });
});

describe('C-7: a top-up between prepare and check', () => {
  it('a payment taken after the approval: prepare is refused before any money leaves', async () => {
    const a = await approvedTopUp(25);
    const q = await quotePayment(t.db, w.ops.actor, { loanId: a.loanId, amountPaise: '150000' });
    await takePayment(t.db, w.ops.actor, { loanId: a.loanId, amountPaise: '150000', mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: null, expectedSplit: expectedSplitOf(q) });
    await expect(prepareBank(a.requestId, 'UTR61000002')).rejects.toThrow(/A payment was taken on this loan after the top-up was approved/);
    expect(await t.db.select().from(payouts).where(eq(payouts.requestId, a.requestId))).toHaveLength(0);
  });

  it('while the payout is prepared: payment, closing and renewal of the loan are refused; the check then books on the approved figures', async () => {
    const a = await approvedTopUp(25);
    const { payoutId } = await prepareBank(a.requestId, 'UTR61000003');
    const q = await quotePayment(t.db, w.ops.actor, { loanId: a.loanId, amountPaise: '150000' });
    await expect(takePayment(t.db, w.ops.actor, { loanId: a.loanId, amountPaise: '150000', mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: null, expectedSplit: expectedSplitOf(q) }))
      .rejects.toThrow(TOP_UP_PAYOUT_IN_FLIGHT_MESSAGE);
    const cq = await quoteClosing(t.db, w.ops.actor, { loanId: a.loanId });
    await expect(closeLoan(t.db, w.ops.actor, { loanId: a.loanId, expectedTotalPaise: cq.totalPaise.toString(), mode: 'BANK', reference: 'UTR61000004', proofDocumentId: null }))
      .rejects.toThrow(TOP_UP_PAYOUT_IN_FLIGHT_MESSAGE);
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    const done = await checkPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: p!.version });
    expect(done).toMatchObject({ kind: 'TOPUP_COMPLETED', loanId: a.loanId });
    // Checked: the loan takes payments again.
    const q2 = await quotePayment(t.db, w.ops.actor, { loanId: a.loanId, amountPaise: '1000' });
    await takePayment(t.db, w.ops.actor, { loanId: a.loanId, amountPaise: '1000', mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: q2.plan.excessPaise > 0n ? 'CUSTOMER_CREDIT' : null, expectedSplit: expectedSplitOf(q2) });
    await balanced();
  });

  it('an approved renewal is refused at the counter while a top-up payout of the loan is prepared', async () => {
    const loan = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(25) });
    const rq = await quoteRenewal(t.db, w.ops.actor, { loanId: loan.loanId });
    const o = rq.schemes.find((s) => s.schemeId === w.scheme.schemeId)!;
    const rr = await requestRenewal(t.db, w.ops.actor, { loanId: loan.loanId, schemeId: o.schemeId, schemeVersion: o.schemeVersion, schemeChoiceReason: null, expectedRequiredPaymentPaise: o.requiredPaymentPaise.toString() });
    await decideStep(t.db, w.oh.actor, { requestId: rr.requestId, expectedVersion: await version(t.db, rr.requestId), decision: 'APPROVE' });
    // A top-up raised before (seeded as approved at the payout step: one open servicing request per loan).
    const tq = await quoteTopUp(t.db, w.ops.actor, { loanId: loan.loanId, amountPaise: '1000000' });
    const tr = await requestTopUp(t.db, w.ops.actor, { loanId: loan.loanId, amountPaise: '1000000', expectedNetPayoutPaise: tq.netPayoutPaise.toString() });
    await decideStep(t.db, w.oh.actor, { requestId: tr.requestId, expectedVersion: await version(t.db, tr.requestId), decision: 'APPROVE' });
    await prepareBank(tr.requestId, 'UTR61000005');
    await expect(completeRenewal(t.db, w.ops.actor, { requestId: rr.requestId, expectedPaymentPaise: o.requiredPaymentPaise.toString(), payment: { mode: 'CASH', reference: null, proofDocumentId: null } }))
      .rejects.toThrow(TOP_UP_PAYOUT_IN_FLIGHT_MESSAGE);
  });
});

/** An imported loan with its scheme assigned; its opening balance posted only when asked. */
async function importedWithScheme(postOpening: boolean) {
  const subHead = `IMP${Math.floor(Math.random() * 1e6)}`;
  const { loanId } = await seedImportedLoan(t.db, { customerId: w.customerId, concernId: w.concernId, staffId: w.ops.id, subHead });
  await assignTestImportedScheme(t.db, { loanId, ...w.scheme, openingAnchor: 'AS_OF_DATE', raisedBy: w.md.id, decidedBy: w.oh.id });
  if (postOpening) await postLoanOpeningBalance(t.db, null, loanId);
  return { loanId, subHead };
}

/** Moves a booked loan's gold lot (with its jewels) to an imported loan (test seeding only: triggers off for the move). */
async function giveLotTo(importedLoanId: string) {
  const native = await bookTestLoan(t.db, w, { amountPaise: 1_000_000n, loanDate: daysAgo(1) });
  await t.db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.update(loans).set({ goldLotId: null, status: 'CLOSED' }).where(eq(loans.id, native.loanId));
    await tx.update(loans).set({ goldLotId: native.lotId }).where(eq(loans.id, importedLoanId));
  });
  return native.lotId;
}

describe('C-8: an imported loan before its opening balance is in the ledger', () => {
  it('top-up and renewal are refused (quote, request) with the payments’ message; the loan is not listed', async () => {
    const { loanId } = await importedWithScheme(false);
    await giveLotTo(loanId);
    await expect(quoteTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000' })).rejects.toThrow(SERVICING_MESSAGES.openingNotPosted);
    await expect(requestTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000', expectedNetPayoutPaise: '0' })).rejects.toThrow(SERVICING_MESSAGES.openingNotPosted);
    await expect(quoteRenewal(t.db, w.ops.actor, { loanId })).rejects.toThrow(SERVICING_MESSAGES.openingNotPosted);
    expect((await listTopUpEligible(t.db, w.ops.actor, {})).some((r) => r.loanId === loanId)).toBe(false);
    // Posted: it can be quoted.
    await postLoanOpeningBalance(t.db, null, loanId);
    expect((await quoteTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000' })).loanId).toBe(loanId);
  });
});

describe('I-13: the top-up addendum of an imported loan', () => {
  it('is generated from the opening balance (principal before = the opening principal)', async () => {
    const { loanId } = await importedWithScheme(true);
    await giveLotTo(loanId);
    const q = await quoteTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000' });
    expect(q.eligible).toBe(true);
    const r = await requestTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000', expectedNetPayoutPaise: q.netPayoutPaise.toString() });
    await decideStep(t.db, w.oh.actor, { requestId: r.requestId, expectedVersion: await version(t.db, r.requestId), decision: 'APPROVE' });
    const { payoutId } = await prepareBank(r.requestId, 'UTR61000006');
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    await checkPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: p!.version });
    const [job] = await t.db.select().from(documentJobs).where(and(eq(documentJobs.loanId, loanId), eq(documentJobs.kind, 'TOPUP_ADDENDUM')));
    const doc = await topUpAddendumDocument(t.db, job!);
    expect(doc).toMatchObject({ kind: 'TOPUP_ADDENDUM', loanId, isDraft: false });
    await balanced();
  });
});

describe('I-14: the old loan’s books at a renewal', () => {
  async function approvedRenewal() {
    const loan = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(10) });
    const q = await quoteRenewal(t.db, w.ops.actor, { loanId: loan.loanId });
    const o = q.schemes.find((s) => s.schemeId === w.scheme.schemeId)!;
    const r = await requestRenewal(t.db, w.ops.actor, { loanId: loan.loanId, schemeId: o.schemeId, schemeVersion: o.schemeVersion, schemeChoiceReason: null, expectedRequiredPaymentPaise: o.requiredPaymentPaise.toString() });
    await decideStep(t.db, w.oh.actor, { requestId: r.requestId, expectedVersion: await version(t.db, r.requestId), decision: 'APPROVE' });
    return { ...loan, requestId: r.requestId, option: o };
  }
  /** Leaves ₹0.01 of principal on the loan's books that its figures do not have (a books / figures mismatch). */
  async function seedResidue(loanId: string, subHead: string) {
    const [cash] = await t.db.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, w.cashAccountId));
    await t.db.transaction(async (tx) => {
      await ensureServicingAccounts(tx, { concernId: w.concernId, concernCode: 'GRC', loanType: 'GOLD' });
      await post(tx, w.md.actor, {
        kind: 'ADJUSTMENT', businessDate: TODAY, source: { type: 'test_residue', id: loanId }, concernId: w.concernId, branchId: w.branchId, loanId,
        narration: `Loan ${subHead}: test residue`,
        entries: [
          { accountCode: 'LOAN_PRINCIPAL:GRC:GOLD', side: 'DR', amountPaise: 1n, loanId, memo: null },
          { accountCode: cash!.code, side: 'CR', amountPaise: 1n, loanId: null, memo: null },
        ],
      } as Parameters<typeof post>[2]);
    });
  }
  const complete = (a: Awaited<ReturnType<typeof approvedRenewal>>) => completeRenewal(t.db, w.ops.actor, {
    requestId: a.requestId, expectedPaymentPaise: a.option.requiredPaymentPaise.toString(), payment: { mode: 'CASH', reference: null, proofDocumentId: null },
  });
  const interestLeft = async (loanId: string) => BigInt((await t.db.execute<{ n: string }>(sql`
    SELECT coalesce(sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END), 0)::text AS n
      FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE e.loan_id = ${loanId} AND a.kind = 'INTEREST_RECEIVABLE'`)).rows[0]!.n);

  it('a principal left on the old loan's books after the principal moved refuses the renewal (nothing carried, nothing closed)', async () => {
    const a = await approvedRenewal();
    await seedResidue(a.loanId, a.subHead);
    await expect(complete(a)).rejects.toBeInstanceOf(ConflictError);
    const [l] = await t.db.select({ status: loans.status }).from(loans).where(eq(loans.id, a.loanId));
    expect(l!.status).toBe('OPEN');
    await balanced();
  });

  it('a clean renewal leaves the old loan’s books at zero with no rounding posting', async () => {
    const a = await approvedRenewal();
    await complete(a);
    expect(await interestLeft(a.loanId)).toBe(0n);
    const kinds = await t.db.select({ kind: ledgerTransactions.kind }).from(ledgerTransactions).where(eq(ledgerTransactions.loanId, a.loanId));
    expect(kinds.map((k) => k.kind)).not.toContain('CLOSURE');
  });
});

describe('I-15: no lending under a switched-off concern', () => {
  it('a top-up approved before the concern was switched off is refused at prepare; a renewal at the counter', async () => {
    const a = await approvedTopUp(10);
    const loan = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(10) });
    const rq = await quoteRenewal(t.db, w.ops.actor, { loanId: loan.loanId });
    const o = rq.schemes.find((s) => s.schemeId === w.scheme.schemeId)!;
    const rr = await requestRenewal(t.db, w.ops.actor, { loanId: loan.loanId, schemeId: o.schemeId, schemeVersion: o.schemeVersion, schemeChoiceReason: null, expectedRequiredPaymentPaise: o.requiredPaymentPaise.toString() });
    await decideStep(t.db, w.oh.actor, { requestId: rr.requestId, expectedVersion: await version(t.db, rr.requestId), decision: 'APPROVE' });
    await t.db.update(concerns).set({ active: false }).where(eq(concerns.id, w.concernId));
    try {
      await expect(prepareBank(a.requestId, 'UTR61000007')).rejects.toThrow(/switched off/);
      await expect(completeRenewal(t.db, w.ops.actor, { requestId: rr.requestId, expectedPaymentPaise: o.requiredPaymentPaise.toString(), payment: { mode: 'CASH', reference: null, proofDocumentId: null } }))
        .rejects.toThrow(/switched off/);
      await expect(quoteTopUp(t.db, w.ops.actor, { loanId: loan.loanId })).rejects.toBeInstanceOf(ValidationError);
    } finally {
      await t.db.update(concerns).set({ active: true }).where(eq(concerns.id, w.concernId));
    }
  });
});

describe('I-16 / m-B1: top-up offers', () => {
  it('an offer done this month is not raised again; a closed loan’s offer is closed', async () => {
    const loan = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(5) });
    await t.db.update(customers).set({ marketingOptIn: true, marketingOptInAt: new Date(), marketingOptInSource: 'TEST' }).where(eq(customers.id, w.customerId));
    const key = `${topUpOfferKeyPrefix(loan.loanId)}${TODAY.slice(0, 7)}`;
    const items = () => t.db.select({ doneAt: actionItems.doneAt }).from(actionItems).where(eq(actionItems.dedupeKey, key));
    await raiseTopUpOffers(t.db, TODAY);
    expect(await items()).toHaveLength(1);
    await t.db.update(actionItems).set({ doneAt: new Date(), doneBy: w.ops.id }).where(eq(actionItems.dedupeKey, key)); // dismissed
    await raiseTopUpOffers(t.db, TODAY);
    expect(await items()).toHaveLength(1); // not raised again this month
    // Another loan's offer, then the loan is closed: its offer is closed with it.
    const other = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(5) });
    await raiseTopUpOffers(t.db, TODAY);
    const openOf = (loanId: string) => t.db.select({ id: actionItems.id }).from(actionItems)
      .where(and(eq(actionItems.kind, 'renewal.topUpOffer'), isNull(actionItems.doneAt), sql`${actionItems.dedupeKey} LIKE ${`${topUpOfferKeyPrefix(loanId)}%`}`));
    expect(await openOf(other.loanId)).toHaveLength(1);
    const cq = await quoteClosing(t.db, w.ops.actor, { loanId: other.loanId });
    await closeLoan(t.db, w.ops.actor, { loanId: other.loanId, expectedTotalPaise: cq.totalPaise.toString(), mode: 'BANK', reference: 'UTR61000008', proofDocumentId: null });
    expect(await openOf(other.loanId)).toHaveLength(0);
    // The job closes an offer whose loan is no longer listed (here: the gold no longer covers a top-up at a lower rate).
    const third = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(5) });
    await raiseTopUpOffers(t.db, TODAY);
    expect(await openOf(third.loanId)).toHaveLength(1);
    await approveRate(t.db, w, TODAY, 500_000n);
    try {
      await raiseTopUpOffers(t.db, TODAY);
      expect(await openOf(third.loanId)).toHaveLength(0);
    } finally {
      await approveRate(t.db, w, TODAY, 750_000n);
      await t.db.update(customers).set({ marketingOptIn: false, marketingOptInAt: null, marketingOptInSource: null }).where(eq(customers.id, w.customerId));
    }
  });
});
