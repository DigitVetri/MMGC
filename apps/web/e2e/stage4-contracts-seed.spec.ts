import { expect, test } from '@playwright/test';
import { and, createDb, custodyEvents, custodyHandovers, eq, goldLots, settings, staff } from '@mmgc/db';
import { custodyConsistencyViolations } from '@mmgc/custody/kernel';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';
import { STAGE4_TEST_SETTINGS, seedBookedLotAt, seedStage4Settings } from './stage4-seed';

// Stage 4 contracts: the seeds the custody tracks build on put lots where they say, with a gap-free custody trail, and
// save every required setting; and every lot in the E2E database (the seeds' and any booked by other specs) is where its
// custody trail puts it — the kernel's consistency query, run by the gate. (Functional project only; no browser needed.)
test('seedStage4Settings saves every custody setting; seedBookedLotAt places lots at the counter, a locker (HO / B2) or a person; every lot matches its trail', async () => {
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
  try {
    await seedStage4Settings(db);
    for (const key of Object.keys(STAGE4_TEST_SETTINGS)) {
      expect((await db.select().from(settings).where(eq(settings.key, key))).length, key).toBeGreaterThan(0);
    }
    const counter = await seedBookedLotAt(db);
    const [c] = await db.select().from(goldLots).where(eq(goldLots.id, counter.lotId));
    expect(c).toMatchObject({ location: 'COUNTER', lastEventSeq: 1, frozen: false });
    const locker = await seedBookedLotAt(db, { at: 'LOCKER', branch: 'B2', lockerCode: 'L1' });
    const [locker2] = await db.select().from(staff).where(eq(staff.mobile, E2E.locker2.mobile));
    expect((await db.select().from(goldLots).where(eq(goldLots.id, locker.lotId)))[0]).toMatchObject({ location: 'LOCKER', holderStaffId: locker2!.id, lastEventSeq: 2 });
    const carried = await seedBookedLotAt(db, { at: 'STAFF', holderMobile: E2E.runner.mobile });
    const [runner] = await db.select().from(staff).where(eq(staff.mobile, E2E.runner.mobile));
    expect((await db.select().from(goldLots).where(eq(goldLots.id, carried.lotId)))[0]).toMatchObject({ location: 'STAFF', holderStaffId: runner!.id });
    expect(await db.select().from(custodyEvents).where(eq(custodyEvents.lotId, carried.lotId))).toHaveLength(2);
    expect(await db.select().from(custodyHandovers).where(and(eq(custodyHandovers.lotId, carried.lotId), eq(custodyHandovers.status, 'RECEIVED')))).toHaveLength(1);
    expect(await custodyConsistencyViolations(db)).toEqual([]);
  } finally {
    await pool.end();
  }
});
