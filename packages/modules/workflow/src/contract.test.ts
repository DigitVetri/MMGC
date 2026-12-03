import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { evaluatePolicies, formatRequestRef, nextRequestRef } from './index';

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
    expect(await evaluatePolicies(t.db, {
      id: 'x', type: 'GOLD_LOAN', customerId: 'c', branchId: 'b', amountPaise: 1n, stepCode: 'OH_APPROVAL', stepKind: 'APPROVE', stepRole: 'OH', round: 1,
      loanId: null, appraisalId: null, data: {},
    })).toBeNull();
  });
});
