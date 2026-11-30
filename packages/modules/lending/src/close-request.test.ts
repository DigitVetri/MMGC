import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, appraisals, approvals, auditLog, eq, payouts, requests } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ForbiddenError, TwoPersonViolation } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { cancelPayout, closeGoldLoanRequest, preparePayout } from './index';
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
  it('a prepared payout is refused in plain words; once it is cancelled the request can be closed', async () => {
    const r = await approvedAtPayout();
    const { payoutId } = await preparePayout(t.db, w.acc1.actor, {
      requestId: r.requestId, expectedVersion: r.version, purpose: 'LOAN_DISBURSAL', mode: 'CASH', sourceAccountId: w.cashAccountId,
    });
    const atCheck = await requestOf(r.requestId);
    await expect(closeGoldLoanRequest(t.db, w.oh.actor, input(r, atCheck.version))).rejects.toThrow('Cancel the prepared payout on the Payouts screen first.');
    expect([(await requestOf(r.requestId)).status, await statusOf(r.appraisalId)]).toEqual(['PENDING', 'USED']);
    const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
    await cancelPayout(t.db, w.acc2.actor, { payoutId, expectedVersion: p!.version, reason: 'Customer walked away' });
    await closeGoldLoanRequest(t.db, w.oh.actor, input(r, (await requestOf(r.requestId)).version));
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
