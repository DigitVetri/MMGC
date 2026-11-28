/**
 * Worked examples for the interest engine — every scheme v2 option, computed by hand in the comments.
 * None of these numbers is MMGC's rule (MMGC has not supplied its scheme rules yet, PDF §20.1); they only prove the
 * arithmetic of each option to the paisa. P = principal, r = rate; 1 bp = 0.01 %, so 3 % = 300 bps; money in paise.
 */
import { describe, expect, it } from 'vitest';
import { accrue, allocatePayment, type Accrual, type AccrueOptions } from './interest';
import { computeAccrual } from './interest-engine';
import { LAKH, cfg, checkInvariants, disbursal, stored } from './interest-test-helpers';
import { LoanEventError, type LoanEventLike } from './loan-balance';
import { SchemeNotBookableError, parseStoredSchemeConfig, type SchemeConfigV2, type SchemeConfigV2Input } from './scheme-v2';

function run(config: SchemeConfigV2, start: string, asOf: string, principal = LAKH, opts?: AccrueOptions): Accrual {
  const a = accrue([disbursal(start, principal)], stored(config), asOf, opts);
  checkInvariants(a);
  return a;
}
const kinds = (a: Accrual, k: string) => a.breakdown.filter((l) => l.kind === k);

describe('monthly → daily conversions (₹1,00,000 at 3% a month for 45 days, 15 Jan → 1 Mar 2026)', () => {
  // 15 Jan → 15 Feb = 31 days; 15 Feb → 1 Mar = 14 days (2026 is not a leap year) — 45 days.
  it('DIV_30: 1,00,00,000 × 300 × 45 ÷ (10,000 × 30) = 4,50,000 paise = ₹4,500', () => {
    const a = run(cfg(), '2026-01-15', '2026-03-01');
    expect(a.interestPaise).toBe(450_000n);
    expect(a.totalPaise).toBe(LAKH + 450_000n);
    expect(a.breakdown).toHaveLength(1);
    expect(a.breakdown[0]).toMatchObject({ kind: 'INTEREST', from: '2026-01-15', to: '2026-03-01', days: 45, basePaise: LAKH, rateBps: 300,
      basis: 'MONTHLY_RATE', conversion: 'DIV_30', months: 0, unroundedPaise: '450000', amountPaise: 450_000n });
    expect(a.breakdown[0]!.formula).toBe('₹1,00,000 × 3% a month ÷ 30 × 45 days = ₹4,500');
  });

  it('ANNUAL_365: 1,00,00,000 × 300 × 12 × 45 ÷ (10,000 × 365) = 16,20,00,000 ÷ 365 = 4,43,835.616… → ₹4,438.36', () => {
    const a = run(cfg({ monthlyToDaily: 'ANNUAL_365' }), '2026-01-15', '2026-03-01');
    expect(a.interestPaise).toBe(443_836n);
    expect(a.breakdown[0]!.unroundedPaise).toBe('32400000/73'); // 162,000,000 / 365 reduced by 5
    expect(a.breakdown[0]!.formula).toBe('₹1,00,000 × 3% a month × 12 ÷ 365 × 45 days = ₹4,438.36 (exact ₹4,438.3561…, rounded to the nearest paisa, an exact half up)');
  });

  it('CALENDAR_MONTH_THEN_DAILY + calendar months: 15 Jan → 15 Feb = 1 month (₹3,000), then 14 of the 28 days to 15 Mar (₹1,500)', () => {
    // 1,00,00,000 × 3% × 1 = 3,00,000; 1,00,00,000 × 3% × 14/28 = 1,50,000. Total 4,50,000 = ₹4,500.
    const a = run(cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'CALENDAR_FROM_LOAN_DATE' }), '2026-01-15', '2026-03-01');
    expect(a.interestPaise).toBe(450_000n);
    expect(a.breakdown.map((l) => [l.from, l.to, l.days, l.months, l.amountPaise])).toEqual([
      ['2026-01-15', '2026-02-15', 31, 1, 300_000n],
      ['2026-02-15', '2026-03-01', 14, 0, 150_000n],
    ]);
    expect(a.breakdown[0]!.formula).toBe('₹1,00,000 × 3% a month × 1 month = ₹3,000');
    expect(a.breakdown[1]!.formula).toBe('₹1,00,000 × 3% a month × 14/28 (14 of the 28 days of the month from 15 Feb 2026) = ₹1,500');
  });

  it('CALENDAR_MONTH_THEN_DAILY from 31 Jan: the next monthly date is 28 Feb (month end), then 31 Mar', () => {
    // 31 Jan → 28 Feb = 1 month (28 days) = 3,00,000. 28 Feb → 10 Mar = 10 days of the 31-day month 28 Feb → 31 Mar:
    // 1,00,00,000 × 3% × 10/31 = 30,00,000 ÷ 31 = 96,774.19… → 96,774. Total 3,96,774 = ₹3,967.74.
    const a = run(cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'CALENDAR_FROM_LOAN_DATE' }), '2026-01-31', '2026-03-10');
    expect(a.breakdown.map((l) => [l.from, l.to, l.months, l.amountPaise])).toEqual([
      ['2026-01-31', '2026-02-28', 1, 300_000n],
      ['2026-02-28', '2026-03-10', 0, 96_774n],
    ]);
    expect(a.interestPaise).toBe(396_774n);
  });

  it('CALENDAR_MONTH_THEN_DAILY + blocks of 30 days: 1 block (₹3,000) + 15 days at ÷ 30 (₹1,500) = ₹4,500', () => {
    const a = run(cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'BLOCKS_OF_30_DAYS' }), '2026-01-15', '2026-03-01');
    expect(a.breakdown.map((l) => [l.days, l.months, l.amountPaise])).toEqual([[30, 1, 300_000n], [15, 0, 150_000n]]);
    expect(a.interestPaise).toBe(450_000n);
  });
});

