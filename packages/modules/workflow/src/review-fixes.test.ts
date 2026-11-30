import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { actionItems, and, approvalChainVersions, approvals, createDb, eq, isNull, requestHistory, requests, staff } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { DEFAULT_GOLD_LOAN_CHAIN, type ChainDefinition } from '@mmgc/domain';
import { ForbiddenError, NotFoundError, StaleEditError, TwoPersonViolation, listAudit } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { addChainVersion } from './chains';
import { escalateOverdue } from './escalation';
import {
  completePayoutStep, decideStep, getRequest, listRequests, payoutStepEligibility, raiseRequest, reassignRequest, resubmitRequest,
} from './requests';
import { goldLoanData, goldLoanInput, makeAppraisal, makeCustomer, setApprovalLimit } from './test-helpers';

// Track C review fixes (c-review-fixes.md items 2–4, 7–9, 11, 13).
let t: TestDb;
let ops: TestStaff;
let valuer: TestStaff; // appraiser of record who also works in Accounts and as OH
let checker: TestStaff;
let checker2: TestStaff;
let oh: TestStaff;
let oh2: TestStaff;
let md: TestStaff;
let acc1: TestStaff;
let acc2: TestStaff;
let customer: { id: string; cid: string; branchId: string };

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  valuer = await makeStaff(t.db, { roles: ['APPRAISER', 'ACCOUNTS', 'OH'] });
  checker = await makeStaff(t.db, { roles: ['APPRAISER'] });
  checker2 = await makeStaff(t.db, { roles: ['APPRAISER'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  oh2 = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  await setApprovalLimit(t.db, md.id); // required, no default (test value)
  acc1 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  acc2 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  customer = await makeCustomer(t.db);
});
afterAll(async () => { await t.drop(); });

const raise = async (by: TestStaff = ops, amount = '10000000') => {
  const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
  return { ...(await raiseRequest(t.db, by.actor, goldLoanInput(customer.id, appraisalId, amount))), appraisalId };
};
const approve = (id: string, v: number, who: TestStaff, reason?: string) =>
  decideStep(t.db, who.actor, { requestId: id, expectedVersion: v, decision: 'APPROVE', reason });
const payout = (id: string, v: number, who: TestStaff, kind: 'PAYOUT_PREPARE' | 'PAYOUT_CHECK') =>
  t.db.transaction((tx) => completePayoutStep(tx, who.actor, { requestId: id, expectedVersion: v, kind }));
const openItems = (requestId: string) => t.db.select().from(actionItems).where(and(eq(actionItems.entityId, requestId), isNull(actionItems.doneAt)));

describe('2a: two decisions at once', () => {
  it('on separate connections exactly one wins; one approvals row and one APPROVED history row', async () => {
    const r = await raise();
    const a = createDb(t.url, { max: 1 });
    const b = createDb(t.url, { max: 1 });
    try {
      const results = await Promise.allSettled([
        decideStep(a.db, checker.actor, { requestId: r.requestId, expectedVersion: 1, decision: 'APPROVE' }),
        decideStep(b.db, checker2.actor, { requestId: r.requestId, expectedVersion: 1, decision: 'APPROVE' }),
      ]);
      expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      const failed = results.find((x) => x.status === 'rejected') as PromiseRejectedResult;
      expect(failed.reason).toBeInstanceOf(StaleEditError);
    } finally {
      await a.pool.end();
      await b.pool.end();
    }
    expect(await t.db.select().from(approvals).where(eq(approvals.requestId, r.requestId))).toHaveLength(1);
    const approved = await t.db.select().from(requestHistory).where(and(eq(requestHistory.requestId, r.requestId), eq(requestHistory.action, 'APPROVED')));
    expect(approved).toHaveLength(1);
  });
});

describe('2b: frozen chain version', () => {
  it('an open request continues on its version; a new request pins the new one', async () => {
    const before = await raise();
    const latest = (await t.db.select({ v: approvalChainVersions.version }).from(approvalChainVersions)).map((x) => x.v).reduce((m, v) => Math.max(m, v), 0);
    const noMd: ChainDefinition = {
      schemaVersion: 1,
      steps: DEFAULT_GOLD_LOAN_CHAIN.steps.filter((s) => s.code !== 'MD_APPROVAL').map((s) => (s.code === 'OH_APPROVAL' ? { ...s, when: null } : s)),
    };
    const { version } = await addChainVersion(t.db, md.actor, 'GOLD_LOAN', noMd, latest, 'No MD step');
    const after = await raise(ops, '30000000');
    const row = async (id: string) => (await t.db.select().from(requests).where(eq(requests.id, id)))[0]!;
    expect((await row(before.requestId)).chainVersion).toBe(latest);
    expect((await row(after.requestId)).chainVersion).toBe(version);
    // the old request still has its MD step (above the limit it would go to MD); the new one goes to OH above the limit
    await approve(after.requestId, 1, checker);
    expect((await row(after.requestId)).currentStep).toBe('OH_APPROVAL');
    expect((await getRequest(t.db, md.actor, before.requestId)).plannedSteps.map((s) => s.code)).toContain('MD_APPROVAL');
    // put the default back for the other tests
    await addChainVersion(t.db, md.actor, 'GOLD_LOAN', DEFAULT_GOLD_LOAN_CHAIN, version, 'Back to the default');
  });
});

describe('3: the appraiser of record never checks or approves, whatever the chain lists', () => {
  it('a request on chain version 1 (no APPRAISER_OF_RECORD) still refuses them in plain English', async () => {
    const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
    const [r] = await t.db.insert(requests).values({
      ref: `REQ9${randomUUID().replace(/\D/g, '').slice(0, 6)}`, type: 'GOLD_LOAN', chainVersion: 1, customerId: customer.id, branchId: customer.branchId,
      currentStep: 'APPRAISER_CHECK', assigneeRole: 'APPRAISER', stepStartedAt: new Date(), amountPaise: 10_000_000n, raisedBy: ops.id, appraisalId,
      data: goldLoanData(appraisalId, '10000000'),
    }).returning();
    await expect(approve(r!.id, 1, valuer)).rejects.toBeInstanceOf(TwoPersonViolation);
    await expect(approve(r!.id, 1, valuer)).rejects.toThrow(/appraise the gold/);
  });
});

describe('4: payout steps are done by people outside the approval', () => {
  const toPayout = async (by: TestStaff = ops) => {
    const r = await raise(by);
    await approve(r.requestId, 1, checker);
    await approve(r.requestId, 2, oh2);
    return r;
  };
  it('the appraiser of record may not prepare; an approver may not check; the raiser may not check', async () => {
    const r = await toPayout(oh);
    expect(await payoutStepEligibility(t.db, valuer.actor, r.requestId, 'PAYOUT_PREPARE')).toEqual({ allowed: false, reason: expect.stringMatching(/appraise/) });
    await expect(payout(r.requestId, 3, valuer, 'PAYOUT_PREPARE')).rejects.toBeInstanceOf(TwoPersonViolation);
    expect(await payoutStepEligibility(t.db, acc1.actor, r.requestId, 'PAYOUT_PREPARE')).toEqual({ allowed: true });
    expect(await payoutStepEligibility(t.db, acc1.actor, r.requestId, 'PAYOUT_CHECK')).toEqual({ allowed: false, reason: expect.any(String) });
    await payout(r.requestId, 3, acc1, 'PAYOUT_PREPARE');
    expect(await payoutStepEligibility(t.db, oh2.actor, r.requestId, 'PAYOUT_CHECK')).toEqual({ allowed: false, reason: expect.stringMatching(/OH approval/) });
    await expect(payout(r.requestId, 4, oh2, 'PAYOUT_CHECK')).rejects.toBeInstanceOf(TwoPersonViolation);
    await expect(payout(r.requestId, 4, oh, 'PAYOUT_CHECK')).rejects.toBeInstanceOf(TwoPersonViolation); // raiser
    expect(await payoutStepEligibility(t.db, ops.actor, r.requestId, 'PAYOUT_CHECK')).toEqual({ allowed: false, reason: expect.any(String) });
    await expect(payout(r.requestId, 4, acc2, 'PAYOUT_CHECK')).resolves.toMatchObject({ status: 'COMPLETED' });
  });
});

describe('7: the raiser and the appraiser of record cannot reassign', () => {
  it('refuses both; another OH may', async () => {
    const r = await raise(oh);
    const base = { requestId: r.requestId, expectedVersion: 1, toStaffId: checker.id, reason: 'On leave' };
    await expect(reassignRequest(t.db, oh.actor, base)).rejects.toBeInstanceOf(TwoPersonViolation);
    await expect(reassignRequest(t.db, valuer.actor, base)).rejects.toBeInstanceOf(TwoPersonViolation);
    expect((await getRequest(t.db, oh.actor, r.requestId)).can.reassign).toBe(false);
    expect((await getRequest(t.db, valuer.actor, r.requestId)).can.reassign).toBe(false);
    await expect(reassignRequest(t.db, oh2.actor, base)).resolves.toMatchObject({ version: 2 });
  });
});

describe('8: appraisal changes on resubmit are audited', () => {
  it('freeing the old appraisal and using the new one write audit rows', async () => {
    const r = await raise();
    await decideStep(t.db, checker.actor, { requestId: r.requestId, expectedVersion: 1, decision: 'RETURN', reason: 'Weigh again' });
    const fresh = await makeAppraisal(t.db, customer, valuer.id, 'COMPLETED');
    await resubmitRequest(t.db, ops.actor, { requestId: r.requestId, expectedVersion: 2, appraisalId: fresh, data: goldLoanData(fresh, '10000000') });
    const [oldA] = await listAudit(t.db, { entityType: 'appraisal', entityId: r.appraisalId });
    const [newA] = await listAudit(t.db, { entityType: 'appraisal', entityId: fresh });
    expect(oldA).toMatchObject({ action: 'appraisal.freed_by_request', before: { status: 'USED' }, after: { status: 'COMPLETED' } });
    expect(newA).toMatchObject({ action: 'appraisal.used_by_request', before: { status: 'COMPLETED' }, after: { status: 'USED' } });
  });
});

describe('9: escalation does not flicker the MD item while a row is busy', () => {
  it('a locked (skipped) row keeps the blocked item open', async () => {
    await t.db.update(requests).set({ status: 'CANCELLED', currentStep: null, closedAt: new Date() }).where(eq(requests.status, 'PENDING'));
    const r = await raise();
    const [row] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
    const late = new Date(row!.slaDueAt!.getTime() + 2.5 * 3_600_000);
    await escalateOverdue(t.db, late); // level 1, then level 2 blocked (org.roleDepartments not set)
    const blocked = () => t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'workflow.escalationBlocked'), isNull(actionItems.doneAt)));
    expect(await blocked()).toHaveLength(1);
    const other = createDb(t.url, { max: 1 });
    try {
      await other.db.transaction(async (tx) => {
        await tx.select().from(requests).where(eq(requests.id, r.requestId)).for('update');
        await escalateOverdue(t.db, late);
      });
    } finally {
      await other.pool.end();
    }
    expect(await blocked()).toHaveLength(1);
  });
});

