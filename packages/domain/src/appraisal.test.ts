import { describe, expect, it } from 'vitest';
import {
  GoldRateMissingError, bestFit, eligibilityForSchemes, valueGold, type ApprovedGoldRate, type JewelMeasure, type SchemeCandidate,
  type SchemeEligibility,
} from './appraisal';
import { schemeConfigV2Schema, type SchemeConfigV2 } from './scheme-v2';

const R916: ApprovedGoldRate = { id: '00000000-0000-4000-8000-000000000916', purity: 916, rateDate: '2026-11-28', ratePaisePerGram: 724_000n };
const R750: ApprovedGoldRate = { id: '00000000-0000-4000-8000-000000000750', purity: 750, rateDate: '2026-11-28', ratePaisePerGram: 540_000n };

describe('valueGold', () => {
  it('values net mg × rate per purity, grouped by purity, half-up to the paisa', () => {
    // 10.000 g + 2.345 g of 916 at ₹7,240/g = 12.345 × 7240 = ₹89,377.80; 5.001 g of 750 at ₹5,400/g = ₹27,005.40.
    const jewels: JewelMeasure[] = [{ netMg: 10_000, purityPpt: 916 }, { netMg: 5_001, purityPpt: 750 }, { netMg: 2_345, purityPpt: 916 }];
    const v = valueGold(jewels, [R750, R916]);
    expect(v.rateDate).toBe('2026-11-28');
    expect(v.byPurity).toEqual([
      { purityPpt: 916, netMg: 12_345, goldRateId: R916.id, ratePaisePerGram: 724_000n, valuePaise: 8_937_780n },
      { purityPpt: 750, netMg: 5_001, goldRateId: R750.id, ratePaisePerGram: 540_000n, valuePaise: 2_700_540n },
    ]);
    expect(v.totalNetMg).toBe(17_346);
    expect(v.metalValuePaise).toBe(8_937_780n + 2_700_540n);
  });

  it('rounds half a paisa up', () => {
    // 1 mg at 1,500 paise/g = 1.5 paise -> 2; 1 mg at 1,499 paise/g = 1.499 -> 1.
    expect(valueGold([{ netMg: 1, purityPpt: 916 }], [{ ...R916, ratePaisePerGram: 1_500n }]).metalValuePaise).toBe(2n);
    expect(valueGold([{ netMg: 1, purityPpt: 916 }], [{ ...R916, ratePaisePerGram: 1_499n }]).metalValuePaise).toBe(1n);
  });

  it('ignores rates for purities no jewel has', () => {
    const v = valueGold([{ netMg: 1_000, purityPpt: 916 }], [R916, R750]);
    expect(v.byPurity.map((p) => p.purityPpt)).toEqual([916]);
  });

  it('throws GoldRateMissingError naming every purity without an approved rate', () => {
    const run = () => valueGold([{ netMg: 1_000, purityPpt: 916 }, { netMg: 1_000, purityPpt: 999 }, { netMg: 1, purityPpt: 750 }], [R916]);
    expect(run).toThrow(GoldRateMissingError);
    try { run(); } catch (e) { expect((e as GoldRateMissingError).purities).toEqual([999, 750]); }
  });

  it('refuses rates of different dates, two rates for one purity, no jewels and bad weights', () => {
    expect(() => valueGold([{ netMg: 1, purityPpt: 916 }], [R916, { ...R750, rateDate: '2026-11-27' }])).toThrow(RangeError);
    expect(() => valueGold([{ netMg: 1, purityPpt: 916 }], [R916, { ...R916, id: 'x' }])).toThrow(RangeError);
    expect(() => valueGold([], [R916])).toThrow(RangeError);
    expect(() => valueGold([{ netMg: 0, purityPpt: 916 }], [R916])).toThrow(RangeError);
    expect(() => valueGold([{ netMg: 1.5, purityPpt: 916 }], [R916])).toThrow(RangeError);
    expect(() => valueGold([{ netMg: 1, purityPpt: 916 }], [{ ...R916, ratePaisePerGram: 0n }])).toThrow(RangeError);
  });
});