describe('DEMO SAMPLE (from the demo app’s data — not MMGC’s rule)', () => {
  // ₹2,81,000 × 3% a month × 7 months under monthly-block counting: 2,81,00,000 × 300 × 7 ÷ 10,000 = 59,01,000 = ₹59,010.
  const demo = cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'BLOCKS_OF_30_DAYS' });
  it('7 blocks of 30 days (210 days) = ₹59,010', () => {
    const a = run(demo, '2026-01-01', '2026-07-30', 28_100_000n); // 1 Jan + 210 days = 30 Jul
    expect(a.interestPaise).toBe(5_901_000n);
    expect(a.breakdown).toHaveLength(1);
    expect(a.breakdown[0]!.formula).toBe('₹2,81,000 × 3% a month × 7 months = ₹59,010');
  });
  it('6 blocks + 20 days with a part month counted as full (threshold 1 day) is also 7 months = ₹59,010', () => {
    // 6 × 8,43,000 = 50,58,000; the 20-day part of block 7 counts as the full block: + 8,43,000 = 59,01,000.
    // The counted-as-full month joins the run of whole months (one line, so its rounding does not change at month end).
    const a = run({ ...demo, partMonthAsFull: { thresholdDays: 1 } }, '2026-01-01', '2026-07-20', 28_100_000n);
    expect(a.breakdown.map((l) => [l.from, l.to, l.months, l.amountPaise])).toEqual([['2026-01-01', '2026-07-30', 7, 5_901_000n]]);
    expect(a.breakdown[0]!.formula).toBe('₹2,81,000 × 3% a month × 7 months = ₹59,010 — part month: 20 days of the month from 30 Jun 2026 (at least 1 day) count as the full month to 30 Jul 2026');
    expect(a.interestPaise).toBe(5_901_000n);
  });
});

