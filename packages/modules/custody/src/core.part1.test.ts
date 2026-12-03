// Stage 4 contracts part 1: the kernel pieces booking needs now — custodySettings (tolerance 0 while unset, every other
// rule null), ensureCounterLocation and recordIntakeInTx (real DB).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, custodyEvents, custodyLocations, eq, goldLots, settings } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { SettingUnreadableError } from '@mmgc/platform';
import { makeStaff, seedBranch } from '@mmgc/platform/testing';
import { custodySettings, ensureCounterLocation, recordIntakeInTx } from './core';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('custodySettings', () => {
  it('while unset: tolerance 0 mg with toleranceSet false (decision 28 Nov), every other rule null, a sync conflict freezes (fail closed)', async () => {
    const s = await custodySettings(t.db);
    expect(s).toMatchObject({
      weightToleranceMg: 0, toleranceSet: false, handoverAlert: null, counterToLocker: null, unfreeze: null, audit: null, openingLots: null,
      transitAlert: null, runnerLocation: null, syncConflict: null, syncConflictFreezesLot: true, insuranceCheck: null,
    });
    expect(s.missing).toHaveLength(10);
  });
  it('reads what an MD saved; an unreadable stored value fails closed', async () => {
    await t.db.insert(settings).values([
      { key: 'custody.weightToleranceMg', version: 1, value: 10 },
      { key: 'custody.syncConflict', version: 1, value: { freezeLot: false } },
    ]);
    const s = await custodySettings(t.db);
    expect(s).toMatchObject({ weightToleranceMg: 10, toleranceSet: true, syncConflict: { freezeLot: false }, syncConflictFreezesLot: false });
    expect(s.missing).not.toContain('custody.weightToleranceMg');
    await t.db.insert(settings).values({ key: 'custody.weightToleranceMg', version: 2, value: -5 });
    await expect(custodySettings(t.db)).rejects.toBeInstanceOf(SettingUnreadableError);
    await t.db.insert(settings).values({ key: 'custody.weightToleranceMg', version: 3, value: 10 });
  });
});

describe('ensureCounterLocation + recordIntakeInTx (booking)', () => {
  it('the INTAKE puts a new lot at its branch counter, held by the appraiser, with the reference photos', async () => {
    const b = await seedBranch(t.db, 'IN');
    const appraiser = await makeStaff(t.db, { roles: ['APPRAISER'] });
    const checker = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
    const counter = await ensureCounterLocation(t.db, b.id);
    expect(await ensureCounterLocation(t.db, b.id)).toEqual(counter); // one per branch
    const [c] = await t.db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, b.id), eq(custodyLocations.kind, 'COUNTER')));
    expect(c!.id).toBe(counter.id);
    const r = await t.db.transaction(async (tx) => {
      const [lot] = await tx.insert(goldLots).values({
        lotNo: 'LOT500001', ownerKind: 'STOCK', branchId: b.id, referenceGrossMg: 10_250, referenceNetMg: 10_000,
        referencePhotoKeys: ['vault/gold-lots/x/reference/1.jpg'], location: 'COUNTER', locationId: counter.id, holderStaffId: appraiser.id,
      }).returning();
      const e = await recordIntakeInTx(tx, { ...checker.actor, deviceId: 'device-dddddddddddddddd' }, { lotId: lot!.id, holderStaffId: appraiser.id, photoKeys: lot!.referencePhotoKeys });
      await expect(recordIntakeInTx(tx, checker.actor, { lotId: lot!.id, holderStaffId: appraiser.id, photoKeys: ['x'] })).rejects.toThrow(/already/);
      return { lotId: lot!.id, e };
    });
    expect(r.e).toMatchObject({ seq: 1, differenceMg: 0, toleranceMg: 10, withinTolerance: true, frozen: false, freezeId: null });
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, r.lotId));
    expect(lot).toMatchObject({ location: 'COUNTER', locationId: counter.id, holderStaffId: appraiser.id, lastEventSeq: 1 });
    const [e] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.lotId, r.lotId));
    expect(e).toMatchObject({ kind: 'INTAKE', recordedBy: checker.id, deviceId: 'device-dddddddddddddddd', photoKeys: ['vault/gold-lots/x/reference/1.jpg'] });
  });
  it('refuses a lot with no photo', async () => {
    const b = await seedBranch(t.db, 'IP');
    const s = await makeStaff(t.db, { roles: ['APPRAISER'] });
    const counter = await ensureCounterLocation(t.db, b.id);
    await expect(t.db.transaction(async (tx) => {
      const [lot] = await tx.insert(goldLots).values({
        lotNo: 'LOT500002', ownerKind: 'STOCK', branchId: b.id, referenceGrossMg: 1_000, referenceNetMg: 1_000, location: 'COUNTER', locationId: counter.id, holderStaffId: s.id,
      }).returning();
      await recordIntakeInTx(tx, s.actor, { lotId: lot!.id, holderStaffId: s.id, photoKeys: [] });
    })).rejects.toThrow(/photo/);
  });
});
