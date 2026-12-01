import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { and, eq } from 'drizzle-orm';
import { createDb, type Db, type DbOrTx, type Tx } from '../client';
import { custodyEvents, custodyLocations, goldLots, schemeVersions, schemes } from '../schema';
import { TEMPLATE_DB, adminUrl, urlFor } from './global-setup';

export interface TestDb {
  db: Db;
  pool: pg.Pool;
  url: string;
  drop(): Promise<void>;
}

async function withAdmin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** A fresh, fully migrated database for one test file. Call drop() in afterAll. */
export async function createTestDb(): Promise<TestDb> {
  const name = `mmgc_t_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  await withAdmin(async (c) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await c.query(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE_DB}`);
        return;
      } catch (e) {
        // 55006 = template busy (another clone in progress); retry briefly.
        if ((e as { code?: string }).code !== '55006' || attempt >= 40) throw e;
        await new Promise((r) => setTimeout(r, Math.min(1000, 100 + attempt * 50) + Math.random() * 100));
      }
    }
  });
  const url = urlFor(name);
  const { db, pool } = createDb(url, { max: 5 });
  let dropping = false;
  // pool.end() resolves once its clients are told to close, not when their sockets have closed. DROP … WITH (FORCE)
  // can then terminate a backend that is still closing (FATAL 57P01), which the pool re-emits as an 'error' event:
  // unhandled, that fails the whole vitest run although every test passed (seen in CI). Only that case is ignored.
  pool.on('error', (e: Error & { code?: string }) => {
    if (dropping && e.code === '57P01') return;
    throw e;
  });
  return {
    db,
    pool,
    url,
    async drop() {
      dropping = true;
      await pool.end();
      await withAdmin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    },
  };
}

/**
 * A complete scheme config v2 (every money rule chosen) — for tests that insert NATIVE loans, which the DB only allows
 * under a stored v2 version (trigger loans_native_scheme). Tested against the domain schema in schema.stage3a-review.test.ts.
 */
export const TEST_SCHEME_CONFIG_V2 = {
  schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 300, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30',
  annualToDaily: null, minimumDays: 15, graceDays: 7, penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE',
  penalFrom: 'GRACE_END', partMonthAsFull: null, partMonthCharge: null, partMonthAppliesOn: null, monthCounting: 'CALENDAR_FROM_LOAN_DATE',
  interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' }, firstStubCycle: null, roundingMode: 'PAISA',
  roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_BREAKDOWN_LINE', allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
  loanPerGramPaise: { '916': '500000' }, maxLtvBps: 7500, tenure: { unit: 'MONTHS', count: 12 }, minAmountPaise: null, maxAmountPaise: null,
  emiMethod: null,
} as const;

/** Inserts a GOLD scheme with version 1 = `config` (default TEST_SCHEME_CONFIG_V2). */
export async function insertTestScheme(db: Db, concernId: string, config: unknown = TEST_SCHEME_CONFIG_V2): Promise<{ schemeId: string; schemeVersion: number }> {
  const [s] = await db.insert(schemes).values({ code: `T${randomUUID().slice(0, 8).toUpperCase()}`, name: 'Test scheme', concernId, loanType: 'GOLD' }).returning();
  await db.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config });
  return { schemeId: s!.id, schemeVersion: 1 };
}

/**
 * Test-only (Stage 4): a gold lot as booking makes it — at its branch COUNTER, held by `holderStaffId`, with its INTAKE
 * custody event (weight source APPRAISAL), in ONE transaction (the DB refuses a lot without a first event at commit,
 * and loans.gold_lot_id needs that event in the transaction that sets it: insert the loan in `alsoInTx`). App code goes
 * through the custody kernel (recordIntakeInTx) instead.
 */
export async function insertTestGoldLot(
  db: DbOrTx,
  values: Omit<typeof goldLots.$inferInsert, 'location' | 'locationId' | 'holderStaffId' | 'lastEventSeq'>,
  opts: { holderStaffId: string; photoKeys?: string[]; alsoInTx?: (tx: Tx, lot: typeof goldLots.$inferSelect) => Promise<unknown> },
): Promise<typeof goldLots.$inferSelect> {
  return db.transaction(async (tx) => {
    const [counter] = await tx.select({ id: custodyLocations.id }).from(custodyLocations)
      .where(and(eq(custodyLocations.branchId, values.branchId), eq(custodyLocations.kind, 'COUNTER')));
    if (!counter) throw new Error('The branch has no COUNTER location');
    const [lot] = await tx.insert(goldLots).values({ ...values, location: 'COUNTER', locationId: counter.id, holderStaffId: opts.holderStaffId }).returning();
    const photos = opts.photoKeys ?? (lot!.referencePhotoKeys.length ? lot!.referencePhotoKeys : [`vault/gold-lots/${lot!.id}/reference/1.jpg`]);
    await tx.insert(custodyEvents).values({
      lotId: lot!.id, seq: 1, kind: 'INTAKE', fromKind: 'CUSTOMER', toKind: 'LOCATION', toLocationId: counter.id, toStaffId: opts.holderStaffId,
      weighedGrossMg: lot!.referenceGrossMg, weightSource: 'APPRAISAL', referenceGrossMg: lot!.referenceGrossMg, referenceNetMg: lot!.referenceNetMg,
      differenceMg: 0, toleranceMg: 0, withinTolerance: true, photoKeys: photos, recordedBy: opts.holderStaffId,
    });
    const [placed] = await tx.update(goldLots).set({ lastEventSeq: 1 }).where(eq(goldLots.id, lot!.id)).returning();
    if (opts.alsoInTx) await opts.alsoInTx(tx, placed!);
    return placed!;
  });
}
