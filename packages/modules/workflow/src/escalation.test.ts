import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { actionItems, and, asc, eq, isNull, requestHistory, requests, settings, staff } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { escalateOverdue } from './escalation';
import { decideStep, raiseRequest, reassignRequest } from './requests';
import { goldLoanInput, makeAppraisal, makeCustomer, setApprovalLimit } from './test-helpers';

// Final review M4: one request that fails must not stop the run — `control.failNext` makes the next getChain calls throw.
const control = vi.hoisted(() => ({ failNext: 0 }));
vi.mock('./chains', async (orig) => {
  const real = await orig<typeof import('./chains')>();
  return {
    ...real,
    getChain: async (...a: Parameters<typeof real.getChain>) => {
      if (control.failNext > 0) {
        control.failNext--;
        throw new Error('broken chain row');
      }
      return real.getChain(...a);
    },
  };
});

// Fake clock: escalateOverdue takes `now`; each request's deadline is read back from the row.
let t: TestDb;
let ops: TestStaff;
let valuer: TestStaff;
let checker: TestStaff;
let oh: TestStaff;
let md: TestStaff;
let head: TestStaff;
let customer: { id: string; branchId: string };
const H = 3_600_000;

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  valuer = await makeStaff(t.db, { roles: ['APPRAISER'] });
  checker = await makeStaff(t.db, { roles: ['APPRAISER'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  await setApprovalLimit(t.db, md.id); // required, no default (test value)
  head = await makeStaff(t.db, { roles: ['APPRAISER'], name: 'Head Appraiser' });
  await t.db.update(staff).set({ department: 'APPRAISAL', isDepartmentHead: true }).where(eq(staff.id, head.id));
  customer = await makeCustomer(t.db);
});
afterAll(async () => { await t.drop(); });

/** A fresh request; returns it with its deadline. Earlier requests are closed so each test sees only its own. */
const raise = async () => {
  await t.db.update(requests).set({ status: 'CANCELLED', currentStep: null, closedAt: new Date() }).where(eq(requests.status, 'PENDING'));
  const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
  const r = await raiseRequest(t.db, ops.actor, goldLoanInput(customer.id, appraisalId, '10000000'));
  const [row] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
  return { ...r, due: row!.slaDueAt! };
};
const at = (due: Date, hours: number) => new Date(due.getTime() + hours * H);
const items = (requestId: string) =>
  t.db.select().from(actionItems).where(and(eq(actionItems.entityId, requestId), isNull(actionItems.doneAt))).orderBy(asc(actionItems.createdAt));
const level = async (id: string) => (await t.db.select().from(requests).where(eq(requests.id, id)))[0]!.escalationLevel;
const escalations = async (id: string) =>
  (await t.db.select().from(requestHistory).where(and(eq(requestHistory.requestId, id), eq(requestHistory.action, 'ESCALATED'))).orderBy(asc(requestHistory.seq)))
    .map((h) => (h.details as { level: number }).level);
const blockedItems = () => t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'workflow.escalationBlocked'), isNull(actionItems.doneAt)));