describe('annual rate → daily (₹1,00,000 at 18% a year)', () => {
  it('DIV_365, 45 days: 1,00,00,000 × 1,800 × 45 ÷ (10,000 × 365) = 8,10,00,000 ÷ 365 = 2,21,917.81 → ₹2,219.18', () => {
    const a = run(cfg({ interestBasis: 'ANNUAL_RATE', rateBps: 1800, monthlyToDaily: null, annualToDaily: 'DIV_365' }), '2026-01-15', '2026-03-01');
    expect(a.interestPaise).toBe(221_918n);
    expect(a.breakdown[0]!.formula).toBe('₹1,00,000 × 18% a year ÷ 365 × 45 days = ₹2,219.18 (exact ₹2,219.1780…, rounded to the nearest paisa, an exact half up)');
  });
  it('DIV_DAYS_IN_YEAR across 1 Jan 2028 (leap): 15 days ÷ 365 + 30 days ÷ 366', () => {
    // 17 Dec 2027 → 1 Jan 2028 = 15 days: 1,00,00,000 × 18% × 15/365 = 2,70,00,000 ÷ 365 = 73,972.60 → 73,973.
    // 1 Jan → 31 Jan 2028 = 30 days: 1,00,00,000 × 18% × 30/366 = 5,40,00,000 ÷ 366 = 1,47,540.98 → 1,47,541. Total ₹2,215.14.
    const annual = cfg({ interestBasis: 'ANNUAL_RATE', rateBps: 1800, monthlyToDaily: null, annualToDaily: 'DIV_DAYS_IN_YEAR' });
    const a = run(annual, '2027-12-17', '2028-01-31');
    expect(a.breakdown.map((l) => [l.from, l.to, l.days, l.amountPaise])).toEqual([
      ['2027-12-17', '2028-01-01', 15, 73_973n],
      ['2028-01-01', '2028-01-31', 30, 147_541n],
    ]);
    expect(a.interestPaise).toBe(221_514n);
    expect(a.breakdown[1]!.formula).toContain('÷ 366 (days in 2028) × 30 days');
  });
});

describe('part month counted as a full month (₹1,00,000 at 3%, calendar months from 15 Jan 2026, as of 20 Mar)', () => {
  // 15 Jan → 15 Mar = 2 months (59 days); 15 Mar → 20 Mar = 5 days into the month to 15 Apr (31 days).
  it('DIV_30, threshold 1: the 5 days count as the month to 15 Apr: 90 days ÷ 30 = 3 × ₹3,000 = ₹9,000', () => {
    const a = run(cfg({ partMonthAsFull: { thresholdDays: 1 }, monthCounting: 'CALENDAR_FROM_LOAN_DATE' }), '2026-01-15', '2026-03-20');
    expect(a.breakdown.map((l) => [l.from, l.to, l.days, l.amountPaise])).toEqual([['2026-01-15', '2026-04-15', 90, 900_000n]]);
    expect(a.breakdown[0]!.formula).toContain('part month: 5 days of the month from 15 Mar 2026 (at least 1 day) count as the full month to 15 Apr 2026');
  });
  it('DIV_30, threshold 10: 5 days is less, so only the 64 days are charged: 64 ÷ 30 × ₹3,000 = ₹6,400', () => {
    const a = run(cfg({ partMonthAsFull: { thresholdDays: 10 }, monthCounting: 'CALENDAR_FROM_LOAN_DATE' }), '2026-01-15', '2026-03-20');
    expect(a.interestPaise).toBe(640_000n);
  });
  it('CALENDAR_MONTH_THEN_DAILY, threshold 1: 2 months + the part month as 1 month = 3 months = ₹9,000', () => {
    const c = cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', partMonthAsFull: { thresholdDays: 1 }, monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    const a = run(c, '2026-01-15', '2026-03-20');
    expect(a.breakdown.map((l) => [l.to, l.months, l.amountPaise])).toEqual([['2026-04-15', 3, 900_000n]]);
  });
  it('CALENDAR_MONTH_THEN_DAILY, threshold 10: 2 months + 5/31 of a month = 6,00,000 + 15,00,000 ÷ 31 (48,387.10 → 48,387)', () => {
    const c = cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', partMonthAsFull: { thresholdDays: 10 }, monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    expect(run(c, '2026-01-15', '2026-03-20').interestPaise).toBe(648_387n);
  });
  it('a date exactly on the monthly date has no part month', () => {
    const a = run(cfg({ partMonthAsFull: { thresholdDays: 1 }, monthCounting: 'CALENDAR_FROM_LOAN_DATE' }), '2026-01-15', '2026-03-15');
    expect(a.interestPaise).toBe(590_000n); // 59 days ÷ 30 × ₹3,000 = ₹5,900
  });
});

