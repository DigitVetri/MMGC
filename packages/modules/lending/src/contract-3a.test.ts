import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff } from '@mmgc/platform/testing';
import {
  addJewel, addJewelPhoto, assertCashAllowed, freeAppraisal, listAppraisalQueue, requestAppraisal, takeAppraisal, bookGoldLoan, cancelAppraisal, cancelPayout, checkPayout, completeAppraisal, findDuplicateJewels,
  generateLoanDocuments, getAppraisal, getLoanDetail, goldLotPhotoS3Key, jewelPhotoS3Key, listLoans, listPayouts, noFundingCheck, preparePayout,
  removeJewel, reopenAppraisal, schemeCandidates, startAppraisal, submitGoldLoanRequest, updateJewel,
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
      ['B', () => startAppraisal(t.db, actor, {})], ['B', () => addJewel(t.db, actor, 'a', {})], ['B', () => updateJewel(t.db, actor, 'j', {}, 1)],
      ['B', () => removeJewel(t.db, actor, 'j')], ['B', () => addJewelPhoto(t.db, actor, 'j', { bytes: new Uint8Array(), mime: 'image/png' })],
      ['B', () => completeAppraisal(t.db, actor, 'a', 1)], ['B', () => reopenAppraisal(t.db, actor, 'a', 1)], ['B', () => cancelAppraisal(t.db, actor, 'a', 'r')],
      ['B', () => getAppraisal(t.db, actor, 'a')], ['B', () => requestAppraisal(t.db, actor, {})], ['B', () => takeAppraisal(t.db, actor, 'a', 1)],
      ['B', () => listAppraisalQueue(t.db, actor)], ['B', () => freeAppraisal(t.db, actor, {})], ['B', () => findDuplicateJewels(t.db, actor, 'h', 'c')], ['B', () => schemeCandidates(t.db)],
      ['D', () => assertCashAllowed(t.db, 1n, 'CASH')], ['D', () => preparePayout(t.db, actor, {})], ['D', () => checkPayout(t.db, actor, {})],
      ['D', () => cancelPayout(t.db, actor, {})], ['D', () => listPayouts(t.db, actor, {})],
      ['D', () => t.db.transaction((tx) => bookGoldLoan(tx, actor, { requestId: 'r', payoutId: 'p', businessDate: '2026-11-28', referencePhotoKeys: [] }))],
      ['F', () => submitGoldLoanRequest(t.db, actor, {})], ['F', () => getLoanDetail(t.db, actor, 'l')], ['F', () => listLoans(t.db, actor, {})],
    ];
    for (const [track, c] of cases) await expect(c()).rejects.toThrow(`not implemented: 3a-${track}`);
    await expect(generateLoanDocuments(t.db, actor, 'l')).rejects.toThrow(/permission/); // E: implemented (MD cannot book loans)
  });
});
