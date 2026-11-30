import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, appraisals, approvals, asc, auditLog, customerEvents, eq, isNull, requestHistory, requests, settings } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import {
  ConflictError, ForbiddenError, NotFoundError, SettingNotSetError, SettingUnreadableError, StaleEditError, TwoPersonViolation, ValidationError, listAudit,
} from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import {
  cancelRequest, closeRequest, completePayoutStep, decideStep, getRequest, listRequests, raiseRequest, reassignRequest, resubmitRequest,
} from './requests';
import { goldLoanInput, makeAppraisal, makeCustomer, makeStaffIn, setApprovalLimit } from './test-helpers';

let t: TestDb;
let ops: TestStaff;
let opsB2: TestStaff;
let valuer: TestStaff; // appraiser of record
let checker: TestStaff; // another appraiser
let checker2: TestStaff;
let oh: TestStaff;
let oh2: TestStaff;
let md: TestStaff;
let acc1: TestStaff;
let acc2: TestStaff;
let customer: { id: string; cid: string; branchId: string };

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Arun Ops' });
  opsB2 = await makeStaffIn(t.db, 'B2', ['OPERATIONS'], 'Bala Ops');
  valuer = await makeStaff(t.db, { roles: ['APPRAISER'], name: 'Valuer' });
  checker = await makeStaff(t.db, { roles: ['APPRAISER'], name: 'Checker' });
  checker2 = await makeStaff(t.db, { roles: ['APPRAISER'], name: 'Checker Two' });
  oh = await makeStaff(t.db, { roles: ['OH'], name: 'Gopal OH' });
  oh2 = await makeStaff(t.db, { roles: ['OH'], name: 'Second OH' });
  md = await makeStaff(t.db, { roles: ['MD'], name: 'Meena MD' });
  acc1 = await makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Lakshmi' });
  acc2 = await makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Ravi' });
  customer = await makeCustomer(t.db);
  await setApprovalLimit(t.db, md.id); // required, no default: every test world sets it explicitly
});
afterAll(async () => { await t.drop(); });

const raise = async (amount = '10000000', by: TestStaff = ops, cust = customer) => {
  const appraisalId = await makeAppraisal(t.db, cust, valuer.id);
  const r = await raiseRequest(t.db, by.actor, goldLoanInput(cust.id, appraisalId, amount));
  return { ...r, appraisalId };
};
const row = async (id: string) => (await t.db.select().from(requests).where(eq(requests.id, id)))[0]!;
const historyOf = async (id: string) =>
  (await t.db.select().from(requestHistory).where(eq(requestHistory.requestId, id)).orderBy(asc(requestHistory.seq))).map((h) => h.action);
const openItems = async (requestId: string) =>
  t.db.select().from(actionItems).where(and(eq(actionItems.entityId, requestId), isNull(actionItems.doneAt)));
const approve = (id: string, v: number, who: TestStaff) => decideStep(t.db, who.actor, { requestId: id, expectedVersion: v, decision: 'APPROVE' });
const payout = (id: string, v: number, who: TestStaff, kind: 'PAYOUT_PREPARE' | 'PAYOUT_CHECK') =>
  t.db.transaction((tx) => completePayoutStep(tx, who.actor, { requestId: id, expectedVersion: v, kind }));