describe('minimum days on an early closure (₹1,00,000 at 3%, DIV_30 = ₹100 a day, minimum 15 days)', () => {
  const c = cfg({ minimumDays: 15 });
  it('closed after 10 days: ₹1,000 charged + a ₹500 top-up to 15 days = ₹1,500', () => {
    const a = run(c, '2026-01-01', '2026-01-11', LAKH, { closing: true });
    expect(a.interestPaise).toBe(150_000n);
    const [top] = kinds(a, 'MINIMUM_DAYS');
    expect(top).toMatchObject({ from: '2026-01-11', to: '2026-01-16', days: 5, amountPaise: 50_000n, unroundedPaise: '50000' });
    expect(top!.formula).toBe('Minimum 15 days of interest on closing (closed after 10 days): interest for 15 days ₹1,500 − interest charged above ₹1,000 = ₹500');
  });
  it('not a closure: just the 10 days (₹1,000)', () => {
    expect(run(c, '2026-01-01', '2026-01-11').interestPaise).toBe(100_000n);
  });
  it('closed after 20 days: more than the minimum, no top-up (₹2,000)', () => {
    const a = run(c, '2026-01-01', '2026-01-21', LAKH, { closing: true });
    expect(a.interestPaise).toBe(200_000n);
    expect(kinds(a, 'MINIMUM_DAYS')).toHaveLength(0);
  });
  it('closed the same day: the whole minimum (15 × ₹100 = ₹1,500)', () => {
    expect(run(c, '2026-01-01', '2026-01-01', LAKH, { closing: true }).interestPaise).toBe(150_000n);
  });
});

