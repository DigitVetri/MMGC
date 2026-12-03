// Track D: which coverages the insurance check compares on a day, what each holds, and when its cover runs out.
import { describe, expect, it } from 'vitest';
import { insuranceStatus } from '@mmgc/domain';
import { buildCoverages, policyCoverageKey, type CheckLot, type CheckPolicy } from './d-insurance-core';

const L1 = '00000000-0000-4000-8000-0000000000a1';
const L2 = '00000000-0000-4000-8000-0000000000a2';
const L3 = '00000000-0000-4000-8000-0000000000a3';
const B1 = '00000000-0000-4000-8000-0000000000b1';
const B2 = '00000000-0000-4000-8000-0000000000b2';
let n = 0;
const pol = (p: Partial<CheckPolicy>): CheckPolicy => ({
  id: `p${++n}`, policyNo: `P-${n}`, coverPaise: 1_000_000n, scope: 'LOCATIONS', branchId: null, locationIds: [L1], validFrom: '2026-04-01', validTo: '2027-03-31', ...p,
});
const lot = (p: Partial<CheckLot>): CheckLot => ({
  lotId: `l${++n}`, branchId: B1, location: 'LOCKER', locationId: L1, referenceNetMg: 1_000, heldValuePaise: 600_000n, unvaluedReason: null, ...p,
});
const run = (policies: CheckPolicy[], lots: CheckLot[], day = '2026-12-01') => buildCoverages({
  day, policies, lots, locationLabels: new Map([[L1, 'Locker 1 (L1)'], [L2, 'Locker 2 (L2)'], [L3, 'Counter (COUNTER)']]),
  branchNames: new Map([[B1, 'Chennai'], [B2, 'Madurai']]),
});

describe('policyCoverageKey', () => {
  it('one locker, a set (order-free), all-branch transit, one branch’s transit', () => {
    expect(policyCoverageKey({ scope: 'LOCATIONS', branchId: null, locationIds: [L1] })).toBe(`LOCATION:${L1}`);
    expect(policyCoverageKey({ scope: 'LOCATIONS', branchId: B1, locationIds: [L2, L1] })).toBe(`LOCATIONS:${L1},${L2}`);
    expect(policyCoverageKey({ scope: 'IN_TRANSIT', branchId: null, locationIds: null })).toBe('TRANSIT');
    expect(policyCoverageKey({ scope: 'IN_TRANSIT', branchId: B2, locationIds: null })).toBe(`TRANSIT:BRANCH:${B2}`);
  });
});