describe('raiseRequest', () => {
  it('pins the current chain and waits at the first step with its deadline, item, history, event and audit', async () => {
    const before = Date.now();
    const r = await raise();
    expect(r).toMatchObject({ status: 'PENDING', currentStep: 'APPRAISER_CHECK', round: 1, version: 1 });
    expect(r.ref).toMatch(/^REQ\d{6}$/);
    const db = await row(r.requestId);
    expect(db.chainVersion).toBe(2);
    expect(db.assigneeRole).toBe('APPRAISER');
    expect(db.branchId).toBe(customer.branchId);
    expect(db.stepStartedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    // sla.hours.appraisalCheck = 4 (placeholder default)
    expect(db.slaDueAt!.getTime() - db.stepStartedAt!.getTime()).toBe(4 * 3_600_000);
    expect(await historyOf(r.requestId)).toEqual(['SUBMITTED']);
    // one item per appraiser who may check it — never the appraiser of record
    const items = await openItems(r.requestId);
    expect(items.map((i) => i.assigneeStaffId).sort()).toEqual([checker.id, checker2.id].sort());
    for (const item of items) {
      expect(item).toMatchObject({
        kind: 'workflow.stepPending', assigneeRole: null, branchId: customer.branchId, dedupeKey: `workflow.step:${r.requestId}:1:APPRAISER_CHECK:to:${item.assigneeStaffId}`,
        href: `/approvals?open=${r.requestId}`,
      });
      expect(item.params).toMatchObject({ ref: r.ref, step: 'APPRAISER_CHECK', stepName: 'Appraiser check' });
    }
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.entityId, r.requestId));
    expect(events.map((e) => e.kind)).toEqual(['REQUEST_RAISED']);
    const [a] = await listAudit(t.db, { entityType: 'request', entityId: r.requestId });
    expect(a?.action).toBe('request.raised');
  });
  it('validates the input and the data of the type', async () => {
    const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
    const good = goldLoanInput(customer.id, appraisalId, '100000');
    await expect(raiseRequest(t.db, ops.actor, { ...good, amountPaise: '200000' })).rejects.toBeInstanceOf(ValidationError);
    await expect(raiseRequest(t.db, ops.actor, { ...good, data: { ...good.data, schemeVersion: 0 } })).rejects.toBeInstanceOf(ValidationError);
    await expect(raiseRequest(t.db, ops.actor, { ...good, type: 'TOPUP' })).rejects.toBeInstanceOf(ValidationError);
    await expect(raiseRequest(t.db, ops.actor, { ...good, appraisalId: null })).rejects.toBeInstanceOf(ValidationError);
  });
  it('needs requests.raise in the customer’s branch', async () => {
    const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
    await expect(raiseRequest(t.db, checker.actor, goldLoanInput(customer.id, appraisalId, '100000'))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(raiseRequest(t.db, opsB2.actor, goldLoanInput(customer.id, appraisalId, '100000'))).rejects.toBeInstanceOf(NotFoundError);
  });
  it('one open request per appraisal', async () => {
    const r = await raise();
    await expect(raiseRequest(t.db, ops.actor, goldLoanInput(customer.id, r.appraisalId, '10000000'))).rejects.toBeInstanceOf(ConflictError);
  });
  it('an appraisal that is not USED is refused by the database guard', async () => {
    const appraisalId = await makeAppraisal(t.db, customer, valuer.id, 'COMPLETED');
    await expect(raiseRequest(t.db, ops.actor, goldLoanInput(customer.id, appraisalId, '100000'))).rejects.toThrow();
  });
});

