import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { customers, eq, jewels, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { filesBucket, getObjectBytes, s3FromEnv } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { addJewel, addJewelPhoto, deleteJewelPhotos, removeJewel, startAppraisal } from './appraisal';

// I6 rule (Stage 2 re-review, wired at the 3a integration): a keyed action body runs in one transaction; after its
// first row lock or audit row it does database work only. The jewel photo is written to storage BEFORE the jewel is
// locked, and a removed jewel's photos are deleted only after the caller commits (deleteJewelPhotos, via afterCommit).
const probe = vi.hoisted(() => ({ url: '', jewelId: '', lockedDuringPut: 0, puts: 0 }));
vi.mock('@mmgc/platform', async (orig) => {
  const real = await orig<typeof import('@mmgc/platform')>();
  return {
    ...real,
    putObject: async (...a: Parameters<typeof real.putObject>) => {
      if (probe.url && probe.jewelId) {
        const { db: other, pool } = (await import('@mmgc/db')).createDb(probe.url, { max: 1 });
        try {
          await other.transaction(async (tx) => {
            try {
              await tx.execute(sql`SELECT 1 FROM jewels WHERE id = ${probe.jewelId} FOR UPDATE NOWAIT`);
            } catch {
              probe.lockedDuringPut += 1;
            }
          });
          probe.puts += 1;
        } finally {
          await pool.end();
        }
      }
      return real.putObject(...a);
    },
  };
});

const png = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 10, 0, 0, 0, 10, 8, 6, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 1, 0x49, 0x44, 0x41, 0x54, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0,
]);

let t: TestDb;
let appraiser: TestStaff;
let customerId: string;
beforeAll(async () => {
  t = await createTestDb();
  appraiser = await makeStaff(t.db, { roles: ['APPRAISER'] });
  customerId = (await t.db.insert(customers).values({ cid: 'CID0001', branchId: appraiser.actor.branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning())[0]!.id;
});
afterAll(async () => { await t.drop(); });

const newJewel = async () => {
  const { appraisalId } = await startAppraisal(t.db, appraiser.actor, { customerId });
  const { jewelId } = await addJewel(t.db, appraiser.actor, appraisalId, {
    description: 'Chain', category: 'CHAIN', grossMg: 10_000, stoneMg: 0, declaredPurityPpt: 916, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF',
  });
  return jewelId;
};

describe.skipIf(!process.env.S3_ENDPOINT)('appraisal photos and the action transaction', () => {
  it('the photo is written to storage before the jewel row is locked (inside a keyed action’s transaction)', async () => {
    const jewelId = await newJewel();
    probe.url = t.url;
    probe.jewelId = jewelId;
    try {
      await t.db.transaction(async (tx) => { await addJewelPhoto(tx, appraiser.actor, jewelId, { bytes: png, mime: 'image/png' }); });
    } finally {
      probe.url = '';
    }
    expect(probe.puts).toBe(1);
    expect(probe.lockedDuringPut).toBe(0);
    expect((await t.db.select().from(jewels).where(eq(jewels.id, jewelId)))[0]!.photoKeys).toHaveLength(1);
  });
  it('removing a jewel inside a transaction that rolls back deletes nothing; the caller deletes after its commit', async () => {
    const jewelId = await newJewel();
    const p = await addJewelPhoto(t.db, appraiser.actor, jewelId, { bytes: png, mime: 'image/png' });
    await expect(t.db.transaction(async (tx) => {
      const r = await removeJewel(tx, appraiser.actor, jewelId);
      expect(r.photoKeys).toEqual([p.key]);
      throw new Error('the action failed after the removal');
    })).rejects.toThrow('the action failed');
    expect((await getObjectBytes(s3FromEnv(), filesBucket(), p.key)).length).toBeGreaterThan(0);
    const r = await removeJewel(t.db, appraiser.actor, jewelId);
    await deleteJewelPhotos(r.photoKeys);
    await expect(getObjectBytes(s3FromEnv(), filesBucket(), p.key)).rejects.toThrow();
  });
});
