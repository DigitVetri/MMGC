// Final review P-I2 / P-I3 (real DB): an approved request a service must carry out tells its raiser (workflow.toComplete,
// closed by the completing service); an approved request that can no longer be carried out is withdrawn (reason, audit,
// items closed) and a new one can be raised on the same loan; a withdrawn approval is refused by its service; a request
// already carried out cannot be withdrawn.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, auditLog, eq, requestHistory, requests } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { ConflictError, ForbiddenError, ValidationError } from '@mmgc/platform';
import { makeStaff } from '@mmgc/platform/testing';
import { decideStep, toCompleteItemKey } from '@mmgc/workflow';
import { completePartRelease, partReleaseView, requestPartRelease } from './part-release';
import { approvedBackdates, requestBackdatedPayment, requestPaymentReversal, reversePayment, takePayment } from './payments';
import { withdrawApprovedRequest } from './withdraw-approval';
import { bookedLoan, setupClosingWorld, type ClosingWorld } from './test-support/closing-world';
import { uploadedPartReleasePhoto } from './test-support/part-release-photo';
import { bookedLoan as paymentsLoan, confirmedPayment, setupPaymentsWorld, type PaymentsWorld } from './test-support/payments-world';

const version = async (db: TestDb['db'], id: string) => (await db.select({ v: requests.version }).from(requests).where(eq(requests.id, id)))[0]!.v;
const item = async (db: TestDb['db'], key: string) => (await db.select().from(actionItems).where(eq(actionItems.dedupeKey, key)))[0];

describe('part release: told when approved, withdrawn when stale, a new one raised', () => {
  let t: TestDb;
  let w: ClosingWorld;
  beforeAll(async () => {
    t = await createTestDb();
    w = await setupClosingWorld(t.db);
  });
  afterAll(async () => { await t?.drop(); });
  const approve = async (requestId: string) => decideStep(t.db, w.oh.actor, { requestId, expectedVersion: await version(t.db, requestId), decision: 'APPROVE' });

  it('P-I2: approval raises one "carry it out" item for the raiser (to the part-release screen); completing closes it', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    expect(await item(t.db, toCompleteItemKey(requestId))).toBeUndefined();
    await approve(requestId);
    expect(await item(t.db, toCompleteItemKey(requestId))).toMatchObject({
      kind: 'workflow.toComplete', assigneeStaffId: w.ops.id, doneAt: null, href: `/loans/${l.loanId}/part-release`,
    });
    const key = await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId);
    await completePartRelease(t.db, w.ops.actor, { requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: [key] });
    expect((await item(t.db, toCompleteItemKey(requestId)))!.doneAt).not.toBeNull();
    // Already carried out: cannot be withdrawn.
    await expect(withdrawApprovedRequest(t.db, w.ops.actor, { requestId, reason: 'Too late' })).rejects.toBeInstanceOf(ConflictError);
  });

  it('P-I3: withdraw (reason, audit, history, item closed) → completion refused → a new part release on the same loan', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    await approve(requestId);
    const key = await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId);
    // Someone who neither raised it nor may carry it out (Accounts) is refused; a reason is required.
    await expect(withdrawApprovedRequest(t.db, w.acc1.actor, { requestId, reason: 'Customer changed mind' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(withdrawApprovedRequest(t.db, w.ops.actor, { requestId, reason: ' ' })).rejects.toBeInstanceOf(ValidationError);
    // Another Operations person of the branch (holds partRelease.request) may withdraw it.
    const ops2 = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops Two' });
    expect(await withdrawApprovedRequest(t.db, ops2.actor, { requestId, reason: 'Rate fell; customer keeps one more jewel' })).toMatchObject({ requestId });
    const [r] = await t.db.select().from(requests).where(eq(requests.id, requestId));
    expect(r).toMatchObject({ status: 'COMPLETED', withdrawnBy: ops2.id, withdrawnReason: 'Rate fell; customer keeps one more jewel' });
    expect(r!.withdrawnAt).not.toBeNull();
    const hist = await t.db.select().from(requestHistory).where(eq(requestHistory.requestId, requestId));
    expect(hist.at(-1)).toMatchObject({ action: 'CANCELLED', fromStatus: 'COMPLETED', toStatus: 'COMPLETED', details: { withdrawnAfterApproval: true } });
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, requestId), eq(auditLog.action, 'request.approval_withdrawn')))).toHaveLength(1);
    expect((await item(t.db, toCompleteItemKey(requestId)))!.doneAt).not.toBeNull();
    // Twice: refused. The service refuses the withdrawn approval.
    await expect(withdrawApprovedRequest(t.db, w.ops.actor, { requestId, reason: 'Again please' })).rejects.toBeInstanceOf(ConflictError);
    await expect(completePartRelease(t.db, w.ops.actor, { requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: [key] }))
      .rejects.toThrow(/withdrawn/);
    // The page no longer shows it; a new part release (the ring this time) can be raised on the same loan.
    expect((await partReleaseView(t.db, w.ops.actor, l.loanId)).request).toBeNull();
    const again = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.ringId] });
    expect(again.requestId).not.toBe(requestId);
  });
});

