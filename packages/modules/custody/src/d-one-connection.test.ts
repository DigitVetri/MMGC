// Track D: inside a transaction `db` is ONE pg connection, and pg refuses overlapping queries on one client
// (deprecated in pg 8, an error in pg 9 — see the kernel's custodySettings). D's services are called inside
// transactions (the daily check, C's pickup check, an export), so every D read must run one query at a time there.
// This counts the queries in flight on each pg client while D's work runs in a transaction; the most is 1.
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, custodyHandovers, eq } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { approveRate, bookLot, moveTo, saveSetting, setupDWorld, TEST_LABELS, type BookedLot, type DWorld } from './test-support/d-world';
import { insuranceOverview } from './d-insurance-read';
import { savePolicy } from './insurance';
import { checkTransitCover, insuranceComparisonNow, runInsuranceCheck } from './insurance-check';
import { goldPosition, positionLots } from './position';
import { exportPosition } from './position-export';

let t: TestDb;
let w: DWorld;
let C: BookedLot;
const at = (day: string) => new Date(`${day}T06:00:00+05:30`);

beforeAll(async () => {
  t = await createTestDb();
  w = await setupDWorld(t.db);
  const r = await approveRate(t.db, w, '2026-11-28', 916, 600_000n);
  const A = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 10_000 }], bookingRates: { 916: r } });
  await moveTo(t.db, w, A.lotId, { locker: w.locker1 });
  C = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 1_000 }], bookingRates: { 916: r } });
  await moveTo(t.db, w, C.lotId, 'RUNNER');
  await saveSetting(t.db, 'insurance.check', { valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: 90 });
  await savePolicy(t.db, w.md.actor, {
    insurer: 'New India', policyNo: 'P-ONE', coverPaise: '1000', scope: 'LOCATIONS', locationIds: [w.locker1], validFrom: '2026-04-01', validTo: '2027-03-31',
  });
  await savePolicy(t.db, w.md.actor, {
    insurer: 'New India', policyNo: 'P-ROAD', coverPaise: '1000', scope: 'IN_TRANSIT', locationIds: null, branchId: w.b1, validFrom: '2026-04-01', validTo: '2027-03-31',
  });
}, 120_000);
afterAll(async () => { await t.drop(); });

/** The most queries ever in flight at once on one pg client while `fn` runs. */
async function maxInFlightPerClient(fn: () => Promise<unknown>): Promise<number> {
  const original = pg.Client.prototype.query;
  const inFlight = new WeakMap<object, number>();
  let max = 0;
  const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const n = (inFlight.get(this) ?? 0) + 1;
    inFlight.set(this, n);
    max = Math.max(max, n);
    const done = () => inFlight.set(this, (inFlight.get(this) ?? 1) - 1);
    const out = (original as (...a: unknown[]) => unknown).apply(this, args);
    if (out && typeof (out as Promise<unknown>).then === 'function') return (out as Promise<unknown>).finally(done);
    done();
    return out;
  } as never);
  try { await fn(); } finally { spy.mockRestore(); }
  return max;
}
afterEach(() => { vi.restoreAllMocks(); });

const BASES = ['METAL_VALUE_LATEST_APPROVED_RATE', 'METAL_VALUE_BOOKING_RATE', 'LOAN_PRINCIPAL_OUTSTANDING'] as const;
const useBasis = (valuationBasis: (typeof BASES)[number]) =>
  saveSetting(t.db, 'insurance.check', { valuationBasis, expiryWarningDays: 30, earlyWarningPercentOfCover: 90 });
const pickupOfC = async () => (await t.db.select({ id: custodyHandovers.id }).from(custodyHandovers)
  .where(and(eq(custodyHandovers.lotId, C.lotId), eq(custodyHandovers.toKind, 'STAFF'))))[0]!.id;

describe('D reads run one query at a time on a transaction', () => {
  it('the spy sees overlap when there is some (guards the guard)', async () => {
    expect(await maxInFlightPerClient(() => t.db.transaction(async (tx) => {
      await Promise.all([tx.execute('select 1'), tx.execute('select 2')]);
    }))).toBe(2);
  });
  // I3: every valuation basis — LOAN_PRINCIPAL_OUTSTANDING reads balances through deriveLoanBalances (customers).
  describe.each(BASES)('valuation basis %s', (basis) => {
    it('the daily check (its own transaction)', async () => {
      await useBasis(basis);
      expect(await maxInFlightPerClient(() => runInsuranceCheck(t.db, at('2026-12-01')))).toBe(1);
    });
    it('the pickup check inside the caller’s transaction', async () => {
      await useBasis(basis);
      const h = await pickupOfC();
      expect(await maxInFlightPerClient(() => t.db.transaction((tx) => checkTransitCover(tx, { handoverId: h, now: at('2026-12-02') })))).toBe(1);
    });
    it('the insurance screen’s live comparison inside a transaction', async () => {
      await useBasis(basis);
      expect(await maxInFlightPerClient(() => t.db.transaction((tx) => insuranceComparisonNow(tx, w.md.actor)))).toBe(1);
    });
  });
  it('the position, its lots, the export and the insurance screen inside a transaction', async () => {
    await useBasis('METAL_VALUE_LATEST_APPROVED_RATE');
    expect(await maxInFlightPerClient(() => t.db.transaction(async (tx) => {
      await goldPosition(tx, w.md.actor, { asOf: '2026-12-01' });
      await positionLots(tx, w.md.actor, { asOf: '2026-12-01' });
      await exportPosition(tx, w.md.actor, { asOf: '2026-12-01', labels: TEST_LABELS });
      await insuranceOverview(tx, w.md.actor, '2026-12-01');
      await insuranceComparisonNow(tx, w.md.actor);
    }))).toBe(1);
  });
});

/** How many queries run while `fn` runs. */
async function queriesDuring(fn: () => Promise<unknown>): Promise<number> {
  const original = pg.Client.prototype.query;
  let n = 0;
  const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    n += 1;
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as never);
  try { await fn(); } finally { spy.mockRestore(); }
  return n;
}

let rate750: string | undefined;
describe('the pickup check under C’s locks reads only the gold on the road (I4)', () => {
  it.each(BASES)('%s: lots in counters and lockers add no query to the pickup check', async (basis) => {
    await useBasis(basis);
    const h = await pickupOfC();
    let day = 10;
    const pickup = () => t.db.transaction((tx) => checkTransitCover(tx, { handoverId: h, now: at(`2026-12-${day++}`) }));
    await pickup(); // warm: the first run of a day raises items
    const before = await queriesDuring(pickup);
    rate750 ??= await approveRate(t.db, w, '2026-11-28', 750, 450_000n);
    const r = rate750;
    for (let i = 0; i < 3; i++) {
      const x = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 2_000 }, { purity: 750, net: 1_000 }], bookingRates: { 750: r } });
      await moveTo(t.db, w, x.lotId, { locker: w.locker1 });
    }
    await bookLot(t.db, w, { jewels: [{ purity: 916, net: 500 }], branch: 'b2' }); // at branch 2's counter
    // On the road for branch 2: no all-branch transit policy exists (only branch 1's), so branch 1's pickup does not need it.
    const y = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 700 }], branch: 'b2' });
    await moveTo(t.db, w, y.lotId, 'RUNNER');
    expect(await queriesDuring(pickup)).toBe(before);
  });
});
