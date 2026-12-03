// Stage 5 contracts: the kernel's COLLECTION (a takeover lot's first event, by the runner, from the external lender,
// compared at the takeover collection tolerance — toleranceOverrideMg, COLLECTION only) and its release-gate check.
// Boundaries: |d| = tolerance → no freeze; tolerance + 1 mg → freeze in the same transaction, both signs (PDF §7.2 step 4).
import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customers, eq, goldLotFreezes, goldLots, type Tx } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { collectionToleranceMg } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import { custodyConsistencyViolations, recordCustodyEventInTx, registerReleaseGate } from './core';
import { setupCustodyWorld, withPerson, type CustodyWorld } from './test-support/world';

let t: TestDb;
let w: CustodyWorld;
let customerId: string;
const PHOTO = ['vault/gold-lots/x/custody/y/1.jpg'];
const NO_GEO = { status: 'NOT_REQUIRED' as const };
const LENDER = { kind: 'EXTERNAL_LENDER' as const, locationId: null, staffId: null };
/** Lots the test gate authorises for TAKEOVER_COLLECTION (track C's takeoverReleaseGate in production). */
const collectable = new Set<string>();

beforeAll(async () => {
  t = await createTestDb();
  w = await setupCustodyWorld(t.db);
  customerId = (await t.db.insert(customers).values({ cid: 'CID9500', branchId: w.branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning())[0]!.id;
  registerReleaseGate(async (_tx, i) => (i.purpose === 'TAKEOVER_COLLECTION' && collectable.has(i.lotId) ? { requestId: null, jewelIds: null } : null));
});
afterAll(async () => { await t.drop(); });

/** A takeover lot (receipt gross 10.000 g) inserted with the runner, as track C does before the COLLECTION. */
async function takeoverLot(tx: Tx, gate = true) {
  const [lot] = await tx.insert(goldLots).values({
    lotNo: `LOT${randomInt(100_000_000, 999_999_999)}`, ownerKind: 'TAKEOVER', customerId, branchId: w.branchId, referenceGrossMg: 10_000, referenceNetMg: 9_600,
    location: 'STAFF', holderStaffId: w.runner.id, createdBy: w.runner.id,
  }).returning();
  if (gate) collectable.add(lot!.id);
  return lot!.id;
}
const collect = (tx: Tx, lotId: string, weighed: number, toleranceOverrideMg: number | null | undefined) => recordCustodyEventInTx(tx, w.runner.actor, {
  lotId, kind: 'COLLECTION', from: LENDER, to: withPerson(w.runner.id), weighedGrossMg: weighed, photoKeys: PHOTO, geo: NO_GEO, toleranceOverrideMg,
});

describe('COLLECTION (Stage 5 kernel hook)', () => {
  it('tolerance = the lower of mg and % of the receipt gross (domain): 1 000 mg vs 2 % of 10 000 mg = 200 mg → 200 mg', () => {
    expect(collectionToleranceMg(10_000, { mg: 1_000, bps: 200 })).toBe(200);
    expect(collectionToleranceMg(100_000, { mg: 1_000, bps: 200 })).toBe(1_000); // 2 % of 100 g = 2 000 mg > 1 000 mg
  });
  it.each([
    [200, false], [-200, false], [201, true], [-201, true], [0, false],
  ])('a difference of %i mg at tolerance 200 mg → frozen %s, in the same transaction', async (d, frozen) => {
    const { lotId, r } = await t.db.transaction(async (tx) => {
      const lotId = await takeoverLot(tx);
      return { lotId, r: await collect(tx, lotId, 10_000 + d, 200) };
    });
    expect(r).toMatchObject({ seq: 1, differenceMg: d, toleranceMg: 200, withinTolerance: !frozen, frozen });
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, lotId));
    expect(lot).toMatchObject({ frozen, location: 'STAFF', holderStaffId: w.runner.id, lastEventSeq: 1, ownerKind: 'TAKEOVER' });
    expect((await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lotId))).length).toBe(frozen ? 1 : 0);
  });
  it('needs its own tolerance; no other kind may override the custody tolerance', async () => {
    await expect(t.db.transaction(async (tx) => collect(tx, await takeoverLot(tx), 10_000, null))).rejects.toThrow(ValidationError);
    await expect(t.db.transaction(async (tx) => {
      const lotId = await takeoverLot(tx);
      await collect(tx, lotId, 10_000, 100);
      return recordCustodyEventInTx(tx, w.runner.actor, {
        lotId, kind: 'HANDOVER', from: withPerson(w.runner.id), to: withPerson(w.oh.id), weighedGrossMg: 10_000, photoKeys: PHOTO, geo: NO_GEO, toleranceOverrideMg: 100,
      });
    })).rejects.toThrow('Only a collection from a lender uses its own tolerance.');
  });
  it('is refused unless the takeover\'s release gate authorises it, and only by the runner holding the lot', async () => {
    await expect(t.db.transaction(async (tx) => collect(tx, await takeoverLot(tx, false), 10_000, 100))).rejects.toThrow('not ready for its gold to be collected');
    await expect(t.db.transaction(async (tx) => {
      const lotId = await takeoverLot(tx);
      return recordCustodyEventInTx(tx, w.oh.actor, {
        lotId, kind: 'COLLECTION', from: LENDER, to: withPerson(w.runner.id), weighedGrossMg: 10_000, photoKeys: PHOTO, geo: NO_GEO, toleranceOverrideMg: 100,
      });
    })).rejects.toThrow(ValidationError);
  });
  it('leaves every lot consistent (every gram traceable)', async () => {
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});