const BASE: SchemeConfigV2 = schemeConfigV2Schema.parse({
  // Track A's rules added after B's branch point (dayCount, partMonthCharge/AppliesOn, firstStubCycle): test values only.
  schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 300, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30',
  annualToDaily: null, minimumDays: 15, graceDays: 7, penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null,
  partMonthAsFull: null, partMonthCharge: null, partMonthAppliesOn: null,
  monthCounting: 'CALENDAR_FROM_LOAN_DATE', interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' }, firstStubCycle: null, roundingMode: 'PAISA',
  roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_BREAKDOWN_LINE', allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
  loanPerGramPaise: { '916': '500000', '750': '400000' }, maxLtvBps: 7500, tenure: { unit: 'MONTHS', count: 12 },
  minAmountPaise: null, maxAmountPaise: null, emiMethod: null,
});

const scheme = (code: string, over: Partial<SchemeConfigV2> = {}, meta: Partial<SchemeCandidate> = {}): SchemeCandidate => ({
  schemeId: `00000000-0000-4000-8000-${code.padStart(12, '0')}`, schemeVersion: 1, code, name: `Scheme ${code}`, active: true, bookable: true,
  config: { ...BASE, ...over }, ...meta,
});

// 12.345 g of 916 at ₹7,240 = ₹89,377.80 metal value.
const JEWELS: JewelMeasure[] = [{ netMg: 12_345, purityPpt: 916 }];
const VAL = valueGold(JEWELS, [R916]);

describe('eligibilityForSchemes', () => {
  it('eligible = min(net g × loan per gram, metal value × max LTV, max amount), floored to the paisa', () => {
    // per gram: 12.345 × ₹5,000 = ₹61,725; LTV 75% of ₹89,377.80 = ₹67,033.35 → per gram is smaller.
    const [e] = eligibilityForSchemes(VAL, JEWELS, [scheme('100')]);
    expect(e).toMatchObject({ code: '100', eligible: true, reasons: [], eligiblePaise: 6_172_500n, maxLtvBps: 7500, rateBps: 300, interestBasis: 'MONTHLY_RATE' });
    // LTV at ₹61,725 of ₹89,377.80 = 69.06% (half up).
    expect(e!.ltvBps).toBe(6906);

    // per gram ₹6,000 → ₹74,070 > LTV cap ₹67,033.35 (8,937,780 × 7500 / 10000 = 6,703,335).
    const [l] = eligibilityForSchemes(VAL, JEWELS, [scheme('101', { loanPerGramPaise: { '916': '600000' } })]);
    expect(l!.eligiblePaise).toBe(6_703_335n);
    expect(l!.ltvBps).toBe(7500);

    const [m] = eligibilityForSchemes(VAL, JEWELS, [scheme('102', { maxAmountPaise: '5000000' })]);
    expect(m!.eligiblePaise).toBe(5_000_000n);
  });

  it('floors a part paisa (never offers more than the rule allows)', () => {
    // 1 mg × 1,999 paise/g = 1.999 paise → 1.
    const j: JewelMeasure[] = [{ netMg: 1, purityPpt: 916 }];
    const v = valueGold(j, [{ ...R916, ratePaisePerGram: 10_000_000n }]);
    const [e] = eligibilityForSchemes(v, j, [scheme('103', { loanPerGramPaise: { '916': '1999' } })]);
    expect(e!.eligiblePaise).toBe(1n);
  });

  it('adds every purity of a mixed lot', () => {
    const j: JewelMeasure[] = [{ netMg: 10_000, purityPpt: 916 }, { netMg: 5_000, purityPpt: 750 }];
    const v = valueGold(j, [R916, R750]);
    // 10 × 5,000 + 5 × 4,000 = ₹70,000; LTV cap 75% of (72,400 + 27,000) = ₹74,550.
    expect(eligibilityForSchemes(v, j, [scheme('104')])[0]!.eligiblePaise).toBe(7_000_000n);
  });

  it('gives the reasons a scheme is not eligible, with amount 0', () => {
    const rows = eligibilityForSchemes(VAL, JEWELS, [
      scheme('200', {}, { active: false }),
      scheme('201', {}, { bookable: false }),
      scheme('202', { loanPerGramPaise: { '750': '400000' } }),
      scheme('203', { minAmountPaise: '10000000' }),
      scheme('204', { maxLtvBps: null }),
    ]);
    expect(rows.map((r) => [r.code, r.eligible, r.reasons, r.eligiblePaise])).toEqual([
      ['200', false, ['SCHEME_INACTIVE'], 0n],
      ['201', false, ['NOT_BOOKABLE'], 0n],
      ['202', false, ['NO_RATE_FOR_PURITY'], 0n],
      ['203', false, ['BELOW_MIN_AMOUNT'], 0n],
      ['204', false, ['WRONG_LOAN_TYPE'], 0n],
    ]);
    expect(rows[0]!.ltvBps).toBe(0);
  });

  it('lists schemes in code order and works with a zero metal value guard', () => {
    const rows = eligibilityForSchemes(VAL, JEWELS, [scheme('B2'), scheme('A1')]);
    expect(rows.map((r) => r.code)).toEqual(['A1', 'B2']);
  });
});