describe('grace days and penal (₹1,00,000 at 3% DIV_30, interest due every 30 days from 1 Jan 2026, 7 grace days, penal 2% a month)', () => {
  // Cycle 1: 1 Jan → 31 Jan (30 days) = ₹3,000, due 31 Jan. Cycle 2: 31 Jan → 2 Mar = ₹3,000, due 2 Mar.
  const penal = (over: Partial<SchemeConfigV2Input> = {}) => cfg({
    interestDueCycle: { kind: 'DAYS', days: 30 }, graceDays: 7, penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE',
    penalFrom: 'GRACE_END', ...over,
  });
  it('7 days after the due date (still in grace): no penal; interest ₹3,000 + 7 days ₹700', () => {
    const a = run(penal(), '2026-01-01', '2026-02-07');
    expect(a.penalPaise).toBe(0n);
    expect(a.interestPaise).toBe(370_000n);
    expect(a.breakdown.map((l) => [l.from, l.to])).toEqual([['2026-01-01', '2026-01-31'], ['2026-01-31', '2026-02-07']]);
  });
  it('8 days late, GRACE_END: 1 day beyond grace on ₹3,000: 3,00,000 × 2% × 1/30 = 200 paise = ₹2', () => {
    const a = run(penal(), '2026-01-01', '2026-02-08');
    expect(a.penalPaise).toBe(200n);
    const [p] = kinds(a, 'PENAL');
    expect(p).toMatchObject({ from: '2026-02-07', to: '2026-02-08', days: 1, basePaise: 300_000n, rateBps: 200 });
    expect(p!.formula).toBe('Penal on the interest of ₹3,000 due 31 Jan 2026, unpaid 8 days after the due date, 7 grace days, charged after the grace days: ₹3,000 × 2% a month ÷ 30 × 1 day = ₹2');
  });
  it('8 days late, DUE_DATE: all 8 days from the due date: 3,00,000 × 2% × 8/30 = 1,600 paise = ₹16', () => {
    expect(run(penal({ penalFrom: 'DUE_DATE' }), '2026-01-01', '2026-02-08').penalPaise).toBe(1_600n);
  });
  it('as of 12 Mar, two installments overdue: GRACE_END 33 + 3 days, DUE_DATE 40 + 10 days', () => {
    // Interest: 30 + 30 + 10 days = ₹7,000. Due 31 Jan (40 days late), due 2 Mar (10 days late).
    // GRACE_END: 3,00,000 × 2% × 33/30 = 6,600 and 3,00,000 × 2% × 3/30 = 600 → ₹72.
    const g = run(penal(), '2026-01-01', '2026-03-12');
    expect(g.interestPaise).toBe(700_000n);
    expect(kinds(g, 'PENAL').map((l) => [l.from, l.days, l.amountPaise])).toEqual([['2026-02-07', 33, 6_600n], ['2026-03-09', 3, 600n]]);
    // DUE_DATE: 3,00,000 × 2% × 40/30 = 8,000 and × 10/30 = 2,000 → ₹100.
    expect(run(penal({ penalFrom: 'DUE_DATE' }), '2026-01-01', '2026-03-12').penalPaise).toBe(10_000n);
  });
  it('penal on PRINCIPAL from the first overdue date (7 Feb, after grace) to 12 Mar: 1,00,00,000 × 2% × 33/30 = ₹2,200', () => {
    const a = run(penal({ penalBasis: 'PRINCIPAL' }), '2026-01-01', '2026-03-12');
    expect(kinds(a, 'PENAL').map((l) => [l.from, l.to, l.basePaise, l.amountPaise])).toEqual([['2026-02-07', '2026-03-12', LAKH, 220_000n]]);
  });
  it('AFTER_TENURE_END (60-day tenure ends 2 Mar), 7 grace days, as of 20 Mar: 11 days of penal', () => {
    const t = (basis: 'PRINCIPAL' | 'OVERDUE_INTEREST') => penal({ penalStart: 'AFTER_TENURE_END', penalBasis: basis, tenure: { unit: 'DAYS', count: 60 }, interestDueCycle: { kind: 'DAYS', days: 365 } });
    // PRINCIPAL: 1,00,00,000 × 2% × 11/30 = 73,333.33 → 73,333.
    expect(run(t('PRINCIPAL'), '2026-01-01', '2026-03-20').penalPaise).toBe(73_333n);
    // OVERDUE_INTEREST: the interest up to the end, 60 days = 6,00,000; × 2% × 11/30 = 4,400.
    const a = run(t('OVERDUE_INTEREST'), '2026-01-01', '2026-03-20');
    expect(a.breakdown.filter((l) => l.kind === 'INTEREST').map((l) => [l.to, l.amountPaise])).toEqual([['2026-03-02', 600_000n], ['2026-03-20', 180_000n]]);
    expect(a.penalPaise).toBe(4_400n);
  });
  it('CALENDAR_MONTH_END: a loan from 20 Jan owes 12 days (₹1,200) on 31 Jan; with 0 grace, 3 days of penal by 3 Feb', () => {
    // 1,20,000 × 2% × 3/30 = 240 paise. Interest: 1,20,000 + 2 days of February 20,000 = 1,40,000.
    const a = run(penal({ interestDueCycle: { kind: 'CALENDAR_MONTH_END' }, graceDays: 0 }), '2026-01-20', '2026-02-03');
    expect(a.interestPaise).toBe(140_000n);
    expect(kinds(a, 'PENAL').map((l) => [l.from, l.to, l.basePaise, l.amountPaise])).toEqual([['2026-01-31', '2026-02-03', 120_000n, 240n]]);
  });
  it('MONTHLY_ON_LOAN_DAY: due 15 Feb for 15 Jan → 15 Feb (31 days, ₹3,100 at ÷ 30); 3 days late with 0 grace, DUE_DATE: ₹6.20', () => {
    // 3,10,000 × 2% × 3/30 = 620 paise.
    const c = penal({ interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' }, monthCounting: 'CALENDAR_FROM_LOAN_DATE', graceDays: 0, penalFrom: 'DUE_DATE' });
    const a = run(c, '2026-01-15', '2026-02-18');
    expect(kinds(a, 'PENAL').map((l) => [l.from, l.basePaise, l.amountPaise])).toEqual([['2026-02-15', 310_000n, 620n]]);
  });
});

describe('rounding mode and tie-break', () => {
  // ANNUAL_365 for 45 days is exactly 4,43,835.616… paise (above).
  const at = (over: Partial<SchemeConfigV2Input>) => run(cfg({ monthlyToDaily: 'ANNUAL_365', ...over }), '2026-01-15', '2026-03-01').interestPaise;
  it('PAISA → 4,43,836; RUPEE → 4,43,800 (₹4,438); RUPEE_UP → 4,43,900 (₹4,439)', () => {
    expect(at({ roundingMode: 'PAISA' })).toBe(443_836n);
    expect(at({ roundingMode: 'RUPEE' })).toBe(443_800n);
    expect(at({ roundingMode: 'RUPEE_UP', roundingTieBreak: null })).toBe(443_900n);
  });
  it('an exact half rupee: ₹1,005 × 10% a month × 30 days = ₹100.50 → HALF_UP ₹101, HALF_EVEN ₹100', () => {
    const half = (tie: 'HALF_UP' | 'HALF_EVEN') => run(cfg({ rateBps: 1000, roundingMode: 'RUPEE', roundingTieBreak: tie }), '2026-01-01', '2026-01-31', 100_500n).interestPaise;
    expect(half('HALF_UP')).toBe(10_100n);
    expect(half('HALF_EVEN')).toBe(10_000n);
    // ₹1,015 → ₹101.50: both go to ₹102 (102 is even).
    expect(run(cfg({ rateBps: 1000, roundingMode: 'RUPEE', roundingTieBreak: 'HALF_EVEN' }), '2026-01-01', '2026-01-31', 101_500n).interestPaise).toBe(10_200n);
  });
  it('an exact half paisa: 250 paise × 3% × 10/30 = 2.5 paise → HALF_UP 3, HALF_EVEN 2', () => {
    const half = (tie: 'HALF_UP' | 'HALF_EVEN') => run(cfg({ roundingTieBreak: tie }), '2026-01-01', '2026-01-11', 250n).interestPaise;
    expect(half('HALF_UP')).toBe(3n);
    expect(half('HALF_EVEN')).toBe(2n);
  });
});

describe('where rounding applies', () => {
  const annual365 = (roundingApplies: 'PER_DAY' | 'PER_BREAKDOWN_LINE' | 'PER_STATEMENT', over: Partial<SchemeConfigV2Input> = {}) =>
    run(cfg({ monthlyToDaily: 'ANNUAL_365', roundingApplies, ...over }), '2026-01-15', '2026-03-01');
  it('PER_DAY: one day = 36,00,000 ÷ 365 = 9,863.01 → 9,863 paise; × 45 days = 4,43,835', () => {
    const a = annual365('PER_DAY');
    expect(a.interestPaise).toBe(443_835n);
    expect(a.breakdown[0]!.formula).toBe('₹1,00,000 × 3% a month × 12 ÷ 365 = ₹98.63 a day (each day rounded to the nearest paisa, an exact half up) × 45 days = ₹4,438.35 (₹4,438.3561… before rounding each day)');
  });
  it('PER_BREAKDOWN_LINE: the line is rounded once: 4,43,835.616 → 4,43,836', () => {
    expect(annual365('PER_BREAKDOWN_LINE').interestPaise).toBe(443_836n);
  });
  it('PER_STATEMENT to the rupee: the line shows 4,43,835 (floored), the total is rounded once to ₹4,438: rounding −35 paise', () => {
    const a = annual365('PER_STATEMENT', { roundingMode: 'RUPEE' });
    expect(a.interestPaise).toBe(443_835n);
    expect(a.roundingAdjustmentPaise).toBe(-35n);
    expect(a.totalPaise).toBe(LAKH + 443_800n);
    expect(a.unroundedPaise).toBe('32400000/73');
    const r = a.breakdown.at(-1)!;
    expect(r).toMatchObject({ kind: 'ROUNDING', amountPaise: -35n, unroundedPaise: '32400000/73' });
    expect(r.formula).toBe('The lines add up to ₹4,438.3561… before rounding; the total is rounded to the nearest rupee, an exact half up once = ₹4,438. The lines above show ₹4,438.35, so rounding = -₹0.35');
  });
  it('PER_STATEMENT to the paisa over two lines (17 Dec 2027 → 31 Jan 2028 at 18% a year ÷ days in year)', () => {
    // Exact 73,972.6027 + 1,47,540.9836 = 2,21,513.5863 → 2,21,514. Lines floored: 73,972 + 1,47,540 = 2,21,512 → rounding +2.
    const c = cfg({ interestBasis: 'ANNUAL_RATE', rateBps: 1800, monthlyToDaily: null, annualToDaily: 'DIV_DAYS_IN_YEAR', roundingApplies: 'PER_STATEMENT' });
    const a = run(c, '2027-12-17', '2028-01-31');
    expect(a.breakdown.map((l) => l.amountPaise)).toEqual([73_972n, 147_540n, 2n]);
    expect(a.totalPaise - a.principalPaise).toBe(221_514n);
    // Same loan PER_DAY: 18,00,000 ÷ 365 = 4,931.51 → 4,932 × 15 = 73,980; 18,00,000 ÷ 366 = 4,918.03 → 4,918 × 30 = 1,47,540.
    expect(run({ ...c, roundingApplies: 'PER_DAY' }, '2027-12-17', '2028-01-31').interestPaise).toBe(221_520n);
  });
  it('PER_DAY with calendar months: 31 days at 3,00,000 ÷ 31 = 9,677.42 → 9,677 and 28 days at 3,00,000 ÷ 28 = 10,714.29 → 10,714', () => {
    // 9,677 × 31 = 2,99,987 and 10,714 × 28 = 2,99,992 → 5,99,979 (exact would be 6,00,000).
    const c = cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'CALENDAR_FROM_LOAN_DATE', roundingApplies: 'PER_DAY' });
    const a = run(c, '2026-01-15', '2026-03-15');
    expect(a.interestPaise).toBe(599_979n);
    expect(a.breakdown[0]!.formula).toContain('31 days × ₹96.77 + 28 days × ₹107.14');
  });
});

