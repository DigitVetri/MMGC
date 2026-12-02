// Track D: the gold position on a real DB — every lot held in exactly one line of each grouping, values at one approved
// rate day (worked examples), the drill-down behind every number, branch scope, permissions. Lots are built as booking
// makes them (appraisal + jewels + INTAKE + open loan) and moved with the test-only mover.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { todayIST } from '@mmgc/domain';
import { ForbiddenError, ValidationError } from '@mmgc/platform';
import { makeStaff } from '@mmgc/platform/testing';
import { approveRate, bookLot, flagFrozen, importedLoanWithoutLot, moveTo, setupDWorld, type BookedLot, type DWorld } from './test-support/d-world';
import { goldPosition, positionLots } from './position';
import type { GoldPosition } from './types';

let t: TestDb;
let w: DWorld;
let A: BookedLot;
let B: BookedLot;
let C: BookedLot;
let D: BookedLot;
const DAY = '2026-11-28';

beforeAll(async () => {
  t = await createTestDb();
  w = await setupDWorld(t.db);
  await approveRate(t.db, w, DAY, 916, 600_000n); // ₹6,000.00 / g
  await approveRate(t.db, w, DAY, 750, 490_050n); // ₹4,900.50 / g
  A = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 10_000, stone: 250 }] });
  await moveTo(t.db, w, A.lotId, { locker: w.locker1 });
  B = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 5_123 }, { purity: 750, net: 2_000 }], concern: 'B' });
  C = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 1_000 }] });
  await moveTo(t.db, w, C.lotId, 'RUNNER');
  D = await bookLot(t.db, w, { branch: 'b2', owner: 'STOCK', jewels: [{ purity: 916, net: 3_000 }] });
  await flagFrozen(t.db, w, D.lotId);
  await importedLoanWithoutLot(t.db, w, 'b1');
}, 120_000);
afterAll(async () => { await t.drop(); });

const byKey = <T extends { key: string }>(rows: T[]) => new Map(rows.map((r) => [r.key, r]));
const sums = (p: GoldPosition) => {
  const places = [...p.byLocation, p.inTransit, p.institutions];
  return [places, p.byConcern, p.byPurity, p.byStatus].map((g) => g.reduce((a, r) => a + r.netMg, 0));
};