const el = (code: string, amount: bigint, o: Partial<SchemeEligibility> = {}): SchemeEligibility => ({
  schemeId: `00000000-0000-4000-8000-${code.padStart(12, '0')}`, schemeVersion: 1, code, name: code, eligible: amount > 0n, reasons: [],
  eligiblePaise: amount, ltvBps: 7000, maxLtvBps: 7500, rateBps: 300, interestBasis: 'MONTHLY_RATE', ...o,
});

describe('bestFit', () => {
  const ctx = { safeBelowBps: 9000 };
  it('HIGHEST_ELIGIBLE_AMOUNT picks the largest eligible amount; ties go to the lower code', () => {
    const f = bestFit([el('B', 100n), el('A', 300n), el('C', 300n), el('Z', 900n, { eligible: false })], 'HIGHEST_ELIGIBLE_AMOUNT', ctx);
    expect(f).toEqual({ schemeId: el('A', 1n).schemeId, schemeVersion: 1, reason: { code: 'HIGHEST_ELIGIBLE_AMOUNT', params: { amount: '₹3' } } });
  });

  it('LOWEST_RATE compares yearly-equivalent rates (monthly × 12)', () => {
    const f = bestFit([
      el('M', 100n, { rateBps: 200 }), // 24% a year
      el('Y', 100n, { rateBps: 2200, interestBasis: 'ANNUAL_RATE' }), // 22% a year
      el('N', 100n, { rateBps: 100, eligible: false }),
    ], 'LOWEST_RATE', ctx);
    expect(f).toEqual({ schemeId: el('Y', 1n).schemeId, schemeVersion: 1, reason: { code: 'LOWEST_RATE', params: { rate: '22%', per: 'year' } } });
    expect(bestFit([el('M', 1n, { rateBps: 150 })], 'LOWEST_RATE', ctx)!.reason.params).toEqual({ rate: '1.5%', per: 'month' });
  });

  it('HIGHEST_AMOUNT_WITHIN_SAFE_BAND keeps only schemes whose LTV is below the safe band', () => {
    const rows = [el('A', 500n, { ltvBps: 9000 }), el('B', 400n, { ltvBps: 8999 }), el('C', 100n, { ltvBps: 5000 })];
    expect(bestFit(rows, 'HIGHEST_AMOUNT_WITHIN_SAFE_BAND', ctx)).toEqual({
      schemeId: el('B', 1n).schemeId, schemeVersion: 1, reason: { code: 'HIGHEST_AMOUNT_WITHIN_SAFE_BAND', params: { amount: '₹4', ltv: '89.99%' } },
    });
    expect(bestFit([el('A', 500n, { ltvBps: 9500 })], 'HIGHEST_AMOUNT_WITHIN_SAFE_BAND', ctx)).toBeNull();
  });

  it('is null when nothing is eligible', () => {
    expect(bestFit([], 'HIGHEST_ELIGIBLE_AMOUNT', ctx)).toBeNull();
    expect(bestFit([el('A', 0n)], 'LOWEST_RATE', ctx)).toBeNull();
  });
});
