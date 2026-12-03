// Track B: top-up against the database — quote (worked example), the eligible list moving with the gold rate, the
// request's refusals, and the payout check booking the TOP_UP once (replay, rate drop, ledger = engine).
// H (3b integration): A's real postInterestRecognition posts the difference.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, documentJobs, eq, ledgerEntries, ledgerTransactions, loanEvents, payouts, requests, settings, staff, type Db } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { servicingDues, parseStoredSchemeConfig, topUpPayloadSchema } from '@mmgc/domain';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@mmgc/platform';
import { makeStaff, seedBranch } from '@mmgc/platform/testing';
import { decideStep } from '@mmgc/workflow';
import type { PayoutWorld } from './test-support/payout-world';
import { TODAY, TOPUP_SCHEME_CONFIG, approveRate, bookTestLoan, daysAgo, setupTopUpWorld } from './test-support/topup-world';

const { checkPayout, listTopUpEligible, preparePayout, quoteTopUp, requestTopUp, resubmitTopUp, topUpAddendumDocument } = await import('./index');
const { trialBalance } = await import('@mmgc/ledger');

let t: TestDb;
let w: PayoutWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupTopUpWorld(t.db);
  // Today's approved rate: ₹7,500 a gram (yesterday's world rate is ₹7,000).
  await approveRate(t.db, w, TODAY, 750_000n);
});
afterAll(async () => { await t.drop(); });

const version = async (db: Db, id: string) => (await db.select({ v: requests.version }).from(requests).where(eq(requests.id, id)))[0]!.v;

describe('quoteTopUp', () => {
  it('worked example: ₹60,000 lent 25 days ago on 14 g of 916 — eligible ₹78,750, largest top-up ₹18,750, ₹10,000 pays out ₹8,500', async () => {
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(25) });
    const q = await quoteTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000' });
    // Value: 14 g × ₹7,500 = ₹1,05,000. Eligible: min(14 g × ₹10,000 = ₹1,40,000, ₹1,05,000 × 75 % = ₹78,750) = ₹78,750.
    expect(q.rateDate).toBe(TODAY);
    expect(q.eligibleTotalPaise).toBe(7_875_000n);
    // Largest top-up: ₹78,750 − ₹60,000 = ₹18,750.
    expect(q.maxTopUpPaise).toBe(1_875_000n);
    // Interest: ₹60,000 × 3 % ÷ 30 = ₹60 a day × 25 days (loan day charged, as-of day not) = ₹1,500; nothing overdue yet.
    expect([q.settleInterestPaise, q.settlePenalPaise]).toEqual([150_000n, 0n]);
    // Payout: ₹10,000 − ₹1,500 = ₹8,500. New principal ₹70,000; LTV ₹70,000 ÷ ₹1,05,000 = 66.67 %.
    expect([q.topUpPaise, q.netPayoutPaise, q.newPrincipalPaise, q.ltvAfterBps]).toEqual([1_000_000n, 850_000n, 7_000_000n, 6667]);
    expect(q.eligible).toBe(true);
    expect(q.rules).toEqual({ tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' });
    expect(q.explain.join('\n')).toContain('Largest top-up');
    // The dues are the engine's (one derivation).
    const events = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, loanId));
    const dues = servicingDues(events, parseStoredSchemeConfig(TOPUP_SCHEME_CONFIG), TODAY);
    expect(dues.interestDuePaise).toBe(q.settleInterestPaise);
  });

  it('refuses above the largest top-up and when the payout would not cover the dues (engine reasons)', async () => {
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(25) });
    expect((await quoteTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1875001' })).reasons).toEqual(['ABOVE_MAXIMUM']);
    expect((await quoteTopUp(t.db, w.ops.actor, { loanId, amountPaise: '150000' })).reasons).toEqual(['DUES_NOT_COVERED']);
  });

  it('a loan of another branch is not found (P-I11: a real B2 staff row); Accounts may not top up; nothing raised', async () => {
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(5) });
    const b2 = await seedBranch(t.db, 'B2');
    const s = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops B2 top-up' });
    await t.db.update(staff).set({ branchId: b2.id }).where(eq(staff.id, s.id));
    const other = { ...s.actor, branchId: b2.id };
    await expect(quoteTopUp(t.db, other, { loanId })).rejects.toBeInstanceOf(NotFoundError);
    await expect(requestTopUp(t.db, other, { loanId, amountPaise: '1000000', expectedNetPayoutPaise: '850000' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(quoteTopUp(t.db, w.acc1.actor, { loanId })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requestTopUp(t.db, w.acc1.actor, { loanId, amountPaise: '1000000', expectedNetPayoutPaise: '850000' })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await t.db.select().from(requests).where(and(eq(requests.loanId, loanId), eq(requests.type, 'LOAN_TOPUP')))).toEqual([]);
    expect((await listTopUpEligible(t.db, other, {})).some((r) => r.loanId === loanId)).toBe(false);
  });
});

