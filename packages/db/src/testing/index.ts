import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { and, eq, sql } from 'drizzle-orm';
import { createDb, type Db, type DbOrTx, type Tx } from '../client';
import { approvals, custodyEvents, custodyHandovers, custodyLocations, counters, goldLots, loans, requests, schemeVersions, schemes, staff } from '../schema';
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
  penalFrom: 'GRACE_END', partMonthAsFull: null, partMonthCharge: null, partMonthAppliesOn: null, partMonthAfterByDays: null, monthCounting: 'CALENDAR_FROM_LOAN_DATE',
  interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' }, firstStubCycle: null, roundingMode: 'PAISA',
  roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_BREAKDOWN_LINE', allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
  loanPerGramPaise: { '916': '500000' }, maxLtvBps: 7500, tenure: { unit: 'MONTHS', count: 12 }, minAmountPaise: null, maxAmountPaise: null,
  emiMethod: null,
} as const;

/**
 * Stage 3b: TEST_SCHEME_CONFIG_V2 with the provisional standard choices (answers 3.1–3.6, 1.1 — the scheme editor's "Use the provisional
 * standard": penal from grace end, calendar months from the loan date, due on the loan day, rounding once per statement,
 * half to even, interest → penal → principal). The 3b tracks' tests and seeds use it (MMGC: "seeds and E2E use them");
 * 3a tests keep TEST_SCHEME_CONFIG_V2 so their figures do not move. Tested equal to the domain preset (schema.stage3b.test.ts).
 */
export const TEST_SCHEME_CONFIG_V2_MMGC = {
  ...TEST_SCHEME_CONFIG_V2,
  penalFrom: 'GRACE_END', monthCounting: 'CALENDAR_FROM_LOAN_DATE', interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' },
  roundingApplies: 'PER_STATEMENT', roundingTieBreak: 'HALF_EVEN', allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
} as const;

/** Inserts a GOLD scheme with version 1 = `config` (default TEST_SCHEME_CONFIG_V2). */
export async function insertTestScheme(db: Db, concernId: string, config: unknown = TEST_SCHEME_CONFIG_V2): Promise<{ schemeId: string; schemeVersion: number }> {
  const [s] = await db.insert(schemes).values({ code: `T${randomUUID().slice(0, 8).toUpperCase()}`, name: 'Test scheme', concernId, loanType: 'GOLD' }).returning();
  await db.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config });
  return { schemeId: s!.id, schemeVersion: 1 };
}

/**
 * Stage 3b: a complete EMI scheme config (schemaVersion 3, kind EMI — every field chosen; TEST values, not MMGC rules),
 * for tests that book non-gold loans (trigger loans_native_scheme). Tested against the domain schema (schema.stage3b.test.ts).
 */
export const TEST_EMI_SCHEME_CONFIG = {
  schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps: 1800, rateBasis: 'REDUCING_PER_ANNUM', tenureMonths: { min: 6, max: 36 },
  emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' }, firstEmi: { kind: 'ONE_MONTH_AFTER' }, brokenPeriodInterest: { kind: 'NONE' },
  rounding: { mode: 'RUPEE', tieBreak: 'HALF_EVEN', residualOn: 'LAST_INSTALMENT' },
  lateCharge: { kind: 'FIXED_PER_INSTALMENT', paise: '50000', graceDays: 3 }, bounceCharge: { kind: 'NONE' },
  foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'PERCENT_OF_OUTSTANDING', bps: 200 }, interest: 'TO_FORECLOSURE_DATE' },
  allocationOrder: ['FEES', 'INTEREST', 'PRINCIPAL'], minAmountPaise: null, maxAmountPaise: '50000000',
} as const;

