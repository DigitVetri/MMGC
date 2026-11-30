import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff } from '@mmgc/platform/testing';
import {
  assertCashAllowed, bookGoldLoan, cancelPayout, checkPayout,
  generateLoanDocuments, getLoanDetail, goldLotPhotoS3Key, jewelPhotoS3Key, listLoans, listPayouts, noFundingCheck, preparePayout,
  submitGoldLoanRequest,
} from './index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('lending 3a contract', () => {
  it('gold photo keys live under the vault prefix', () => {
    expect(jewelPhotoS3Key('a', 'j', 1, 'image/jpeg')).toBe('vault/appraisals/a/jewels/j/1.jpg');
    expect(goldLotPhotoS3Key('l', 2, 'image/webp')).toBe('vault/gold-lots/l/reference/2.webp');
    expect(() => jewelPhotoS3Key('a', 'j', 1, 'application/pdf')).toThrow(RangeError);
  });
  it('the Stage 7 funding hook allows everything for now', async () => {
    expect(await noFundingCheck({ branchId: 'b', concernId: 'c', amountPaise: 1n, mode: 'CASH' })).toEqual({ ok: true });
  });
  it('track stubs throw "not implemented: 3a-<track>"', async () => {
    const { actor } = await makeStaff(t.db, { roles: ['MD'] });
    const cases: Array<[string, () => Promise<unknown>]> = [
      // 3a-B (appraisal) is implemented: see appraisal.test.ts.
      ['D', () => assertCashAllowed(t.db, 1n, 'CASH')], ['D', () => preparePayout(t.db, actor, {})], ['D', () => checkPayout(t.db, actor, {})],
      ['D', () => cancelPayout(t.db, actor, {})], ['D', () => listPayouts(t.db, actor, {})],
      ['D', () => t.db.transaction((tx) => bookGoldLoan(tx, actor, { requestId: 'r', payoutId: 'p', businessDate: '2026-11-28', referencePhotoKeys: [] }))],
      ['F', () => submitGoldLoanRequest(t.db, actor, {})], ['F', () => getLoanDetail(t.db, actor, 'l')], ['F', () => listLoans(t.db, actor, {})],
      ['E', () => generateLoanDocuments(t.db, actor, 'l')],
    ];
    for (const [track, c] of cases) await expect(c()).rejects.toThrow(`not implemented: 3a-${track}`);
  });
});