describe('listTopUpEligible', () => {
  it('rises with the gold rate: a loan appears once the latest approved rate gives it room (≥ servicing.topUpListMinPaise)', async () => {
    // ₹73,000 on 14 g: at ₹7,500 the room is ₹78,750 − ₹73,000 = ₹5,750 (listed); at a lower rate it is not.
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 7_300_000n, loanDate: daysAgo(3) });
    const listed = await listTopUpEligible(t.db, w.ops.actor, { pageSize: 500 });
    expect(listed.find((r) => r.loanId === loanId)?.maxTopUpPaise).toBe(575_000n);
    // A later approval of today at ₹7,000: ₹98,000 × 75 % = ₹73,500 → room ₹500, under the ₹1,000 list minimum.
    await approveRate(t.db, w, TODAY, 700_000n);
    expect((await listTopUpEligible(t.db, w.ops.actor, { pageSize: 500 })).find((r) => r.loanId === loanId)).toBeUndefined();
    await approveRate(t.db, w, TODAY, 750_000n);
    const again = await listTopUpEligible(t.db, w.ops.actor, { pageSize: 500 });
    expect(again.find((r) => r.loanId === loanId)?.maxTopUpPaise).toBe(575_000n);
    // Largest first.
    expect(again.map((r) => r.maxTopUpPaise)).toEqual([...again.map((r) => r.maxTopUpPaise)].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0)));
  });
});

describe('requestTopUp', () => {
  it('raises LOAN_TOPUP with the engine figures, once per loan; refuses stale figures', async () => {
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(25) });
    await expect(requestTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000', expectedNetPayoutPaise: '851000' })).rejects.toBeInstanceOf(ConflictError);
    const r = await requestTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000', expectedNetPayoutPaise: '850000' });
    const [row] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
    expect(row).toMatchObject({ type: 'LOAN_TOPUP', loanId, amountPaise: 1_000_000n, status: 'PENDING', currentStep: 'OH_APPROVAL' });
    expect(row!.data).toMatchObject({
      loanId, amountPaise: '1000000', settleInterestPaise: '150000', settlePenalPaise: '0', netPayoutPaise: '850000', newPrincipalPaise: '7000000',
      maxTopUpPaise: '1875000', eligibleTotalPaise: '7875000', ltvAfterBps: 6667, rules: { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' }, asOf: TODAY,
    });
    await expect(requestTopUp(t.db, w.ops.actor, { loanId, amountPaise: '500000', expectedNetPayoutPaise: '350000' })).rejects.toBeInstanceOf(ConflictError);
  });

  it('two people raising a top-up on one loan at the same moment: exactly one request', async () => {
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(25) });
    const ask = () => requestTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000', expectedNetPayoutPaise: '850000' });
    const out = await Promise.allSettled([ask(), ask()]);
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(await t.db.select().from(requests).where(and(eq(requests.loanId, loanId), eq(requests.type, 'LOAN_TOPUP')))).toHaveLength(1);
  });

  it('a returned top-up is sent again by its raiser with a new amount, re-quoted', async () => {
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(25) });
    const r = await requestTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000', expectedNetPayoutPaise: '850000' });
    await decideStep(t.db, w.oh.actor, { requestId: r.requestId, expectedVersion: await version(t.db, r.requestId), decision: 'RETURN', reason: 'Lower it please' });
    await resubmitTopUp(t.db, w.ops.actor, { requestId: r.requestId, expectedVersion: await version(t.db, r.requestId), amountPaise: '500000', expectedNetPayoutPaise: '350000' });
    const [row] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
    expect(row).toMatchObject({ status: 'PENDING', amountPaise: 500_000n, round: 2 });
    expect((row!.data as { netPayoutPaise: string }).netPayoutPaise).toBe('350000');
  });
});

