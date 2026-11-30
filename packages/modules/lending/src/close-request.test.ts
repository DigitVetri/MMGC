import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, appraisals, approvals, auditLog, createDb, eq, payouts, requests, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ForbiddenError, TwoPersonViolation } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { cancelGoldLoanRequest, cancelPayout, closeGoldLoanRequest, preparePayout } from './index';
import { goldLoanAtPayout, setupPayoutWorld, type PayoutWorld } from './test-support/payout-world';

// Product owner, 30 Nov (Q1): an OH or MD who did not raise it closes an approved gold-loan request before its payout
// (the customer walked away, the rate expired, …); its appraisal is freed in the same transaction. A prepared payout
// must be cancelled first.
let t: TestDb;
let w: PayoutWorld;
let oh2: TestStaff;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPayoutWorld(t.db);
  oh2 = await makeStaff(t.db, { roles: ['OH'], name: 'OH Two' });
});
afterAll(async () => { await t.drop(); });

/** A request waiting at PAYOUT_PREPARE whose checks were approved (as the chain leaves it). */
async function approvedAtPayout(raisedBy?: string) {
  const r = await goldLoanAtPayout(t.db, w, raisedBy ? { raisedBy } : {});
  const raiser = raisedBy ?? w.ops.id;
  await t.db.insert(approvals).values([
    { requestId: r.requestId, round: 1, stepCode: 'APPRAISER_CHECK', stepKind: 'CHECK', decision: 'APPROVED', decidedBy: oh2.id, raiserStaffId: raiser },
    { requestId: r.requestId, round: 1, stepCode: 'OH_APPROVAL', stepKind: 'APPROVE', decision: 'APPROVED', decidedBy: w.md.id, raiserStaffId: raiser },
  ]);
  return r;
}
const statusOf = async (id: string) => (await t.db.select({ s: appraisals.status }).from(appraisals).where(eq(appraisals.id, id)))[0]!.s;
const requestOf = async (id: string) => (await t.db.select().from(requests).where(eq(requests.id, id)))[0]!;
const input = (r: { requestId: string }, version: number) => ({ requestId: r.requestId, expectedVersion: version, reason: 'Customer walked away' });

describe('closeGoldLoanRequest', () => {
  it('the walk-away: an OH closes the request at its payout step; the appraisal is freed (audited), both at once', async () => {
    const r = await approvedAtPayout();
    await closeGoldLoanRequest(t.db, w.oh.actor, input(r, r.version));
    expect(await requestOf(r.requestId)).toMatchObject({ status: 'CANCELLED', currentStep: null });
    expect(await statusOf(r.appraisalId)).toBe('COMPLETED');
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'appraisal.freed'), eq(auditLog.entityId, r.appraisalId)))).toHaveLength(1);
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'request.closed'), eq(auditLog.entityId, r.requestId)))).toHaveLength(1);
  });
  it('an MD may close too; never the raiser, never Operations or Accounts', async () => {
    const ownByOh = await approvedAtPayout(w.oh.id);
    await expect(closeGoldLoanRequest(t.db, w.oh.actor, input(ownByOh, ownByOh.version))).rejects.toBeInstanceOf(TwoPersonViolation);
    await expect(closeGoldLoanRequest(t.db, w.ops.actor, input(ownByOh, ownByOh.version))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(closeGoldLoanRequest(t.db, w.acc1.actor, input(ownByOh, ownByOh.version))).rejects.toBeInstanceOf(ForbiddenError);
    expect(await statusOf(ownByOh.appraisalId)).toBe('USED');
    await closeGoldLoanRequest(t.db, w.md.actor, input(ownByOh, ownByOh.version));
    expect([(await requestOf(ownByOh.requestId)).status, await statusOf(ownByOh.appraisalId)]).toEqual(['CANCELLED', 'COMPLETED']);
  });
  it('a prepared payout is refused in plain words; once it is cancelled (a new round, nothing approved in it — N1) the raiser cancels the request instead', async () => {
    const r = await approvedAtPayout();
    const { payoutId } = await preparePayout(t.db, w.acc1.actor, {
      requestId: r.requestId, expectedVersion: r.version, purpose: 'LOAN_DISBURSAL', mode: 'CASH', sourceAccountId: w.cashAccountId,
    });
    const atCheck = await requestOf(r.requestId);
    await expect(closeGoldLoanRequest(t.db, w.oh.actor, input(r, atCheck.version))).rejects.toThrow('Cancel the prepared payout on the Payouts screen first.');
    expect([(await requestOf(r.requestId)).status, await statusOf(r.appraisalId)]).toEqual(['PENDING', 'USED']);
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    await cancelPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: p!.version, reason: 'Customer walked away' });
    await expect(closeGoldLoanRequest(t.db, w.oh.actor, input(r, (await requestOf(r.requestId)).version))).rejects.toThrow(/approved in this round/);
    await cancelGoldLoanRequest(t.db, w.ops.actor, input(r, (await requestOf(r.requestId)).version));
    expect([(await requestOf(r.requestId)).status, await statusOf(r.appraisalId)]).toEqual(['CANCELLED', 'COMPLETED']);
  });
  it('closing and freeing are one transaction (a failure after both leaves neither)', async () => {
    const r = await approvedAtPayout();
    await expect(t.db.transaction(async (tx) => {
      await closeGoldLoanRequest(tx, w.oh.actor, input(r, r.version));
      throw new Error('fails after the close');
    })).rejects.toThrow('fails after');
    expect([(await requestOf(r.requestId)).status, await statusOf(r.appraisalId)]).toEqual(['PENDING', 'USED']);
  });
});