describe('escalateOverdue without org.roleDepartments', () => {
  it('does nothing before the deadline', async () => {
    const r = await raise();
    expect(await escalateOverdue(t.db, at(r.due, -0.1))).toEqual({ reminded: 0, escalated: 0, blocked: 0 });
    expect(await level(r.requestId)).toBe(0);
  });
  it('level 1 reminds the assignee once (idempotent)', async () => {
    const r = await raise();
    expect(await escalateOverdue(t.db, at(r.due, 0.5))).toEqual({ reminded: 1, escalated: 0, blocked: 0 });
    expect(await escalateOverdue(t.db, at(r.due, 0.6))).toEqual({ reminded: 0, escalated: 0, blocked: 0 });
    expect(await level(r.requestId)).toBe(1);
    const overdue = (await items(r.requestId)).filter((i) => i.kind === 'workflow.stepOverdue');
    // one reminder per appraiser who can act (not the appraiser of record)
    expect(overdue.map((i) => i.assigneeStaffId).sort()).toEqual([checker.id, head.id].sort());
    for (const i of overdue) expect(i).toMatchObject({ branchId: customer.branchId, dedupeKey: `workflow.step:${r.requestId}:1:APPRAISER_CHECK:L1:${i.assigneeStaffId}` });
    const [h] = await t.db.select().from(requestHistory).where(and(eq(requestHistory.requestId, r.requestId), eq(requestHistory.action, 'ESCALATED')));
    expect(h).toMatchObject({ actorStaffId: null, fromStep: 'APPRAISER_CHECK', round: 1 });
  });
  it('level 2 is blocked (one MD item), level 3 still reaches the OH on time', async () => {
    const r = await raise();
    await escalateOverdue(t.db, at(r.due, 0.5));
    expect(await escalateOverdue(t.db, at(r.due, 2))).toEqual({ reminded: 0, escalated: 0, blocked: 1 });
    expect(await escalateOverdue(t.db, at(r.due, 2.5))).toEqual({ reminded: 0, escalated: 0, blocked: 1 });
    expect(await level(r.requestId)).toBe(1);
    const blocked = await blockedItems();
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ assigneeRole: 'MD', dedupeKey: 'workflow.escalationBlocked' });
    // passing level 2 on the way still counts as blocked in this run
    expect(await escalateOverdue(t.db, at(r.due, 4))).toEqual({ reminded: 0, escalated: 1, blocked: 1 });
    expect(await level(r.requestId)).toBe(3);
    expect(await escalations(r.requestId)).toEqual([1, 3]);
    const toOh = (await items(r.requestId)).filter((i) => i.kind === 'workflow.escalated');
    expect(toOh).toEqual([expect.objectContaining({ assigneeRole: 'OH', branchId: customer.branchId })]);
    expect(await escalateOverdue(t.db, at(r.due, 10))).toEqual({ reminded: 0, escalated: 0, blocked: 0 });
    // nothing is blocked any more: the MD item closes
    expect(await blockedItems()).toHaveLength(0);
  });
});