describe('requestTopUp refusals with no default', () => {
  it('servicing.topUp unset → the setting’s own message; no FINAL addendum → refused (decision Q4 pattern)', async () => {
    const t2 = await createTestDb();
    try {
      const w2 = await setupTopUpWorld(t2.db, { settings: false, addendum: false });
      await approveRate(t2.db, w2, TODAY, 750_000n);
      const { loanId } = await bookTestLoan(t2.db, w2, { amountPaise: 6_000_000n, loanDate: daysAgo(25) });
      const q = await quoteTopUp(t2.db, w2.ops.actor, { loanId, amountPaise: '1000000' });
      expect(q.rules).toBeNull();
      await expect(requestTopUp(t2.db, w2.ops.actor, { loanId, amountPaise: '1000000', expectedNetPayoutPaise: '850000' }))
        .rejects.toThrow('An MD must set the top-up tenure and minimum-days rules in Settings.');
      await t2.db.insert(settings).values({ key: 'servicing.topUp', version: 1, value: { tenure: 'RESTART_FROM_TOPUP', minimumDaysOnTopUp: 'APPLY' }, createdBy: w2.md.id });
      await expect(requestTopUp(t2.db, w2.ops.actor, { loanId, amountPaise: '1000000', expectedNetPayoutPaise: '850000' }))
        .rejects.toThrow(/final top-up addendum/);
    } finally {
      await t2.drop();
    }
  });
});