describe('decideStep and the two-person rules', () => {
  it('runs the default chain to the payout and completes it', async () => {
    const r = await raise('10000000'); // ₹1,00,000 ≤ OH limit ₹2,00,000
    await expect(approve(r.requestId, 1, valuer)).rejects.toBeInstanceOf(TwoPersonViolation); // appraiser of record
    const s1 = await approve(r.requestId, 1, checker);
    expect(s1).toMatchObject({ status: 'PENDING', currentStep: 'OH_APPROVAL', version: 2 });
    const items = await openItems(r.requestId);
    expect(items.map((i) => i.dedupeKey).sort()).toEqual([oh.id, oh2.id].map((id) => `workflow.step:${r.requestId}:1:OH_APPROVAL:to:${id}`).sort());
    expect((await row(r.requestId)).slaDueAt!.getTime() - (await row(r.requestId)).stepStartedAt!.getTime()).toBe(24 * 3_600_000);
    await expect(approve(r.requestId, 2, md)).resolves.toMatchObject({ currentStep: 'PAYOUT_PREPARE' }); // an MD may take the OH step
    await expect(decideStep(t.db, acc1.actor, { requestId: r.requestId, expectedVersion: 3, decision: 'APPROVE' })).rejects.toBeInstanceOf(ValidationError);
    await expect(payout(r.requestId, 3, acc1, 'PAYOUT_CHECK')).rejects.toBeInstanceOf(ConflictError);
    await expect(payout(r.requestId, 3, ops, 'PAYOUT_PREPARE')).rejects.toBeInstanceOf(ForbiddenError);
    const s3 = await payout(r.requestId, 3, acc1, 'PAYOUT_PREPARE');
    expect(s3.currentStep).toBe('PAYOUT_CHECK');
    await expect(payout(r.requestId, 4, acc1, 'PAYOUT_CHECK')).rejects.toBeInstanceOf(TwoPersonViolation);
    const s4 = await payout(r.requestId, 4, acc2, 'PAYOUT_CHECK');
    expect(s4).toMatchObject({ status: 'COMPLETED', currentStep: null });
    const done = await row(r.requestId);
    expect(done.closedAt).not.toBeNull();
    expect(await historyOf(r.requestId)).toEqual(['SUBMITTED', 'APPROVED', 'APPROVED', 'STEP_SKIPPED', 'APPROVED', 'APPROVED', 'COMPLETED']);
    const rows = await t.db.select().from(approvals).where(eq(approvals.requestId, r.requestId));
    expect(rows.map((a) => a.stepCode).sort()).toEqual(['APPRAISER_CHECK', 'OH_APPROVAL', 'PAYOUT_CHECK', 'PAYOUT_PREPARE']);
    expect(await openItems(r.requestId)).toEqual([]);
  });
  it('above the OH limit the MD approves (OH step skipped)', async () => {
    const r = await raise('30000000');
    await approve(r.requestId, 1, checker);
    const db = await row(r.requestId);
    expect(db.currentStep).toBe('MD_APPROVAL');
    expect(db.assigneeRole).toBe('MD');
    await expect(approve(r.requestId, 2, oh)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(approve(r.requestId, 2, md)).resolves.toMatchObject({ currentStep: 'PAYOUT_PREPARE' });
    expect(await historyOf(r.requestId)).toEqual(['SUBMITTED', 'APPROVED', 'STEP_SKIPPED', 'APPROVED']);
  });
  it('the raiser never decides; the checker never also approves', async () => {
    const r = await raise('10000000', oh); // an OH raised it
    await expect(approve(r.requestId, 1, oh)).rejects.toBeInstanceOf(TwoPersonViolation);
    await approve(r.requestId, 1, oh2); // OH holds requests.check too
    await expect(approve(r.requestId, 2, oh2)).rejects.toThrow(/Appraiser check/);
    await expect(approve(r.requestId, 2, oh)).rejects.toBeInstanceOf(TwoPersonViolation);
    await expect(approve(r.requestId, 2, md)).resolves.toMatchObject({ currentStep: 'PAYOUT_PREPARE' });
  });
  it('refuses an old version and a closed request', async () => {
    const r = await raise();
    await approve(r.requestId, 1, checker);
    await expect(approve(r.requestId, 1, oh)).rejects.toBeInstanceOf(StaleEditError);
    await decideStep(t.db, oh.actor, { requestId: r.requestId, expectedVersion: 2, decision: 'REJECT', reason: 'Gold is not genuine' });
    const db = await row(r.requestId);
    expect(db).toMatchObject({ status: 'REJECTED', currentStep: null });
    expect(db.closedAt).not.toBeNull();
    await expect(approve(r.requestId, 3, oh)).rejects.toBeInstanceOf(ConflictError);
    expect(await openItems(r.requestId)).toEqual([]);
  });
  it('return and reject need a reason', async () => {
    const r = await raise();
    await expect(decideStep(t.db, checker.actor, { requestId: r.requestId, expectedVersion: 1, decision: 'RETURN' })).rejects.toBeInstanceOf(ValidationError);
    await expect(decideStep(t.db, checker.actor, { requestId: r.requestId, expectedVersion: 1, decision: 'REJECT', reason: ' ' })).rejects.toBeInstanceOf(ValidationError);
  });
  it('people outside the branch do not see the request', async () => {
    const b2Appraiser = await makeStaffIn(t.db, 'B2', ['APPRAISER']);
    const r = await raise();
    await expect(approve(r.requestId, 1, b2Appraiser)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('return, resubmit and cancel', () => {
  it('a returned request goes back to its raiser and starts the next round', async () => {
    const r = await raise();
    await approve(r.requestId, 1, checker);
    await decideStep(t.db, oh.actor, { requestId: r.requestId, expectedVersion: 2, decision: 'RETURN', reason: 'Recheck the purity' });
    const ret = await row(r.requestId);
    expect(ret).toMatchObject({ status: 'RETURNED', currentStep: null, closedAt: null });
    const [item] = await openItems(r.requestId);
    expect(item).toMatchObject({ kind: 'workflow.returned', assigneeStaffId: ops.id, href: `/loans/new?request=${r.requestId}` });
    await expect(resubmitRequest(t.db, oh.actor, { requestId: r.requestId, expectedVersion: 3 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(resubmitRequest(t.db, ops.actor, { requestId: r.requestId, expectedVersion: 2 })).rejects.toBeInstanceOf(StaleEditError);
    const s = await resubmitRequest(t.db, ops.actor, { requestId: r.requestId, expectedVersion: 3 });
    expect(s).toMatchObject({ status: 'PENDING', currentStep: 'APPRAISER_CHECK', round: 2 });
    // approvals are per round: the same checker may check again
    await expect(approve(r.requestId, 4, checker)).resolves.toMatchObject({ currentStep: 'OH_APPROVAL', round: 2 });
    expect(new Set((await openItems(r.requestId)).map((i) => i.kind))).toEqual(new Set(['workflow.stepPending']));
  });
  it('resubmitting with a new appraisal frees the old one and uses the new one', async () => {
    const r = await raise('10000000');
    await decideStep(t.db, checker.actor, { requestId: r.requestId, expectedVersion: 1, decision: 'RETURN', reason: 'Weigh again' });
    const fresh = await makeAppraisal(t.db, customer, valuer.id, 'COMPLETED');
    const input = goldLoanInput(customer.id, fresh, '12000000');
    await expect(resubmitRequest(t.db, ops.actor, { requestId: r.requestId, expectedVersion: 2, appraisalId: fresh })).rejects.toBeInstanceOf(ValidationError);
    // M9: the appraisal version the choice was checked against must still be current (a reopen-and-complete in between).
    const [cur] = await t.db.select({ v: appraisals.version }).from(appraisals).where(eq(appraisals.id, fresh));
    await expect(resubmitRequest(t.db, ops.actor, { requestId: r.requestId, expectedVersion: 2, appraisalId: fresh, appraisalVersion: cur!.v + 1, amountPaise: '12000000', data: input.data }))
      .rejects.toThrow('The appraisal changed while you were choosing');
    const s = await resubmitRequest(t.db, ops.actor, { requestId: r.requestId, expectedVersion: 2, appraisalId: fresh, appraisalVersion: cur!.v, amountPaise: '12000000', data: input.data });
    expect(s.status).toBe('PENDING');
    const status = async (id: string) => (await t.db.select().from(appraisals).where(eq(appraisals.id, id)))[0]!.status;
    expect(await status(r.appraisalId)).toBe('COMPLETED');
    expect(await status(fresh)).toBe('USED');
    expect((await row(r.requestId)).amountPaise).toBe(12_000_000n);
  });
  it('the raiser cancels before any approval in the round, not after', async () => {
    const r = await raise();
    await expect(cancelRequest(t.db, oh.actor, { requestId: r.requestId, expectedVersion: 1, reason: 'Customer left' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(cancelRequest(t.db, ops.actor, { requestId: r.requestId, expectedVersion: 1, reason: '' })).rejects.toBeInstanceOf(ValidationError);
    await expect(cancelRequest(t.db, ops.actor, { requestId: r.requestId, expectedVersion: 1, reason: 'Customer left' })).resolves.toMatchObject({ status: 'CANCELLED' });
    expect(await openItems(r.requestId)).toEqual([]);
    const r2 = await raise();
    await approve(r2.requestId, 1, checker);
    // Final review I2: the refusal names what staff can really do at the step the request waits at.
    const atApproval = cancelRequest(t.db, ops.actor, { requestId: r2.requestId, expectedVersion: 2, reason: 'Customer left' });
    await expect(atApproval).rejects.toBeInstanceOf(ConflictError);
    await expect(atApproval).rejects.toThrow('Ask the person at the OH approval step to reject it on the Approvals screen.');
    await approve(r2.requestId, 2, oh);
    await payout(r2.requestId, 3, acc1, 'PAYOUT_PREPARE');
    await expect(cancelRequest(t.db, ops.actor, { requestId: r2.requestId, expectedVersion: 4, reason: 'Customer left' }))
      .rejects.toThrow('Its payout is prepared: ask Accounts to cancel the payout first, then cancel the request.');
  });
});

describe('product owner 30 Nov: a rejected request frees its appraisal (Q2)', () => {
  it('REJECT sets the appraisal back to COMPLETED in the same transaction, audited', async () => {
    const r = await raise();
    await approve(r.requestId, 1, checker);
    await decideStep(t.db, oh.actor, { requestId: r.requestId, expectedVersion: 2, decision: 'REJECT', reason: 'Amount too high for this customer' });
    const [a] = await t.db.select().from(appraisals).where(eq(appraisals.id, r.appraisalId));
    expect(a!.status).toBe('COMPLETED');
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'appraisal.freed_by_request'), eq(auditLog.entityId, r.appraisalId)));
    expect(audit).toMatchObject({ actorStaffId: oh.id, reason: 'Request rejected' });
    // A RETURN keeps it on the request (the raiser may send it again).
    const r2 = await raise();
    await decideStep(t.db, checker.actor, { requestId: r2.requestId, expectedVersion: 1, decision: 'RETURN', reason: 'Weigh again' });
    expect((await t.db.select().from(appraisals).where(eq(appraisals.id, r2.appraisalId)))[0]!.status).toBe('USED');
    await cancelRequest(t.db, ops.actor, { requestId: r2.requestId, expectedVersion: 2, reason: 'Tidy up' }); // nothing left waiting on ops
  });
});

describe('product owner 30 Nov: closing an approved request before its payout (Q1)', () => {
  const close = (id: string, v: number, who: TestStaff, reason = 'Customer walked away') => closeRequest(t.db, who.actor, { requestId: id, expectedVersion: v, reason });
  it('an OH or MD who did not raise it closes it, with a reason; history, event, items and audit', async () => {
    const r = await raise();
    await approve(r.requestId, 1, checker);
    await approve(r.requestId, 2, oh); // waiting at PAYOUT_PREPARE
    await expect(close(r.requestId, 3, ops)).rejects.toBeInstanceOf(ForbiddenError); // Operations may not
    await expect(close(r.requestId, 3, oh2, ' ')).rejects.toBeInstanceOf(ValidationError);
    await expect(close(r.requestId, 2, oh2)).rejects.toBeInstanceOf(StaleEditError);
    expect((await getRequest(t.db, oh2.actor, r.requestId)).can.close).toBe(true);
    expect((await getRequest(t.db, ops.actor, r.requestId)).can.close).toBe(false);
    await expect(close(r.requestId, 3, oh2)).resolves.toMatchObject({ status: 'CANCELLED', currentStep: null });
    expect(await historyOf(r.requestId)).toEqual(['SUBMITTED', 'APPROVED', 'APPROVED', 'STEP_SKIPPED', 'CANCELLED']);
    const [h] = await t.db.select().from(requestHistory).where(and(eq(requestHistory.requestId, r.requestId), eq(requestHistory.action, 'CANCELLED')));
    expect(h).toMatchObject({ actorStaffId: oh2.id, reason: 'Customer walked away', fromStep: 'PAYOUT_PREPARE', details: { closedBeforePayout: true } });
    expect(await openItems(r.requestId)).toEqual([]);
    const events = await t.db.select().from(customerEvents).where(eq(customerEvents.customerId, customer.id));
    expect(events.some((e) => e.entityId === r.requestId && (e.summary as { decision?: string }).decision === 'CLOSE')).toBe(true);
    const [audit] = await listAudit(t.db, { entityType: 'request', entityId: r.requestId }).then((x) => x.filter((a) => a.action === 'request.closed'));
    expect(audit).toMatchObject({ reason: 'Customer walked away' });
  });
  it('never the raiser; never before any step is approved', async () => {
    const mine = await raise('10000000', oh);
    await approve(mine.requestId, 1, checker);
    await expect(close(mine.requestId, 2, oh)).rejects.toBeInstanceOf(TwoPersonViolation);
    const fresh = await raise();
    await expect(close(fresh.requestId, 1, oh)).rejects.toThrow(/No step of this request is approved in this round/);
    // A prepared payout: the lending tests (payout world) prove that refusal with a real preparePayout.
  });
  it('N1: waiting at the MD step after the check was approved — an OH who did not raise it may close it', async () => {
    const r = await raise('30000000');
    await approve(r.requestId, 1, checker);
    expect((await row(r.requestId)).currentStep).toBe('MD_APPROVAL');
    expect((await getRequest(t.db, oh2.actor, r.requestId)).can.close).toBe(true);
    await expect(close(r.requestId, 2, oh2)).resolves.toMatchObject({ status: 'CANCELLED' });
  });
  it('N1: nothing approved in the CURRENT round (returned and resubmitted) — close is refused; the raiser cancels instead', async () => {
    const r = await raise();
    await approve(r.requestId, 1, checker);
    await decideStep(t.db, oh.actor, { requestId: r.requestId, expectedVersion: 2, decision: 'RETURN', reason: 'Recheck the purity' });
    await resubmitRequest(t.db, ops.actor, { requestId: r.requestId, expectedVersion: 3 }); // round 2, nothing approved yet
    const v = (await row(r.requestId)).version;
    expect((await getRequest(t.db, oh2.actor, r.requestId)).can.close).toBe(false);
    expect((await getRequest(t.db, ops.actor, r.requestId)).can.cancel).toBe(true);
    await expect(close(r.requestId, v, oh2)).rejects.toThrow(/No step of this request is approved in this round/);
    await cancelRequest(t.db, ops.actor, { requestId: r.requestId, expectedVersion: v, reason: 'Customer walked away' });
  });
});

describe('reassignRequest', () => {
  it('an OH gives the step to a person who may do it, with a reason', async () => {
    const r = await raise();
    const base = { requestId: r.requestId, reason: 'Checker is on leave' };
    await expect(reassignRequest(t.db, ops.actor, { ...base, expectedVersion: 1, toStaffId: checker.id })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(reassignRequest(t.db, oh.actor, { ...base, expectedVersion: 1, toStaffId: acc1.id })).rejects.toBeInstanceOf(ValidationError);
    await expect(reassignRequest(t.db, oh.actor, { ...base, expectedVersion: 1, toStaffId: valuer.id })).rejects.toBeInstanceOf(TwoPersonViolation);
    await expect(reassignRequest(t.db, oh.actor, { ...base, expectedVersion: 1, toRole: 'ACCOUNTS' })).rejects.toBeInstanceOf(ValidationError);
    await expect(reassignRequest(t.db, oh.actor, { ...base, expectedVersion: 1, toStaffId: checker2.id, toRole: 'OH' })).rejects.toBeInstanceOf(ValidationError);
    const s = await reassignRequest(t.db, oh.actor, { ...base, expectedVersion: 1, toStaffId: checker2.id });
    expect(s.version).toBe(2);
    expect(await row(r.requestId)).toMatchObject({ assigneeStaffId: checker2.id, assigneeRole: null });
    const items = await openItems(r.requestId);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ assigneeStaffId: checker2.id, assigneeRole: null });
    await expect(approve(r.requestId, 2, checker)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(approve(r.requestId, 2, checker2)).resolves.toMatchObject({ currentStep: 'OH_APPROVAL' });
    expect(await historyOf(r.requestId)).toEqual(['SUBMITTED', 'REASSIGNED', 'APPROVED']);
  });
});

describe('reads', () => {
  it('getRequest shows the planned steps and what the actor may do', async () => {
    const r = await raise('10000000');
    await approve(r.requestId, 1, checker);
    const d = await getRequest(t.db, oh.actor, r.requestId);
    expect(d.plannedSteps.map((s) => [s.code, s.state])).toEqual([
      ['APPRAISER_CHECK', 'DONE'], ['OH_APPROVAL', 'CURRENT'], ['MD_APPROVAL', 'SKIPPED'], ['PAYOUT_PREPARE', 'WAITING'], ['PAYOUT_CHECK', 'WAITING'],
    ]);
    expect(d).toMatchObject({ currentStepKind: 'APPROVE', customerCid: customer.cid, raisedByName: 'Arun Ops', chainVersion: 2 });
    // Q1 / N1: an OH who did not raise it may also close it — a step of the current round is approved and nothing is paid out.
    expect(d.can).toEqual({ decide: true, resubmit: false, reassign: true, cancel: false, close: true });
    expect(d.history.map((h) => h.action)).toEqual(['SUBMITTED', 'APPROVED']);
    expect(d.approvals[0]).toMatchObject({ stepCode: 'APPRAISER_CHECK', decision: 'APPROVED', decidedByName: 'Checker' });
    expect((await getRequest(t.db, ops.actor, r.requestId)).can).toEqual({ decide: false, resubmit: false, reassign: false, cancel: false, close: false });
    expect((await getRequest(t.db, checker.actor, r.requestId)).can.decide).toBe(false);
    await expect(getRequest(t.db, opsB2.actor, r.requestId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getRequest(t.db, oh.actor, 'not-a-uuid')).rejects.toBeInstanceOf(NotFoundError);
  });
  it('listRequests: waiting on me excludes requests I may not decide; branch scope; paging', async () => {
    const r = await raise('10000000');
    const mine = await listRequests(t.db, checker2.actor, { waitingOnMe: true, pageSize: 200 });
    expect(mine.rows.map((x) => x.id)).toContain(r.requestId);
    expect(mine.rows.every((x) => x.status === 'PENDING' && x.assigneeRole === 'APPRAISER')).toBe(true);
    const valuers = await listRequests(t.db, valuer.actor, { waitingOnMe: true, pageSize: 200 });
    expect(valuers.rows.map((x) => x.id)).not.toContain(r.requestId);
    const raisers = await listRequests(t.db, ops.actor, { waitingOnMe: true });
    expect(raisers.total).toBe(0);
    const all = await listRequests(t.db, oh.actor, { pageSize: 2, page: 1 });
    expect(all.rows).toHaveLength(2);
    expect(all.total).toBeGreaterThan(5);
    expect((await listRequests(t.db, opsB2.actor, {})).total).toBe(0);
    const pending = await listRequests(t.db, md.actor, { status: ['REJECTED'] });
    expect(pending.rows.every((x) => x.status === 'REJECTED')).toBe(true);
    const row0 = (await listRequests(t.db, oh.actor, { customerId: customer.id, sort: { id: 'ref', desc: false } })).rows[0]!;
    expect(row0).toMatchObject({ customerName: expect.stringContaining('Kumar'), raisedByName: expect.any(String) });
  });
});

describe('approval limits fail closed', () => {
  it('raising is refused in plain words while no MD has set approval.limits (required, no default); nothing is written', async () => {
    const fresh = await createTestDb();
    try {
      const o = await makeStaff(fresh.db, { roles: ['OPERATIONS'] });
      const v = await makeStaff(fresh.db, { roles: ['APPRAISER'] });
      const c = await makeCustomer(fresh.db);
      const appraisalId = await makeAppraisal(fresh.db, c, v.id);
      const err = await raiseRequest(fresh.db, o.actor, goldLoanInput(c.id, appraisalId, '100000')).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SettingNotSetError);
      expect((err as Error).message).toBe('An MD must set the OH approval limit in Settings before loan requests can be raised.');
      expect(await fresh.db.select().from(requests)).toHaveLength(0);
    } finally {
      await fresh.drop();
    }
  });
  it('an unreadable approval.limits setting stops raising', async () => {
    await t.db.insert(settings).values({ key: 'approval.limits', version: 99, value: { ohMaxPaise: 'lots' }, createdBy: md.id });
    const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
    await expect(raiseRequest(t.db, ops.actor, goldLoanInput(customer.id, appraisalId, '100000'))).rejects.toBeInstanceOf(SettingUnreadableError);
  });
});
