import { afterAll, beforeAll, expect, it } from 'vitest';
import { appraisals, customers, eq, requests, settings } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff, seedBranch } from '@mmgc/platform/testing';
import { raiseRequest } from '@mmgc/workflow';
import { WORKFLOW_ESCALATE_CRON, WORKFLOW_ESCALATE_JOB, runWorkflowEscalation } from './workflow-escalate';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

it('is the every-minute workflow.escalate job and escalates an overdue step (fake clock)', async () => {
  expect(WORKFLOW_ESCALATE_JOB).toBe('workflow.escalate');
  expect(WORKFLOW_ESCALATE_CRON).toBe('* * * * *');
  const ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  const valuer = await makeStaff(t.db, { roles: ['APPRAISER'] });
  const md = await makeStaff(t.db, { roles: ['MD'] });
  // approval.limits is required with no default: the test world sets it (test value).
  await t.db.insert(settings).values({ key: 'approval.limits', version: 1, value: { ohMaxPaise: '20000000' }, createdBy: md.id });
  const branch = await seedBranch(t.db);
  const [c] = await t.db.insert(customers).values({ cid: 'CID0001', branchId: branch.id, fullName: 'Kumar', nameNormalised: 'kumar' }).returning();
  const [a] = await t.db.insert(appraisals).values({ customerId: c!.id, branchId: branch.id, appraiserStaffId: valuer.id }).returning();
  await t.db.update(appraisals).set({ status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 1, metalValuePaise: 1n }).where(eq(appraisals.id, a!.id));
  await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  const data = { appraisalId: a!.id, concernId: c!.id, schemeId: c!.id, schemeVersion: 1, schemeChoiceReason: null, amountPaise: '100000', eligiblePaise: '100000', checklist: [] };
  const r = await raiseRequest(t.db, ops.actor, { type: 'GOLD_LOAN', customerId: c!.id, amountPaise: '100000', appraisalId: a!.id, data });
  const [row] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
  expect(await runWorkflowEscalation(t.db, new Date(row!.slaDueAt!.getTime() - 60_000))).toEqual({ reminded: 0, escalated: 0, blocked: 0 });
  expect(await runWorkflowEscalation(t.db, new Date(row!.slaDueAt!.getTime() + 60_000))).toEqual({ reminded: 1, escalated: 0, blocked: 0 });
});
