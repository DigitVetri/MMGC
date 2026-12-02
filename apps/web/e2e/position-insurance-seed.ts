// Stage 4 track D: E2E seeds for the gold position and the insurance check — every Stage 4 setting saved (test values),
// an approved 916 rate for today, and a booked lot in a fresh locker of HO (so the locker line is this spec's own).
import { randomUUID } from 'node:crypto';
import { and, createDb, eq, goldRates, staff, type Db } from '@mmgc/db';
import { todayIST } from '@mmgc/domain';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';
import { seedBookedLotAt, seedStage4Settings, type SeededLot } from './stage4-seed';

export async function withE2eDb<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
  try {
    return await fn(db);
  } finally {
    await pool.end();
  }
}

/** An approved 916 rate for today (₹6,000.00 / g) unless one exists. */
export async function ensureTodayRate(db: Db): Promise<void> {
  const today = todayIST();
  const has = await db.select({ id: goldRates.id }).from(goldRates).where(and(eq(goldRates.rateDate, today), eq(goldRates.purity, 916), eq(goldRates.status, 'APPROVED')));
  if (has.length) return;
  const [md1] = await db.select().from(staff).where(eq(staff.mobile, E2E.md1.mobile));
  const [md2] = await db.select().from(staff).where(eq(staff.mobile, E2E.md2.mobile));
  await db.insert(goldRates).values({ rateDate: today, purity: 916, ratePaisePerGram: 600_000n, status: 'APPROVED', proposedBy: md1!.id, decidedBy: md2!.id, decidedAt: new Date() });
}

export interface PositionSeed extends SeededLot {
  lockerCode: string;
  lockerLabel: string;
}

/** A lot of 10.000 g net (916) in a new HO locker "PI<run>", with today's rate and the Stage 4 settings saved. */
export async function seedPositionWorld(): Promise<PositionSeed> {
  return withE2eDb(async (db) => {
    await seedStage4Settings(db);
    await ensureTodayRate(db);
    const lockerCode = `PI${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
    const lot = await seedBookedLotAt(db, { at: 'LOCKER', lockerCode, branch: 'HO' });
    return { ...lot, lockerCode, lockerLabel: `Locker ${lockerCode} (${lockerCode})` };
  });
}