describe('goldPosition (worked example, all branches)', () => {
  it('totals by location, concern, purity, status and frozen at the rate of the day', async () => {
    const p = await goldPosition(t.db, w.md.actor, { asOf: DAY });
    // 10_000 + 7_123 + 1_000 + 3_000 = 21_123 mg; 6_000_000 + (3_073_800 + 980_100) + 600_000 + 1_800_000 = 12_453_900 paise.
    expect(p.total).toMatchObject({ count: 4, netMg: 21_123, valuePaise: 12_453_900n });
    expect(p.rateDate).toBe(DAY);
    expect(sums(p)).toEqual([21_123, 21_123, 21_123, 21_123]);
    const loc = byKey(p.byLocation);
    expect(loc.get(`LOCATION:${w.locker1}`)).toMatchObject({ count: 1, netMg: 10_000, valuePaise: 6_000_000n });
    expect(loc.get(`LOCATION:${w.counter1}`)).toMatchObject({ count: 1, netMg: 7_123, valuePaise: 4_053_900n });
    expect(loc.get(`LOCATION:${w.counter2}`)).toMatchObject({ count: 1, netMg: 3_000 });
    expect(loc.get(`LOCATION:${w.locker2}`)).toMatchObject({ count: 0, netMg: 0 }); // every locker listed, even empty
    expect(loc.get(`LOCATION:${w.locker1}`)!.label).toBe('Locker 1 (L1) · HO branch');
    expect(p.inTransit).toMatchObject({ count: 1, netMg: 1_000, valuePaise: 600_000n });
    expect(p.institutions).toMatchObject({ count: 0, netMg: 0 });
    const con = byKey(p.byConcern);
    expect(con.get(`CONCERN:${w.concernA.id}`)).toMatchObject({ count: 2, netMg: 11_000, label: 'GRC concern (GRC)' });
    expect(con.get(`CONCERN:${w.concernB.id}`)).toMatchObject({ count: 1, netMg: 7_123 });
    expect(con.get('OWNER:STOCK')).toMatchObject({ count: 1, netMg: 3_000 });
    // 916: 10_000 + 5_123 + 1_000 + 3_000 = 19_123 mg → 6_000_000 + 3_073_800 + 600_000 + 1_800_000 = 11_473_800.
    expect(p.byPurity.map((r) => [r.key, r.count, r.netMg, r.valuePaise])).toEqual([['PURITY:916', 4, 19_123, 11_473_800n], ['PURITY:750', 1, 2_000, 980_100n]]);
    expect(p.byStatus.map((r) => [r.key, r.netMg])).toEqual([['STATUS:UNDER_LOAN', 18_123], ['STATUS:PLEDGED_OUT', 0], ['STATUS:FOR_SALE', 3_000]]);
    expect(p.frozen).toMatchObject({ count: 1, netMg: 3_000, valuePaise: 1_800_000n });
    expect(p.importedLoansWithoutLot).toBe(1);
  });
  it('today uses the latest approved day before it (shown with its date); before any rate there is no value', async () => {
    expect((await goldPosition(t.db, w.md.actor, { asOf: todayIST() })).rateDate).toBe(DAY);
    const none = await goldPosition(t.db, w.md.actor, { asOf: '2026-11-27' });
    expect(none.rateDate).toBeNull();
    expect(none.total).toMatchObject({ netMg: 21_123, valuePaise: null });
    expect(none.byLocation.find((r) => r.count > 0)!.valuePaise).toBeNull();
  });
});

