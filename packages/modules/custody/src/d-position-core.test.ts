// Track D: the pure gold-position core. "Every gram traceable": for any set of lots, Σ net by location (+ in transit +
// institutions) = Σ by status = Σ by concern = Σ by purity (+ the unsplit row) = the total; values add up the same way
// whenever every part could be valued. Worked examples carry the arithmetic in comments.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ApprovedGoldRate, GoldLotStatus } from '@mmgc/domain';
import {
  POSITION_STATUSES, buildGoldPosition, lotShare, positionLotMatches, valueLot, type PositionLotData, type PositionRates,
} from './d-position-core';

const L1 = '00000000-0000-4000-8000-0000000000a1';
const L2 = '00000000-0000-4000-8000-0000000000a2';
const C1 = '00000000-0000-4000-8000-0000000000c1';
const C2 = '00000000-0000-4000-8000-0000000000c2';
const RUNNER = '00000000-0000-4000-8000-0000000000f1';

const rate = (purity: number, paisePerGram: bigint, rateDate = '2026-12-01'): ApprovedGoldRate => ({ id: `r${purity}`, purity, rateDate, ratePaisePerGram: paisePerGram });
const rates = (...r: ApprovedGoldRate[]): PositionRates => ({ rateDate: r[0]?.rateDate ?? null, rates: r });

let n = 0;
function lot(p: Partial<PositionLotData> & Pick<PositionLotData, 'lines'>): PositionLotData {
  n += 1;
  const net = p.lines.reduce((a, l) => a + l.netMg, 0);
  return {
    lotId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, lotNo: `LOT${String(n).padStart(6, '0')}`, branchId: 'b1',
    location: 'LOCKER', locationId: L1, holderStaffId: null, holderName: null, status: 'UNDER_LOAN', frozen: false, ownerKind: 'LOAN',
    concernId: C1, loanSubHead: `GRC ${n}`, referenceNetMg: net, ...p,
  };
}

describe('valueLot (worked examples, valueGold rounding half-up per purity)', () => {
  it('one purity: 10.000 g of 916 at ₹6,000.00/g = 10_000 × 600_000 ÷ 1000 = 6_000_000 paise (₹60,000.00)', () => {
    const v = valueLot(lot({ lines: [{ purityPpt: 916, netMg: 10_000, grossMg: 10_500, jewelCount: 2 }] }), rates(rate(916, 600_000n)));
    expect(v.valuePaise).toBe(6_000_000n);
    expect(v.lineValues.get(916)).toBe(6_000_000n);
    expect(v.unsplitMg).toBe(0);
  });
  it('two purities: 5.123 g of 916 → 5_123 × 600_000 ÷ 1000 = 3_073_800; 2.000 g of 750 at 490_050 → 980_100; total 4_053_900', () => {
    const v = valueLot(lot({ lines: [{ purityPpt: 916, netMg: 5_123, grossMg: 5_200, jewelCount: 1 }, { purityPpt: 750, netMg: 2_000, grossMg: 2_000, jewelCount: 1 }] }),
      rates(rate(916, 600_000n), rate(750, 490_050n)));
    expect(v.lineValues.get(916)).toBe(3_073_800n);
    expect(v.lineValues.get(750)).toBe(980_100n);
    expect(v.valuePaise).toBe(4_053_900n);
  });
  it('rounding: 500 mg at 1_001 paise/g = 500_500 ÷ 1000 = 500.5 → 501; 1_001 mg at 333_333 = 333_666.333 → 333_666', () => {
    expect(valueLot(lot({ lines: [{ purityPpt: 916, netMg: 500, grossMg: 500, jewelCount: 1 }] }), rates(rate(916, 1_001n))).valuePaise).toBe(501n);
    expect(valueLot(lot({ lines: [{ purityPpt: 916, netMg: 1_001, grossMg: 1_001, jewelCount: 1 }] }), rates(rate(916, 333_333n))).valuePaise).toBe(333_666n);
  });
  it('no approved rate at all → no value (never invented)', () => {
    const v = valueLot(lot({ lines: [{ purityPpt: 916, netMg: 1_000, grossMg: 1_000, jewelCount: 1 }] }), { rateDate: null, rates: [] });
    expect(v.valuePaise).toBeNull();
    expect(v.lineValues.get(916)).toBeNull();
  });
  it('a purity without a rate that day → the lot has no value; the purity that has one is still valued', () => {
    const v = valueLot(lot({ lines: [{ purityPpt: 916, netMg: 1_000, grossMg: 1_000, jewelCount: 1 }, { purityPpt: 750, netMg: 1_000, grossMg: 1_000, jewelCount: 1 }] }),
      rates(rate(916, 600_000n)));
    expect(v.lineValues.get(916)).toBe(600_000n);
    expect(v.lineValues.get(750)).toBeNull();
    expect(v.valuePaise).toBeNull();
  });
  it('a corrected reference (Σ lines ≠ reference net): the difference is "not split by purity" and the lot has no value', () => {
    // Lines say 10.000 g; the reference was corrected to 9.800 g → unsplit −200 mg.
    const v = valueLot(lot({ lines: [{ purityPpt: 916, netMg: 10_000, grossMg: 10_000, jewelCount: 1 }], referenceNetMg: 9_800 }), rates(rate(916, 600_000n)));
    expect(v.unsplitMg).toBe(-200);
    expect(v.valuePaise).toBeNull();
    // A lot with no lines at all: everything is unsplit.
    const w = valueLot(lot({ lines: [], referenceNetMg: 4_000 }), rates(rate(916, 600_000n)));
    expect(w.unsplitMg).toBe(4_000);
    expect(w.valuePaise).toBeNull();
  });
});

