import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settings } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ConflictError, SettingUnreadableError, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { completePayoutStep, decideStep, raiseRequest } from './requests';
import { goldLoanInput, makeAppraisal, makeCustomer, setApprovalLimit } from './test-helpers';

// Review fixes 5 and 6: limits are read only for the steps still ahead, and re-checked when a step is approved.
let t: TestDb;
let ops: TestStaff;
let valuer: TestStaff;
let checker: TestStaff;
let oh: TestStaff;
let md: TestStaff;
let acc1: TestStaff;
let customer: { id: string; branchId: string };
beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  valuer = await makeStaff(t.db, { roles: ['APPRAISER'] });
  checker = await makeStaff(t.db, { roles: ['APPRAISER'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  await setApprovalLimit(t.db, md.id); // required, no default (test value)
  acc1 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  customer = await makeCustomer(t.db);
});
afterAll(async () => { await t.drop(); });

const raise = async (amount = '10000000') => {
  const appraisalId = await makeAppraisal(t.db, customer, valuer.id);
  return raiseRequest(t.db, ops.actor, goldLoanInput(customer.id, appraisalId, amount));
};
const approve = (id: string, v: number, who: TestStaff) => decideStep(t.db, who.actor, { requestId: id, expectedVersion: v, decision: 'APPROVE' });

describe('approval limits', () => {
  it('6: a lowered limit stops the OH approving above it; sending back still works', async () => {
    const r = await raise('10000000'); // ₹1,00,000 under the ₹2,00,000 default
    await approve(r.requestId, 1, checker);
    await updateSetting(t.db, md.actor, 'approval.limits', { ohMaxPaise: '5000000' }); // ₹50,000
    await expect(approve(r.requestId, 2, oh)).rejects.toThrow('The approval limit changed; send this back so it routes to the right approver.');
    await expect(approve(r.requestId, 2, oh)).rejects.toBeInstanceOf(ConflictError);
    await expect(decideStep(t.db, oh.actor, { requestId: r.requestId, expectedVersion: 2, decision: 'RETURN', reason: 'Limit changed' })).resolves.toMatchObject({ status: 'RETURNED' });
    await updateSetting(t.db, md.actor, 'approval.limits', { ohMaxPaise: '20000000' });
  });
  it('5: an unreadable limit blocks approvals but not a payout already past them', async () => {
    const atPayout = await raise();
    await approve(atPayout.requestId, 1, checker);
    await approve(atPayout.requestId, 2, oh);
    const atOh = await raise();
    await approve(atOh.requestId, 1, checker);
    await t.db.insert(settings).values({ key: 'approval.limits', version: 99, value: { ohMaxPaise: 'lots' }, createdBy: md.id });
    await expect(approve(atOh.requestId, 2, oh)).rejects.toBeInstanceOf(SettingUnreadableError);
    await expect(t.db.transaction((tx) => completePayoutStep(tx, acc1.actor, { requestId: atPayout.requestId, expectedVersion: 3, kind: 'PAYOUT_PREPARE' })))
      .resolves.toMatchObject({ currentStep: 'PAYOUT_CHECK' });
  });
});