describe('scope and permissions', () => {
  it('a Banker sees only their branch; asking for another branch is refused; an MD may narrow to one branch', async () => {
    const b1 = await goldPosition(t.db, w.banker.actor, { asOf: DAY });
    expect(b1.total).toMatchObject({ count: 3, netMg: 18_123 });
    expect(b1.byLocation.map((r) => r.key)).toEqual([`LOCATION:${w.counter1}`, `LOCATION:${w.locker1}`]);
    expect(b1.byLocation[1]!.label).toBe('Locker 1 (L1)'); // one branch: no branch name
    expect(b1.importedLoansWithoutLot).toBe(1);
    await expect(goldPosition(t.db, w.banker.actor, { asOf: DAY, branchId: w.b2 })).rejects.toBeInstanceOf(ForbiddenError);
    const b2 = await goldPosition(t.db, w.banker2.actor, { asOf: DAY });
    expect(b2.total).toMatchObject({ count: 1, netMg: 3_000 });
    expect(b2.importedLoansWithoutLot).toBe(0);
    expect((await goldPosition(t.db, w.md.actor, { asOf: DAY, branchId: w.b2 })).total.count).toBe(1);
    await expect(positionLots(t.db, w.banker.actor, { asOf: DAY, branchId: w.b2 })).rejects.toBeInstanceOf(ForbiddenError);
  });
  it('goldPosition.view only (MD, OH, Accounts, Banker, Compliance); never a future day', async () => {
    for (const who of [w.oh, w.accounts, w.compliance]) await expect(goldPosition(t.db, who.actor, { asOf: DAY })).resolves.toBeTruthy();
    for (const who of [w.locker, w.appraiser, w.runner, await makeStaff(t.db, { roles: ['OPERATIONS'] })]) {
      await expect(goldPosition(t.db, who.actor, { asOf: DAY })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(positionLots(t.db, who.actor, { asOf: DAY })).rejects.toBeInstanceOf(ForbiddenError);
    }
    await expect(goldPosition(t.db, w.md.actor, { asOf: '2999-01-01' })).rejects.toBeInstanceOf(ValidationError);
    await expect(goldPosition(t.db, w.md.actor, { asOf: '1-12-2026' })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('positionLots (the drill-down: the lots behind any number add up to it)', () => {
  it('by place, purity (its share), concern group, status, frozen, transit; pages of 50', async () => {
    const q = (f: Record<string, unknown>) => positionLots(t.db, w.md.actor, { asOf: DAY, ...f });
    const locker = await q({ place: `LOCATION:${w.locker1}` });
    expect(locker).toMatchObject({ total: 1, rows: [{ lotId: A.lotId, netMg: 10_000, valuePaise: 6_000_000n, status: 'UNDER_LOAN', frozen: false }] });
    expect(locker.rows[0]!.placeLabel).toBe('Locker 1 (L1) · HO branch');
    expect(locker.rows[0]!.loanSubHead).toMatch(/^G \d+$/);
    const p750 = await q({ purityPpt: 750 });
    expect(p750.rows.map((r) => [r.lotId, r.netMg, r.valuePaise])).toEqual([[B.lotId, 2_000, 980_100n]]); // only the 750 part of B
    expect((await q({ concernGroup: 'STOCK' })).rows.map((r) => r.lotId)).toEqual([D.lotId]);
    expect((await q({ concernId: w.concernA.id })).rows.map((r) => r.lotId).sort()).toEqual([A.lotId, C.lotId].sort());
    expect((await q({ status: 'FOR_SALE' })).rows.map((r) => r.lotId)).toEqual([D.lotId]);
    expect((await q({ frozen: true })).rows).toMatchObject([{ lotId: D.lotId, frozen: true }]);
    const transit = await q({ place: 'TRANSIT' });
    expect(transit.rows.map((r) => r.lotId)).toEqual([C.lotId]);
    expect(transit.rows[0]!.placeLabel).toContain('In transit');
    const all = await q({});
    expect(all.total).toBe(4);
    expect(all.rows.map((r) => r.lotNo)).toEqual([...all.rows.map((r) => r.lotNo)].sort());
    expect(all.rows.reduce((s, r) => s + r.netMg, 0)).toBe(21_123);
    expect((await q({ page: 2 })).rows).toEqual([]);
    await expect(q({ place: 'x'.repeat(61) })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('lots that cannot be valued are never valued (and never left out)', () => {
  it('a purity with no rate that day, and a reference not split by purity', async () => {
    const E = await bookLot(t.db, w, { jewels: [{ purity: 999, net: 2_000 }] });
    await moveTo(t.db, w, E.lotId, { locker: w.locker1 });
    // Jewels say 1.000 g of 916, the lot's reference is 0.900 g: −100 mg not split by purity, and no value.
    const F = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 1_000 }], referenceNetMg: 900 });
    const p = await goldPosition(t.db, w.md.actor, { asOf: DAY });
    expect(p.total).toMatchObject({ count: 6, netMg: 21_123 + 2_000 + 900, valuePaise: null });
    expect(sums(p)).toEqual(Array(4).fill(24_023));
    const pur = byKey(p.byPurity);
    expect(pur.get('PURITY:999')).toMatchObject({ netMg: 2_000, valuePaise: null });
    expect(pur.get('PURITY:916')).toMatchObject({ netMg: 20_123, valuePaise: 12_073_800n }); // + F's 1_000 mg line (600_000)
    expect(pur.get('PURITY:UNSPLIT')).toMatchObject({ count: 1, netMg: -100, valuePaise: null });
    expect(byKey(p.byLocation).get(`LOCATION:${w.locker1}`)).toMatchObject({ count: 2, netMg: 12_000, valuePaise: null });
    const unsplit = await positionLots(t.db, w.md.actor, { asOf: DAY, purityUnsplit: true });
    expect(unsplit.rows).toMatchObject([{ lotId: F.lotId, netMg: -100, valuePaise: null }]);
  });
});