/** Stage 3b: inserts a non-gold scheme (`loanType`) with version 1 = an EMI config (default TEST_EMI_SCHEME_CONFIG). */
export async function insertTestEmiScheme(
  db: Db, concernId: string, loanType: 'UNSECURED' | 'BIKE' | 'CAR', config: unknown = TEST_EMI_SCHEME_CONFIG,
): Promise<{ schemeId: string; schemeVersion: number }> {
  const [s] = await db.insert(schemes).values({ code: `E${randomUUID().slice(0, 8).toUpperCase()}`, name: 'Test EMI scheme', concernId, loanType }).returning();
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

/**
 * Test-only (Stage 4, seeds and DB tests): a received TRANSFER hand-over of a lot from where it is to `to` (a counter /
 * locker with the receiving person, or a person), with its HANDOVER event at the reference weight, in one transaction —
 * what the kernel does on a matched receipt. Giver and receiver are different people on different (made-up) devices.
 * App code goes through startHandover / receiveHandover.
 */
export async function moveTestGoldLot(
  db: DbOrTx,
  lotId: string,
  to: { locationId: string; staffId: string } | { staffId: string },
  opts: { giverStaffId: string },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [l] = await tx.select().from(goldLots).where(eq(goldLots.id, lotId)).for('update');
    if (!l) throw new Error('lot not found');
    const from = l.location === 'STAFF'
      ? { fromKind: 'STAFF' as const, fromLocationId: null, fromStaffId: l.holderStaffId! }
      : { fromKind: 'LOCATION' as const, fromLocationId: l.locationId!, fromStaffId: opts.giverStaffId };
    const toLoc = 'locationId' in to ? to.locationId : null;
    const toSide = { toKind: toLoc ? ('LOCATION' as const) : ('STAFF' as const), toLocationId: toLoc, toStaffId: to.staffId };
    const [n] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, 'custody.handover'))
      .returning({ v: counters.nextValue });
    const [h] = await tx.insert(custodyHandovers).values({
      ref: `HO${String(n!.v - 1).padStart(6, '0')}`, lotId, purpose: 'TRANSFER', ...from, ...toSide, giverDeviceId: 'seed-device-giver-0001',
      referenceGrossMg: l.referenceGrossMg, referenceNetMg: l.referenceNetMg,
    }).returning();
    const [e] = await tx.insert(custodyEvents).values({
      lotId, seq: l.lastEventSeq + 1, kind: 'HANDOVER', handoverId: h!.id, ...from, ...toSide, weighedGrossMg: l.referenceGrossMg, weightSource: 'SCALE',
      referenceGrossMg: l.referenceGrossMg, referenceNetMg: l.referenceNetMg, differenceMg: 0, toleranceMg: 0, withinTolerance: true,
      photoKeys: l.referencePhotoKeys.length ? l.referencePhotoKeys : [`vault/gold-lots/${lotId}/reference/1.jpg`], deviceId: 'seed-device-receiver-01',
      recordedBy: to.staffId,
    }).returning();
    let location: 'STAFF' | 'COUNTER' | 'LOCKER' = 'STAFF';
    if (toLoc) location = (await tx.select({ kind: custodyLocations.kind }).from(custodyLocations).where(eq(custodyLocations.id, toLoc)))[0]!.kind as 'LOCKER';
    await tx.update(goldLots).set({ location, locationId: toLoc, holderStaffId: to.staffId, lastEventSeq: e!.seq }).where(eq(goldLots.id, lotId));
    await tx.update(custodyHandovers).set({
      status: 'RECEIVED', receivedBy: to.staffId, receivedDeviceId: 'seed-device-receiver-01', receivedAt: new Date(), receiveEventId: e!.id,
    }).where(eq(custodyHandovers.id, h!.id));
  });
}

/**
 * Stage 3b (review I2): assigns a scheme version + opening anchor to an imported loan the way the DB allows it — a
 * COMPLETED IMPORTED_SCHEME_ASSIGN request raised by `raisedBy` and approved (MD_CONFIRM) by another person `decidedBy`,
 * then the loan update, in one transaction. Track A's service does the same through the workflow.
 */
export async function assignTestImportedScheme(
  db: DbOrTx,
  a: { loanId: string; schemeId: string; schemeVersion: number; openingAnchor: 'AS_OF_DATE' | 'ORIGINAL_LOAN_DATE'; raisedBy: string; decidedBy: string },
): Promise<{ requestId: string }> {
  return db.transaction(async (tx) => {
    const [l] = await tx.select({ customerId: loans.customerId }).from(loans).where(eq(loans.id, a.loanId));
    const [s] = await tx.select({ branchId: staff.branchId }).from(staff).where(eq(staff.id, a.raisedBy));
    const [r] = await tx.insert(requests).values({
      ref: `REQ${randomUUID().replace(/\D/g, '').slice(0, 9).padEnd(9, '0')}`, type: 'IMPORTED_SCHEME_ASSIGN', chainVersion: 1, customerId: l!.customerId,
      branchId: s!.branchId!, status: 'COMPLETED', loanId: a.loanId, raisedBy: a.raisedBy, closedAt: new Date(),
      data: { loanId: a.loanId, schemeId: a.schemeId, schemeVersion: a.schemeVersion, openingAnchor: a.openingAnchor, reason: 'Test assignment' },
    }).returning();
    await tx.insert(approvals).values({
      requestId: r!.id, round: 1, stepCode: 'MD_CONFIRM', stepKind: 'APPROVE', decision: 'APPROVED', decidedBy: a.decidedBy, raiserStaffId: a.raisedBy,
    });
    await tx.update(loans).set({ schemeId: a.schemeId, schemeVersion: a.schemeVersion, openingAnchor: a.openingAnchor }).where(eq(loans.id, a.loanId));
    return { requestId: r!.id };
  });
}

/**
 * Writes loan columns with the row guards switched off for this transaction only — for read-side tests of rows the
 * guards now refuse (e.g. an imported loan carrying a scheme version with assumed rules, or a scheme without its
 * anchor). Never for a money path.
 */
export async function forceTestLoanColumns(db: DbOrTx, loanId: string, values: Partial<typeof loans.$inferInsert>): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.update(loans).set(values).where(eq(loans.id, loanId));
  });
}