describe('imported loans (OPENING_BALANCE) accrue from the as-of date', () => {
  const opening: LoanEventLike = {
    seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-11-01', principalPaise: 28_100_000n, interestPaise: 5_901_000n,
    payload: { monthsDue: 7, lastPaidDate: '2026-04-01', lastPaidPaise: '843000' },
  };
  it('pending ₹59,010 + 30 days on ₹2,81,000 at 3% ÷ 30 (₹8,430) = ₹67,440', () => {
    const a = accrue([opening], stored(cfg({ minimumDays: 15 })), '2026-12-01');
    checkInvariants(a);
    expect(a.principalPaise).toBe(28_100_000n);
    expect(a.interestPaise).toBe(6_744_000n);
    expect(a.breakdown[0]!.formula).toBe('Interest pending when the loan was imported (as of 1 Nov 2026) = ₹59,010');
  });
  it('the minimum-days floor is not applied (the loan began before the as-of date): 5 days = ₹1,405', () => {
    const a = accrue([opening], stored(cfg({ minimumDays: 15 })), '2026-11-06', { closing: true });
    expect(a.interestPaise).toBe(5_901_000n + 140_500n);
  });
});

describe('principal changes move the base from their date (engine timeline, used by 3b top-ups and repayments)', () => {
  const tl = (delta: bigint) => ({
    start: '2026-01-01', openingInterestPaise: 0n, minimumDaysApply: true,
    changes: [{ date: '2026-01-01', deltaPaise: LAKH }, { date: '2026-01-31', deltaPaise: delta }],
  });
  it('a ₹50,000 top-up on 31 Jan: 30 days on ₹1,00,000 (₹3,000) + 30 days on ₹1,50,000 (₹4,500)', () => {
    const a = computeAccrual(tl(5_000_000n), cfg(), '2026-03-02', false);
    checkInvariants(a);
    expect(a.breakdown.map((l) => [l.basePaise, l.amountPaise])).toEqual([[LAKH, 300_000n], [15_000_000n, 450_000n]]);
    expect(a.principalPaise).toBe(15_000_000n);
  });
  it('₹50,000 repaid on 31 Jan: then 30 days on ₹50,000 (₹1,500)', () => {
    expect(computeAccrual(tl(-5_000_000n), cfg(), '2026-03-02', false).interestPaise).toBe(450_000n);
  });
  it('refuses a change that takes the principal below zero', () => {
    expect(() => computeAccrual(tl(-LAKH - 1n), cfg(), '2026-03-02', false)).toThrow(LoanEventError);
  });
});