describe('buildGoldPosition', () => {
  it('worked example: a locker, the counter, a runner; two concerns; a frozen lot; a stock lot', () => {
    const lots = [
      lot({ lines: [{ purityPpt: 916, netMg: 10_000, grossMg: 10_200, jewelCount: 2 }] }), // L1, C1, 6_000_000
      lot({ lines: [{ purityPpt: 750, netMg: 2_000, grossMg: 2_000, jewelCount: 1 }], locationId: L2, location: 'COUNTER', concernId: C2, frozen: true }), // 980_100
      lot({ lines: [{ purityPpt: 916, netMg: 1_000, grossMg: 1_000, jewelCount: 1 }], location: 'STAFF', locationId: null, holderStaffId: RUNNER, holderName: 'Ravi' }), // 600_000
      lot({ lines: [{ purityPpt: 916, netMg: 3_000, grossMg: 3_000, jewelCount: 1 }], ownerKind: 'STOCK', concernId: null, loanSubHead: null, status: 'FOR_SALE' }), // 1_800_000
    ];
    const p = buildGoldPosition({
      asOf: '2026-12-01', rates: rates(rate(916, 600_000n), rate(750, 490_050n)), lots,
      locations: [{ id: L1, label: 'L1 · Main locker' }, { id: L2, label: 'COUNTER · Counter' }, { id: '00000000-0000-4000-8000-0000000000a3', label: 'L3 · Empty' }],
      concernLabels: new Map([[C1, 'Gold concern'], [C2, 'Max concern']]), purityLabel: (ppt) => `${ppt}`, importedLoansWithoutLot: 3,
    });
    // Total: 10_000 + 2_000 + 1_000 + 3_000 = 16_000 mg; 6_000_000 + 980_100 + 600_000 + 1_800_000 = 9_380_100 paise.
    expect(p.total).toMatchObject({ count: 4, netMg: 16_000, valuePaise: 9_380_100n });
    expect(p.rateDate).toBe('2026-12-01');
    expect(p.importedLoansWithoutLot).toBe(3);
    expect(p.byLocation.map((r) => [r.key, r.count, r.netMg, r.valuePaise])).toEqual([
      [`LOCATION:${L1}`, 2, 13_000, 7_800_000n],
      [`LOCATION:${L2}`, 1, 2_000, 980_100n],
      ['LOCATION:00000000-0000-4000-8000-0000000000a3', 0, 0, 0n], // every locker is listed, even an empty one
    ]);
    expect(p.inTransit).toMatchObject({ key: 'TRANSIT', count: 1, netMg: 1_000, valuePaise: 600_000n });
    expect(p.institutions).toMatchObject({ key: 'INSTITUTION', count: 0, netMg: 0, valuePaise: 0n });
    expect(p.byConcern.map((r) => [r.key, r.netMg])).toEqual([[`CONCERN:${C1}`, 11_000], [`CONCERN:${C2}`, 2_000], ['OWNER:STOCK', 3_000]]);
    expect(p.byPurity.map((r) => [r.key, r.count, r.netMg, r.valuePaise])).toEqual([
      ['PURITY:916', 3, 14_000, 8_400_000n], ['PURITY:750', 1, 2_000, 980_100n],
    ]);
    expect(p.byStatus.map((r) => [r.key, r.netMg])).toEqual([['STATUS:UNDER_LOAN', 13_000], ['STATUS:PLEDGED_OUT', 0], ['STATUS:FOR_SALE', 3_000]]);
    expect(p.frozen).toMatchObject({ count: 1, netMg: 2_000, valuePaise: 980_100n });
  });

  it('no approved rate: every value is null and rateDate is null', () => {
    const p = buildGoldPosition({
      asOf: '2026-12-01', rates: { rateDate: null, rates: [] }, lots: [lot({ lines: [{ purityPpt: 916, netMg: 1_000, grossMg: 1_000, jewelCount: 1 }] })],
      locations: [{ id: L1, label: 'L1' }], concernLabels: new Map(), purityLabel: String, importedLoansWithoutLot: 0,
    });
    expect(p.rateDate).toBeNull();
    expect(p.total.valuePaise).toBeNull();
    expect(p.byLocation[0]!.valuePaise).toBeNull();
    expect(p.total.netMg).toBe(1_000);
  });

  it('a lot at an unexpected place (not a counter / locker in scope) still counts, on its own row', () => {
    const p = buildGoldPosition({
      asOf: '2026-12-01', rates: { rateDate: null, rates: [] }, lots: [lot({ lines: [{ purityPpt: 916, netMg: 1_000, grossMg: 1_000, jewelCount: 1 }], location: 'CUSTOMER', locationId: null })],
      locations: [], concernLabels: new Map(), purityLabel: String, importedLoansWithoutLot: 0,
    });
    expect(p.byLocation.map((r) => [r.key, r.netMg])).toEqual([['OTHER:CUSTOMER', 1_000]]);
  });
});

