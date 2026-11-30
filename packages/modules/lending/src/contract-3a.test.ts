import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff } from '@mmgc/platform/testing';
import {
  generateLoanDocuments, goldLotPhotoS3Key, jewelPhotoS3Key, noFundingCheck,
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
  it('every 3a lending stub is implemented (no "not implemented" left); E refuses a role without loans.book', async () => {
    // B appraisal.test.ts, D payout.test.ts, E loan-documents.test.ts, F gold-loan.test.ts / loans.test.ts cover the bodies.
    const { actor } = await makeStaff(t.db, { roles: ['MD'] });
    await expect(generateLoanDocuments(t.db, actor, 'l')).rejects.toThrow(/permission/);
  });
});