describe('events and versions accrue refuses', () => {
  it('a scheme version whose rules were assumed (v1 upgraded, not re-saved)', () => {
    const v1 = { interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'DAYS_30', partMonth: 'PRO_RATA', minimumDays: 15, graceDays: 7,
      penalRateBps: 0, penalBasis: 'OVERDUE_INTEREST', rounding: 'RUPEE', tenureMonths: 12, maxLtvBps: 7500, loanPerGramPaise: { '916': '500000' }, emiMethod: null };
    expect(() => accrue([disbursal('2026-01-01', LAKH)], parseStoredSchemeConfig(v1), '2026-02-01')).toThrow(SchemeNotBookableError);
  });
  it('two starts, 3b servicing events, a date before the loan, a non-date', () => {
    const s = stored(cfg());
    expect(() => accrue([disbursal('2026-01-01', LAKH), { ...disbursal('2026-01-02', LAKH), seq: 2 }], s, '2026-02-01')).toThrow(LoanEventError);
    expect(() => accrue([disbursal('2026-01-01', LAKH), { ...disbursal('2026-01-02', 1n), seq: 2, kind: 'PAYMENT' }], s, '2026-02-01')).toThrow(/not supported yet/);
    expect(() => accrue([disbursal('2026-01-10', LAKH)], s, '2026-01-09')).toThrow(LoanEventError);
    expect(() => accrue([disbursal('2026-01-10', LAKH)], s, '10/01/2026')).toThrow(RangeError);
    expect(() => accrue([disbursal('2026-01-10', 0n)], s, '2026-02-01')).toThrow(LoanEventError);
  });
  it('no events: everything zero', () => {
    expect(accrue([], stored(cfg()), '2026-02-01')).toEqual({
      asOf: '2026-02-01', principalPaise: 0n, interestPaise: 0n, penalPaise: 0n, unroundedPaise: '0', roundingAdjustmentPaise: 0n, totalPaise: 0n, breakdown: [],
    });
  });
});

describe('allocatePayment (scheme allocationOrder)', () => {
  const dues = { INTEREST: 300_000n, PENAL: 50_000n, PRINCIPAL: LAKH };
  it('interest → penal → principal: ₹5,000 pays ₹3,000 interest, ₹500 penal, ₹1,500 principal', () => {
    expect(allocatePayment(500_000n, dues, ['INTEREST', 'PENAL', 'PRINCIPAL'])).toEqual({ INTEREST: 300_000n, PENAL: 50_000n, PRINCIPAL: 150_000n, excessPaise: 0n });
  });
  it('principal first: all ₹5,000 to principal', () => {
    expect(allocatePayment(500_000n, dues, ['PRINCIPAL', 'INTEREST', 'PENAL'])).toEqual({ INTEREST: 0n, PENAL: 0n, PRINCIPAL: 500_000n, excessPaise: 0n });
  });
  it('more than owed leaves an excess; bad orders are refused', () => {
    expect(allocatePayment(LAKH + 400_000n, dues, ['INTEREST', 'PENAL', 'PRINCIPAL']).excessPaise).toBe(50_000n);
    expect(() => allocatePayment(1n, dues, ['INTEREST', 'INTEREST', 'PRINCIPAL'])).toThrow(RangeError);
  });
});