// ---------------------------------------------------------------- property: every gram traceable

const STATUSES: GoldLotStatus[] = ['UNDER_LOAN', 'PLEDGED_OUT', 'FOR_SALE'];
const lineArb = fc.record({ purityPpt: fc.constantFrom(999, 916, 750, 585), netMg: fc.integer({ min: 1, max: 500_000 }), grossMg: fc.constant(1), jewelCount: fc.constant(1) });
const lotArb = fc.record({
  lines: fc.uniqueArray(lineArb, { selector: (l) => l.purityPpt, maxLength: 4 }),
  where: fc.constantFrom('L1', 'L2', 'STAFF', 'INSTITUTION'),
  status: fc.constantFrom(...STATUSES),
  frozen: fc.boolean(),
  owner: fc.constantFrom('C1', 'C2', 'STOCK', 'PLEDGE', 'NONE'),
  correction: fc.integer({ min: -100, max: 100 }),
}).map((x) => {
  const net = x.lines.reduce((a, l) => a + l.netMg, 0);
  const referenceNetMg = Math.max(1, net + (x.lines.length === 0 ? 1_000 : x.correction));
  return lot({
    lines: x.lines.map((l) => ({ ...l, grossMg: l.netMg })), referenceNetMg, status: x.status, frozen: x.frozen,
    location: x.where === 'STAFF' ? 'STAFF' : x.where === 'INSTITUTION' ? 'INSTITUTION' : 'LOCKER',
    locationId: x.where === 'L1' ? L1 : x.where === 'L2' ? L2 : null, holderStaffId: x.where === 'STAFF' ? RUNNER : null,
    ownerKind: x.owner === 'STOCK' ? 'STOCK' : x.owner === 'PLEDGE' ? 'PLEDGE' : 'LOAN',
    concernId: x.owner === 'C1' ? C1 : x.owner === 'C2' ? C2 : null,
  });
});
const sum = (rows: { netMg: number }[]) => rows.reduce((a, r) => a + r.netMg, 0);
const sumV = (rows: { valuePaise: bigint | null }[]) => rows.reduce<bigint | null>((a, r) => (a === null || r.valuePaise === null ? null : a + r.valuePaise), 0n);

describe('partial valuation (I2): a group keeps the value of its valued lots and counts the rest', () => {
  it('10.000 g of 916 at 600_000 → 6_000_000 valued; 1.000 g of 750 with no rate → not valued: at least 6_000_000, 1 lot not valued', () => {
    const a = lot({ lines: [{ purityPpt: 916, netMg: 10_000, grossMg: 10_000, jewelCount: 1 }] });
    const b = lot({ lines: [{ purityPpt: 750, netMg: 1_000, grossMg: 1_000, jewelCount: 1 }] });
    const p = buildGoldPosition({
      asOf: '2026-12-01', rates: rates(rate(916, 600_000n)), lots: [a, b], locations: [{ id: L1, label: 'L1' }], concernLabels: new Map(),
      purityLabel: String, importedLoansWithoutLot: 0,
    });
    expect(p.total).toMatchObject({ valuePaise: null, valuedPaise: 6_000_000n, unvaluedCount: 1, count: 2, netMg: 11_000 });
    expect(p.byLocation[0]).toMatchObject({ valuePaise: null, valuedPaise: 6_000_000n, unvaluedCount: 1 });
    expect(p.byPurity.find((r) => r.key === 'PURITY:916')).toMatchObject({ valuePaise: 6_000_000n, valuedPaise: 6_000_000n, unvaluedCount: 0 });
    expect(p.byPurity.find((r) => r.key === 'PURITY:750')).toMatchObject({ valuePaise: null, valuedPaise: 0n, unvaluedCount: 1 });
  });
});