describe('11: My-actions items go only to people who can act; RETURNED requests wait on their raiser', () => {
  it('the pending item reaches every appraiser except the appraiser of record (step code + label in params)', async () => {
    const r = await raise();
    const items = await openItems(r.requestId);
    const people = items.map((i) => i.assigneeStaffId).sort();
    expect(people).toEqual([checker.id, checker2.id].sort());
    expect(items.every((i) => i.assigneeRole === null && i.dedupeKey!.startsWith(`workflow.step:${r.requestId}:1:APPRAISER_CHECK`))).toBe(true);
    expect(items[0]!.params).toMatchObject({ step: 'APPRAISER_CHECK', stepName: 'Appraiser check' });
    // deciding closes them all
    await approve(r.requestId, 1, checker);
    const next = await openItems(r.requestId);
    expect(next.map((i) => i.assigneeStaffId).sort()).toEqual([oh.id, oh2.id].sort()); // the valuer is also OH but appraised it
  });
  it('waiting for me lists the raiser’s returned requests', async () => {
    const r = await raise();
    await decideStep(t.db, checker.actor, { requestId: r.requestId, expectedVersion: 1, decision: 'RETURN', reason: 'Photo missing' });
    const mine = await listRequests(t.db, ops.actor, { waitingOnMe: true, pageSize: 200 });
    expect(mine.rows.find((x) => x.id === r.requestId)?.status).toBe('RETURNED');
    expect((await listRequests(t.db, checker.actor, { waitingOnMe: true, pageSize: 200 })).rows.map((x) => x.id)).not.toContain(r.requestId);
  });
  it('with nobody else able to act, the item falls back to the role', async () => {
    const lone = await makeCustomer(t.db, 'B3');
    const b3ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
    // B3 has no appraiser at all: only a role item (APPRAISER, branch B3) can carry it
    await t.db.update(staff).set({ branchId: lone.branchId }).where(eq(staff.id, b3ops.id));
    const appraisalId = await makeAppraisal(t.db, lone, valuer.id);
    const r = await raiseRequest(t.db, { ...b3ops.actor, branchId: lone.branchId }, goldLoanInput(lone.id, appraisalId, '100000'));
    const items = await openItems(r.requestId);
    expect(items).toEqual([expect.objectContaining({ assigneeRole: 'APPRAISER', assigneeStaffId: null, branchId: lone.branchId, dedupeKey: `workflow.step:${r.requestId}:1:APPRAISER_CHECK` })]);
  });
});

describe('13: input checks and an optional approval note', () => {
  it('listRequests refuses a customer id that is not a uuid', async () => {
    await expect(listRequests(t.db, oh.actor, { customerId: 'CID0001' })).rejects.toBeInstanceOf(NotFoundError);
  });
  it('an approval may carry a note', async () => {
    const r = await raise();
    await approve(r.requestId, 1, checker, '  Purity re-tested on XRF  ');
    const [a] = await t.db.select().from(approvals).where(eq(approvals.requestId, r.requestId));
    expect(a!.reason).toBe('Purity re-tested on XRF');
    const d = await getRequest(t.db, oh.actor, r.requestId);
    expect(d.history.find((h) => h.action === 'APPROVED')?.reason).toBe('Purity re-tested on XRF');
  });
  it('forbidden stays forbidden', async () => {
    const r = await raise();
    await expect(reassignRequest(t.db, ops.actor, { requestId: r.requestId, expectedVersion: 1, toRole: 'APPRAISER', reason: 'x y z' })).rejects.toBeInstanceOf(ForbiddenError);
  });
});