describe('completeTopUp (through checkPayout)', () => {
  async function approvedTopUp(loanDays: number) {
    const loan = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(loanDays) });
    const q = await quoteTopUp(t.db, w.ops.actor, { loanId: loan.loanId, amountPaise: '1000000' });
    const r = await requestTopUp(t.db, w.ops.actor, { loanId: loan.loanId, amountPaise: '1000000', expectedNetPayoutPaise: q.netPayoutPaise.toString() });
    await decideStep(t.db, w.oh.actor, { requestId: r.requestId, expectedVersion: await version(t.db, r.requestId), decision: 'APPROVE' });
    const { payoutId } = await preparePayout(t.db, w.acc1.actor, {
      requestId: r.requestId, expectedVersion: await version(t.db, r.requestId), purpose: 'TOPUP', mode: 'CASH', sourceAccountId: w.cashAccountId,
    });
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    return { ...loan, requestId: r.requestId, payoutId, payout: p!, quote: q };
  }

  it('pays out the net, books TOP_UP once (replay refused), posts balanced, and the loan follows the engine', async () => {
    const a = await approvedTopUp(25);
    expect(a.payout).toMatchObject({ amountPaise: 850_000n, loanId: a.loanId, purpose: 'TOPUP' });
    const done = await checkPayout(t.db, w.acc2.actor, { payoutId: a.payoutId, expectedVersion: a.payout.version });
    expect(done).toMatchObject({ kind: 'TOPUP_COMPLETED', loanId: a.loanId, subHead: a.subHead });
    // Replay (double tap / retry): refused, nothing booked twice.
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: a.payoutId, expectedVersion: a.payout.version })).rejects.toBeInstanceOf(ConflictError); // P-M25
    const tops = await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, a.loanId), eq(loanEvents.kind, 'TOP_UP')));
    expect(tops).toHaveLength(1);
    const payload = topUpPayloadSchema.parse(tops[0]!.payload);
    expect(payload).toMatchObject({ requestId: a.requestId, amountPaise: '1000000', settled: { interestPaise: '150000', penalPaise: '0' }, netPayoutPaise: '850000' });
    expect(tops[0]).toMatchObject({ principalPaise: 1_000_000n, interestPaise: 150_000n, eventDate: TODAY });
    const [req] = await t.db.select().from(requests).where(eq(requests.id, a.requestId));
    expect(req!.status).toBe('COMPLETED');
    // Ledger: TOPUP DR principal ₹10,000 / CR cash ₹8,500 + interest receivable ₹1,500, after recognising the ₹1,500.
    const txns = await t.db.select().from(ledgerTransactions).where(eq(ledgerTransactions.loanId, a.loanId));
    expect(txns.map((x) => x.kind).sort()).toEqual(['DISBURSAL', 'INTEREST_CHARGE', 'TOPUP']);
    const tb = await trialBalance(t.db, w.md.actor);
    expect(tb.debitPaise).toBe(tb.creditPaise);
    // Subledger = engine: principal ₹70,000; the interest receivable holds what the engine says is still due.
    const events = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, a.loanId));
    const dues = servicingDues(events, parseStoredSchemeConfig(TOPUP_SCHEME_CONFIG), TODAY);
    expect(dues.principalPaise).toBe(7_000_000n);
    const lines = await t.db.select().from(ledgerEntries).where(eq(ledgerEntries.loanId, a.loanId));
    const net = (pred: (code: string) => boolean, accountIds: Map<string, string>) =>
      lines.filter((l) => pred(accountIds.get(l.accountId)!)).reduce((s, l) => s + (l.side === 'DR' ? l.amountPaise : -l.amountPaise), 0n);
    const { ledgerAccounts } = await import('@mmgc/db');
    const accounts = new Map((await t.db.select({ id: ledgerAccounts.id, code: ledgerAccounts.code }).from(ledgerAccounts)).map((x) => [x.id, x.code]));
    expect(net((c) => c.startsWith('LOAN_PRINCIPAL:'), accounts)).toBe(dues.principalPaise);
    // Recognised ₹1,500, then taken by the top-up: nothing left, as the engine (the as-of day is not charged).
    expect([net((c) => c.startsWith('INTEREST_RECEIVABLE:'), accounts), dues.interestDuePaise]).toEqual([0n, 0n]);
    // The addendum waits in the outbox (generated after the commit).
    const jobs = await t.db.select().from(documentJobs).where(eq(documentJobs.loanId, a.loanId));
    expect(jobs).toMatchObject([{ kind: 'TOPUP_ADDENDUM', sourceType: 'loan_event', sourceId: tops[0]!.id }]);
    // A's runner renders it through B's generator: the FINAL addendum, principal ₹60,000 → ₹70,000.
    const doc = await topUpAddendumDocument(t.db, jobs[0]!);
    expect(doc).toMatchObject({ kind: 'TOPUP_ADDENDUM', loanId: a.loanId, isDraft: false, source: { type: 'loan_event', id: tops[0]!.id } });
    expect(Buffer.from(doc.bytes.slice(0, 5)).toString()).toBe('%PDF-');
  });

  it('two checkers at the same moment: the top-up is booked once', async () => {
    const a = await approvedTopUp(10);
    const check = () => checkPayout(t.db, w.acc2.actor, { payoutId: a.payoutId, expectedVersion: a.payout.version });
    const out = await Promise.allSettled([check(), check()]);
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, a.loanId), eq(loanEvents.kind, 'TOP_UP')))).toHaveLength(1);
  });

  it('refuses at the payout check when the gold rate fell below what the approval relied on (nothing booked)', async () => {
    const a = await approvedTopUp(25);
    // A later approval of today's rate at ₹5,000: ₹70,000 × 75 % = ₹52,500 < ₹70,000 after the top-up.
    await approveRate(t.db, w, TODAY, 500_000n);
    try {
      await expect(checkPayout(t.db, w.acc2.actor, { payoutId: a.payoutId, expectedVersion: a.payout.version })).rejects.toBeInstanceOf(ValidationError);
      expect(await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, a.loanId), eq(loanEvents.kind, 'TOP_UP')))).toHaveLength(0);
      const [p] = await t.db.select().from(payouts).where(eq(payouts.id, a.payoutId));
      expect(p!.status).toBe('PREPARED');
    } finally {
      await approveRate(t.db, w, TODAY, 750_000n);
    }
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