describe('property: Σ by location = Σ by status = Σ by concern = Σ by purity = total (net mg, count, value)', () => {
  it('holds for random lot sets, with and without rates', () => {
    fc.assert(fc.property(fc.array(lotArb, { maxLength: 40 }), fc.boolean(), (lots, withRates) => {
      const r = withRates ? rates(rate(999, 650_000n), rate(916, 600_000n), rate(750, 490_000n), rate(585, 380_000n)) : { rateDate: null, rates: [] };
      const p = buildGoldPosition({
        asOf: '2026-12-01', rates: r, lots, locations: [{ id: L1, label: 'L1' }, { id: L2, label: 'L2' }],
        concernLabels: new Map([[C1, 'C1'], [C2, 'C2']]), purityLabel: String, importedLoansWithoutLot: 0,
      });
      const total = lots.reduce((a, l) => a + l.referenceNetMg, 0);
      const places = [...p.byLocation, p.inTransit, p.institutions];
      expect(p.total.netMg).toBe(total);
      expect(p.total.count).toBe(lots.length);
      for (const group of [places, p.byStatus, p.byConcern, p.byPurity]) expect(sum(group)).toBe(total);
      for (const group of [places, p.byStatus, p.byConcern]) expect(group.reduce((a, g) => a + g.count, 0)).toBe(lots.length);
      // Values: each grouping adds up to the total value whenever the total could be valued.
      if (p.total.valuePaise !== null) for (const group of [places, p.byStatus, p.byConcern, p.byPurity]) expect(sumV(group)).toBe(p.total.valuePaise);
      // Frozen is a flag across places: its net is the frozen lots' net.
      expect(p.frozen.netMg).toBe(lots.filter((l) => l.frozen).reduce((a, l) => a + l.referenceNetMg, 0));
      // The drill-down: the lots behind every number add up to that number (net and value).
      const rowsAndFilters: [{ netMg: number; valuePaise: bigint | null; count: number; valuedPaise: bigint; unvaluedCount: number }, Parameters<typeof positionLotMatches>[1]][] = [
        ...p.byLocation.map((x) => [x, { place: x.key }] as [typeof x, { place: string }]),
        [p.inTransit, { place: 'TRANSIT' }], [p.institutions, { place: 'INSTITUTION' }],
        ...p.byStatus.map((x) => [x, { status: x.key.slice('STATUS:'.length) as GoldLotStatus }] as [typeof x, { status: GoldLotStatus }]),
        ...p.byConcern.map((x) => [x, { concernKey: x.key }] as [typeof x, { concernKey: string }]),
        ...p.byPurity.map((x) => [x, { purityKey: x.key }] as [typeof x, { purityKey: string }]),
        [p.frozen, { frozen: true }], [p.total, {}],
      ];
      for (const [row, filter] of rowsAndFilters) {
        const behind = lots.map((l) => ({ l, v: valueLot(l, r) })).filter(({ l, v }) => positionLotMatches({ ...l, valued: v }, filter));
        const shares = behind.map(({ l, v }) => lotShare({ ...l, valued: v }, filter));
        expect(shares.reduce((a, s) => a + s.netMg, 0)).toBe(row.netMg);
        expect(behind.length).toBe(row.count);
        expect(sumV(shares)).toBe(row.valuePaise);
        // I2: the valued part (a lower bound when some are not valued) and how many lots behind it are not valued.
        expect(row.valuedPaise).toBe(shares.reduce((a, x) => a + (x.valuePaise ?? 0n), 0n));
        expect(row.unvaluedCount).toBe(shares.filter((x) => x.valuePaise === null).length);
        expect(row.valuePaise).toBe(row.unvaluedCount === 0 ? row.valuedPaise : null);
      }
    }), { numRuns: 200 });
  });
  it('lists the three business statuses in the PDF order (under loan, pledged out, for sale)', () => {
    expect(POSITION_STATUSES).toEqual(['UNDER_LOAN', 'PLEDGED_OUT', 'FOR_SALE']);
  });
});
