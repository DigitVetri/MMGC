import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff } from '@mmgc/platform/testing';
import {
  addChainVersion, cancelRequest, completePayoutStep, decideStep, escalateOverdue, evaluatePolicies, formatRequestRef, getChain, getRequest,
  listChainVersions, listRequests, nextRequestRef, raiseRequest, reassignRequest, resubmitRequest,
} from './index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('workflow contract', () => {
  it('request refs come from the seeded counter', async () => {
    expect(formatRequestRef(12)).toBe('REQ000012');
    expect(await nextRequestRef(t.db)).toBe('REQ000001');
    expect(await nextRequestRef(t.db)).toBe('REQ000002');
  });
  it('the 3a policy hook never auto-approves', async () => {
    expect(await evaluatePolicies(t.db, { id: 'x', type: 'GOLD_LOAN', customerId: 'c', branchId: 'b', amountPaise: 1n, stepCode: 'OH_APPROVAL', data: {} })).toBeNull();
  });
  it('track C stubs throw "not implemented: 3a-C"', async () => {
    const { actor } = await makeStaff(t.db, { roles: ['MD'] });
    const calls: Array<() => Promise<unknown>> = [
      () => raiseRequest(t.db, actor, {}), () => decideStep(t.db, actor, {}), () => resubmitRequest(t.db, actor, {}),
      () => reassignRequest(t.db, actor, {}), () => cancelRequest(t.db, actor, {}), () => getRequest(t.db, actor, 'x'),
      () => listRequests(t.db, actor, {}), () => getChain(t.db, 'GOLD_LOAN'), () => listChainVersions(t.db, actor, 'GOLD_LOAN'),
      () => addChainVersion(t.db, actor, 'GOLD_LOAN', {}, 1), () => escalateOverdue(t.db),
      () => t.db.transaction((tx) => completePayoutStep(tx, actor, { requestId: 'x', expectedVersion: 1, kind: 'PAYOUT_PREPARE' })),
    ];
    for (const c of calls) await expect(c()).rejects.toThrow(/not implemented: 3a-C/);
  });
});