describe('m1 lock order: close and cancel never wait on the appraisal while holding the audit-chain lock', () => {
  const AUDIT_CHAIN_LOCK = 727360001;
  /** Runs `act` while another connection holds the appraisal row; reports whether the audit-chain lock was free meanwhile. */
  async function auditLockFreeWhileWaiting(appraisalId: string, act: () => Promise<unknown>): Promise<boolean> {
    const blocker = createDb(t.url, { max: 1 });
    const probe = createDb(t.url, { max: 1 });
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => { locked = r; });
    const blocking = blocker.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM appraisals WHERE id = ${appraisalId} FOR UPDATE`);
      locked();
      await held;
    });
    try {
      await isLocked;
      const running = act();
      await new Promise((r) => setTimeout(r, 400)); // the action is now waiting for the appraisal row
      const got = await probe.db.execute(sql`SELECT pg_try_advisory_lock(${AUDIT_CHAIN_LOCK}) AS ok`);
      const free = (got.rows[0] as { ok: boolean }).ok;
      if (free) await probe.db.execute(sql`SELECT pg_advisory_unlock(${AUDIT_CHAIN_LOCK})`);
      release();
      await blocking;
      await running;
      return free;
    } finally {
      release();
      await blocker.pool.end();
      await probe.pool.end();
    }
  }
  it('close: the request and appraisal rows are locked before any audit row', async () => {
    const r = await approvedAtPayout();
    const v = (await requestOf(r.requestId)).version;
    expect(await auditLockFreeWhileWaiting(r.appraisalId, () => closeGoldLoanRequest(t.db, w.oh.actor, input(r, v)))).toBe(true);
    expect([(await requestOf(r.requestId)).status, await statusOf(r.appraisalId)]).toEqual(['CANCELLED', 'COMPLETED']);
  });
  it('cancel (the raiser, nothing approved): the same order', async () => {
    const r = await goldLoanAtPayout(t.db, w);
    const v = (await requestOf(r.requestId)).version;
    expect(await auditLockFreeWhileWaiting(r.appraisalId, () => cancelGoldLoanRequest(t.db, w.ops.actor, input(r, v)))).toBe(true);
    expect([(await requestOf(r.requestId)).status, await statusOf(r.appraisalId)]).toEqual(['CANCELLED', 'COMPLETED']);
  });
});