describe('escalateOverdue with org.roleDepartments', () => {
  beforeEach(async () => {
    const [cur] = await t.db.select().from(settings).where(eq(settings.key, 'org.roleDepartments'));
    if (!cur) await updateSetting(t.db, md.actor, 'org.roleDepartments', { APPRAISER: 'APPRAISAL', ACCOUNTS: 'ACCOUNTS' });
  });
  it('level 2 goes to the department head of the assignee role’s department', async () => {
    const r = await raise();
    expect(await escalateOverdue(t.db, at(r.due, 2))).toEqual({ reminded: 1, escalated: 1, blocked: 0 });
    expect(await level(r.requestId)).toBe(2);
    const toHead = (await items(r.requestId)).filter((i) => i.kind === 'workflow.escalated');
    expect(toHead).toEqual([expect.objectContaining({ assigneeStaffId: head.id, dedupeKey: `workflow.step:${r.requestId}:1:APPRAISER_CHECK:L2:${head.id}` })]);
    expect(await escalateOverdue(t.db, at(r.due, 2))).toEqual({ reminded: 0, escalated: 0, blocked: 0 });
  });
  it('a late run writes every level it passed, once', async () => {
    const r = await raise();
    expect(await escalateOverdue(t.db, at(r.due, 9))).toEqual({ reminded: 1, escalated: 2, blocked: 0 });
    expect(await escalations(r.requestId)).toEqual([1, 2, 3]);
  });
  it('a role with no department, or a department with no head, is blocked', async () => {
    const r = await raise();
    await updateSetting(t.db, md.actor, 'org.roleDepartments', { ACCOUNTS: 'ACCOUNTS' });
    expect(await escalateOverdue(t.db, at(r.due, 2))).toMatchObject({ blocked: 1 });
    await updateSetting(t.db, md.actor, 'org.roleDepartments', { APPRAISER: 'COMPLIANCE' });
    expect(await escalateOverdue(t.db, at(r.due, 2))).toMatchObject({ blocked: 1 });
    await updateSetting(t.db, md.actor, 'org.roleDepartments', { APPRAISER: 'APPRAISAL' });
    expect(await escalateOverdue(t.db, at(r.due, 2))).toMatchObject({ escalated: 1, blocked: 0 });
  });
  it('thresholds come from workflow.escalation', async () => {
    await updateSetting(t.db, md.actor, 'workflow.escalation', { personAfterHours: 1, departmentHeadAfterHours: 3, ohAfterHours: 6 });
    const r = await raise();
    expect(await escalateOverdue(t.db, at(r.due, 0.5))).toMatchObject({ reminded: 0 });
    expect(await escalateOverdue(t.db, at(r.due, 1))).toMatchObject({ reminded: 1, escalated: 0 });
    expect(await escalateOverdue(t.db, at(r.due, 5.9))).toMatchObject({ escalated: 1 });
    expect(await level(r.requestId)).toBe(2);
    await updateSetting(t.db, md.actor, 'workflow.escalation', { personAfterHours: 0, departmentHeadAfterHours: 2, ohAfterHours: 4 });
  });
  it('deciding the step closes its reminders and escalations; the next step starts fresh', async () => {
    const r = await raise();
    await escalateOverdue(t.db, at(r.due, 5));
    expect((await items(r.requestId)).length).toBe(6); // pending ×2 (checker, head) + L1 ×2 + L2 (head) + L3
    const [row] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
    await decideStep(t.db, checker.actor, { requestId: r.requestId, expectedVersion: row!.version, decision: 'APPROVE' });
    const left = await items(r.requestId);
    expect(left.map((i) => i.dedupeKey)).toEqual([`workflow.step:${r.requestId}:1:OH_APPROVAL:to:${oh.id}`]);
    expect(await level(r.requestId)).toBe(0);
  });
  it('a step given to a person escalates through the chain step’s role', async () => {
    const r = await raise();
    await reassignRequest(t.db, oh.actor, { requestId: r.requestId, expectedVersion: 1, toStaffId: checker.id, reason: 'Only one free' });
    await escalateOverdue(t.db, at(r.due, 2));
    const list = await items(r.requestId);
    expect(list.find((i) => i.kind === 'workflow.stepOverdue')).toMatchObject({ assigneeStaffId: checker.id });
    expect(list.find((i) => i.kind === 'workflow.escalated')).toMatchObject({ assigneeStaffId: head.id });
  });
});

describe('one failing request does not stop the run (final review M4)', () => {
  it('the failing request is skipped and logged without personal data; the others are escalated', async () => {
    const bad = await raise();
    const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
    const good = await raiseRequest(t.db, ops.actor, goldLoanInput(customer.id, appraisalId, '10000000'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    control.failNext = 1; // the first overdue request (the earliest deadline) fails
    try {
      const r = await escalateOverdue(t.db, at(bad.due, 0.5));
      expect(r.reminded).toBe(1);
    } finally {
      control.failNext = 0;
    }
    expect(await level(good.requestId)).toBe(1);
    expect(await level(bad.requestId)).toBe(0);
    expect(warn).toHaveBeenCalledWith('[workflow.escalate] request skipped', { requestId: bad.requestId, error: 'Error' });
    warn.mockRestore();
  });
});

describe('reassigning an overdue step (final review M3)', () => {
  it('the deadline stays the step’s; the new person gets the overdue reminder at once', async () => {
    const r = await raise();
    await escalateOverdue(t.db, at(r.due, 0.5)); // level 1: the appraisers who can act were reminded
    const [before] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
    await reassignRequest(t.db, oh.actor, { requestId: r.requestId, expectedVersion: before!.version, toStaffId: head.id, reason: 'Checker on leave' });
    const [after] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
    expect(after!.slaDueAt).toEqual(before!.slaDueAt);
    expect(after!.escalationLevel).toBe(1);
    const open = await items(r.requestId);
    expect(open.filter((i) => i.kind === 'workflow.stepOverdue').map((i) => i.assigneeStaffId)).toEqual([head.id]);
    expect(open.filter((i) => i.kind === 'workflow.stepPending').map((i) => i.assigneeStaffId)).toEqual([head.id]);
  });
});