describe('payments: a withdrawn back-date is no longer listed; reversal told and closed', () => {
  let t: TestDb;
  let w: PaymentsWorld;
  beforeAll(async () => {
    t = await createTestDb();
    w = await setupPaymentsWorld(t.db);
  });
  afterAll(async () => { await t?.drop(); });
  const approve = async (requestId: string, by: PaymentsWorld['md']) => decideStep(t.db, by.actor, { requestId, expectedVersion: await version(t.db, requestId), decision: 'APPROVE' });

  it('P-I3: a withdrawn back-dated payment leaves the list, its item closes, and posting it is refused', async () => {
    const { loanId } = await paymentsLoan(t.db, w, { daysAgo: 40 });
    const date = addDays(todayIST(), -2);
    const req = await requestBackdatedPayment(t.db, w.ops.actor, { loanId, businessDate: date, amountPaise: '100000', mode: 'CASH', reason: 'Paid at the camp' });
    await approve(req.requestId, w.oh);
    expect((await approvedBackdates(t.db, w.ops.actor, loanId)).map((b) => b.requestId)).toEqual([req.requestId]);
    // The back-date has its own item; no second "carry it out" item.
    expect(await item(t.db, toCompleteItemKey(req.requestId))).toBeUndefined();
    await withdrawApprovedRequest(t.db, w.ops.actor, { requestId: req.requestId, reason: 'Wrong date; raising again' });
    expect(await approvedBackdates(t.db, w.ops.actor, loanId)).toEqual([]);
    expect((await item(t.db, `payments.backdateApproved:${req.requestId}`))!.doneAt).not.toBeNull();
    const input = await confirmedPayment(t.db, w, w.ops.actor, loanId, 100_000n, { businessDate: date, backdateRequestId: req.requestId });
    await expect(takePayment(t.db, w.ops.actor, input)).rejects.toThrow(/withdrawn/);
  });

  it('P-I2: an approved reversal tells its raiser (link to the receipt); reversing closes the item', async () => {
    const { loanId } = await paymentsLoan(t.db, w, { daysAgo: 45 });
    const p = await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 200_000n));
    const req = await requestPaymentReversal(t.db, w.acc1.actor, { paymentId: p.paymentId, reason: 'Wrong loan' });
    await approve(req.requestId, w.md);
    expect(await item(t.db, toCompleteItemKey(req.requestId))).toMatchObject({ assigneeStaffId: w.acc1.id, href: `/payments/${p.paymentId}`, doneAt: null });
    await reversePayment(t.db, w.acc1.actor, { requestId: req.requestId });
    expect((await item(t.db, toCompleteItemKey(req.requestId)))!.doneAt).not.toBeNull();
  });
});