describe('buildCoverages', () => {
  it('a locker policy: held = Σ the lots there; two policies on the same locker add their cover', () => {
    const c = run([pol({ coverPaise: 1_000_000n }), pol({ coverPaise: 250_000n })], [lot({}), lot({ referenceNetMg: 2_000, heldValuePaise: 1_200_000n }), lot({ locationId: L2 })]);
    const l1 = c.find((x) => x.key === `LOCATION:${L1}`)!;
    // 600_000 + 1_200_000 = 1_800_000 held; 1_000_000 + 250_000 = 1_250_000 cover.
    expect(l1).toMatchObject({ heldNetMg: 3_000, heldValuePaise: 1_800_000n, coverPaise: 1_250_000n, label: 'Locker 1 (L1)', scope: 'LOCATIONS' });
    // Locker 2 holds gold that no policy names: a coverage with no policy.
    expect(c.find((x) => x.key === `LOCATION:${L2}`)).toMatchObject({ coverPaise: null, policies: [], heldNetMg: 1_000 });
  });
  it('a policy naming two lockers covers both together (one comparison), and neither is "no policy"', () => {
    const c = run([pol({ locationIds: [L2, L1] })], [lot({}), lot({ locationId: L2 })]);
    expect(c.map((x) => x.key)).toEqual([`LOCATIONS:${L1},${L2}`]);
    expect(c[0]).toMatchObject({ heldNetMg: 2_000, heldValuePaise: 1_200_000n, label: 'Locker 1 (L1) + Locker 2 (L2)' });
  });
  it('a policy not yet started or already ended is not active; an expired one leaves the gold with no policy', () => {
    const c = run([pol({ validFrom: '2025-04-01', validTo: '2026-11-30' }), pol({ validFrom: '2026-12-02', validTo: '2027-12-01' })], [lot({})]);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ key: `LOCATION:${L1}`, coverPaise: null });
    // An active policy over an empty locker is still compared (held 0 → OK).
    expect(run([pol({ locationIds: [L3] })], [])[0]).toMatchObject({ key: `LOCATION:${L3}`, heldNetMg: 0, heldValuePaise: 0n });
  });
  it('gold in transit: an all-branch policy covers every runner; without one, each branch with gold on the road is compared on its own', () => {
    const lots = [lot({ location: 'STAFF', locationId: null }), lot({ location: 'STAFF', locationId: null, branchId: B2 })];
    expect(run([pol({ scope: 'IN_TRANSIT', locationIds: null })], lots).map((x) => [x.key, x.heldNetMg])).toEqual([['TRANSIT', 2_000]]);
    const perBranch = run([pol({ scope: 'IN_TRANSIT', locationIds: null, branchId: B1 })], lots);
    expect(perBranch.map((x) => [x.key, x.heldNetMg, x.coverPaise])).toEqual([
      [`TRANSIT:BRANCH:${B1}`, 1_000, 1_000_000n], [`TRANSIT:BRANCH:${B2}`, 1_000, null],
    ]);
    expect(perBranch[1]!.label).toBe('Gold in transit · Madurai');
    expect(run([], []).length).toBe(0); // nothing held, no policy: nothing to compare
  });
  it('a lot with no value makes the coverage unvalued (never under-counted), with the reasons counted', () => {
    const c = run([pol({})], [lot({}), lot({ heldValuePaise: null, unvaluedReason: 'NO_APPROVED_RATE' }), lot({ heldValuePaise: null, unvaluedReason: 'NO_APPROVED_RATE' })]);
    expect(c[0]).toMatchObject({ heldValuePaise: null, heldNetMg: 3_000, unvalued: { NO_APPROVED_RATE: 2 } });
  });
  it('the valued lots are kept as a lower bound with the count not valued (I2): 600_000 + 1_200_000 = 1_800_000, 1 lot not valued', () => {
    const c = run([pol({})], [lot({}), lot({ heldValuePaise: 1_200_000n }), lot({ heldValuePaise: null, unvaluedReason: 'REFERENCE_CORRECTED' })]);
    expect(c[0]).toMatchObject({ heldValuePaise: null, valuedPaise: 1_800_000n, unvaluedLots: 1, unvalued: { REFERENCE_CORRECTED: 1 } });
    // Everything valued: the lower bound is the value.
    expect(run([pol({})], [lot({}), lot({})])[0]).toMatchObject({ heldValuePaise: 1_200_000n, valuedPaise: 1_200_000n, unvaluedLots: 0 });
  });
  it('labels come as parts the screen translates (m1); the English label is only the fallback', () => {
    const lots = [lot({ location: 'STAFF', locationId: null }), lot({ location: 'STAFF', locationId: null, branchId: B2 }), lot({ locationId: L2 })];
    const gone = '00000000-0000-4000-8000-0000000000ff';
    const c = run([pol({ locationIds: [L1, gone] }), pol({ scope: 'IN_TRANSIT', locationIds: null, branchId: B1 })], lots);
    expect(Object.fromEntries(c.map((x) => [x.key, x.labelParts]))).toEqual({
      [`LOCATIONS:${L1},${gone}`]: { kind: 'LOCATIONS', names: ['Locker 1 (L1)', null] },
      [`LOCATION:${L2}`]: { kind: 'LOCATIONS', names: ['Locker 2 (L2)'] },
      [`TRANSIT:BRANCH:${B1}`]: { kind: 'TRANSIT_BRANCH', branch: 'Chennai' },
      [`TRANSIT:BRANCH:${B2}`]: { kind: 'TRANSIT_BRANCH', branch: 'Madurai' },
    });
    expect(run([pol({ scope: 'IN_TRANSIT', locationIds: null })], lots).find((x) => x.key === 'TRANSIT')!.labelParts).toEqual({ kind: 'TRANSIT_ALL' });
  });
  it('covered until: follows a renewal already saved; the earliest end of layered policies counts', () => {
    const old = pol({ validTo: '2026-12-15' });
    const renewal = pol({ validFrom: '2026-12-16', validTo: '2027-12-15' });
    const c = run([old, renewal], [lot({})]);
    expect(c[0]).toMatchObject({ coveredUntil: '2027-12-15' });
    expect(c[0]!.notRenewed).toEqual([]);
    // A gap of a day is not a renewal.
    const gap = run([pol({ validTo: '2026-12-15' }), pol({ validFrom: '2026-12-17', validTo: '2027-12-15' })], [lot({})]);
    expect(gap[0]).toMatchObject({ coveredUntil: '2026-12-15' });
    expect(gap[0]!.notRenewed).toHaveLength(1);
    const layered = run([pol({ validTo: '2027-01-10' }), pol({ validTo: '2027-06-30' })], [lot({})]);
    expect(layered[0]!.coveredUntil).toBe('2027-01-10');
  });
});

describe('the check boundaries (insuranceStatus over a coverage)', () => {
  const status = (held: bigint | null, cover: bigint | null, validTo = '2027-03-31', days = 30, pct: number | null = null) =>
    insuranceStatus({ heldPaise: held, coverPaise: cover, validTo: cover === null ? null : validTo, asOf: '2026-12-01', expiryWarningDays: days, earlyWarningPercentOfCover: pct });
  it('held = cover → OK; cover + 1 paisa → EXCEEDS_COVER (the PDF: holdings exceed the cover)', () => {
    expect(status(1_000_000n, 1_000_000n).status).toBe('OK');
    expect(status(1_000_001n, 1_000_000n).status).toBe('EXCEEDS_COVER');
  });
  it('expiry window: 2026-12-31 − 2026-12-01 = 30 days ≤ 30 → EXPIRING; 31 days → OK', () => {
    expect(status(1n, 1_000_000n, '2026-12-31').status).toBe('EXPIRING');
    expect(status(1n, 1_000_000n, '2027-01-01').status).toBe('OK');
  });
  it('no rate → NO_RATE; no policy → NO_POLICY; early warning at 90 %: 900_000 × 100 ≥ 1_000_000 × 90 → flag only', () => {
    expect(status(null, 1_000_000n).status).toBe('NO_RATE');
    expect(status(5n, null).status).toBe('NO_POLICY');
    const w = status(900_000n, 1_000_000n, '2027-03-31', 30, 90);
    expect(w).toMatchObject({ status: 'OK', earlyWarning: true });
    expect(status(899_999n, 1_000_000n, '2027-03-31', 30, 90).earlyWarning).toBe(false);
  });
});
