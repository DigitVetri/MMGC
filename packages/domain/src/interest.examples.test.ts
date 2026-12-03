/**
 * Worked examples for the interest engine — every scheme v2 option, computed by hand in the comments.
 * None of these numbers is MMGC's rule (MMGC has not supplied its scheme rules yet, PDF §20.1); they only prove the
 * arithmetic of each option to the paisa. P = principal, r = rate; 1 bp = 0.01 %, so 3 % = 300 bps; money in paise.
 */
import { describe, expect, it } from 'vitest';
import { accrue, allocatePayment, type Accrual, type AccrueOptions } from './interest';
import { computeAccrual } from './interest-engine';
import { LAKH, cfg, checkInvariants, disbursal, stored } from '../test/interest-helpers';
import { LoanEventError, type LoanEventLike } from './loan-balance';
import { SchemeNotBookableError, parseStoredSchemeConfig, type SchemeConfigV2, type SchemeConfigV2Input } from './scheme-v2';
import { tenureEndDate } from './index';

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
    const a = run({ ...demo, partMonthAsFull: { thresholdDays: 1 }, partMonthAppliesOn: 'ANY_SETTLEMENT' }, '2026-01-01', '2026-07-20', 28_100_000n);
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

/** Part month counted as full on any settlement, charged by extending to the month end (day-based conversions). */
const extend = (thresholdDays: number) => ({
  partMonthAsFull: { thresholdDays }, partMonthAppliesOn: 'ANY_SETTLEMENT' as const, partMonthCharge: 'EXTEND_TO_MONTH_END_DAYS' as const,
});

describe('part month counted as a full month (₹1,00,000 at 3%, calendar months from 15 Jan 2026, as of 20 Mar)', () => {
  // 15 Jan → 15 Mar = 2 months (59 days); 15 Mar → 20 Mar = 5 days into the month to 15 Apr (31 days).
  it('DIV_30, threshold 1: the 5 days count as the month to 15 Apr: 90 days ÷ 30 = 3 × ₹3,000 = ₹9,000', () => {
    const a = run(cfg({ ...extend(1), monthCounting: 'CALENDAR_FROM_LOAN_DATE' }), '2026-01-15', '2026-03-20');
    expect(a.breakdown.map((l) => [l.from, l.to, l.days, l.amountPaise])).toEqual([['2026-01-15', '2026-04-15', 90, 900_000n]]);
    expect(a.breakdown[0]!.formula).toContain('part month: 5 days of the month from 15 Mar 2026 (at least 1 day) count as the full month to 15 Apr 2026');
  });
  it('DIV_30, threshold 10: 5 days is less, so only the 64 days are charged: 64 ÷ 30 × ₹3,000 = ₹6,400', () => {
    const a = run(cfg({ ...extend(10), monthCounting: 'CALENDAR_FROM_LOAN_DATE' }), '2026-01-15', '2026-03-20');
    expect(a.interestPaise).toBe(640_000n);
  });
  it('CALENDAR_MONTH_THEN_DAILY, threshold 1: 2 months + the part month as 1 month = 3 months = ₹9,000', () => {
    const c = cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', partMonthAsFull: { thresholdDays: 1 }, partMonthAppliesOn: 'ANY_SETTLEMENT', monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    const a = run(c, '2026-01-15', '2026-03-20');
    expect(a.breakdown.map((l) => [l.to, l.months, l.amountPaise])).toEqual([['2026-04-15', 3, 900_000n]]);
  });
  it('CALENDAR_MONTH_THEN_DAILY, threshold 10: 2 months + 5/31 of a month = 6,00,000 + 15,00,000 ÷ 31 (48,387.10 → 48,387)', () => {
    const c = cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', partMonthAsFull: { thresholdDays: 10 }, partMonthAppliesOn: 'ANY_SETTLEMENT', monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    expect(run(c, '2026-01-15', '2026-03-20').interestPaise).toBe(648_387n);
  });
  it('ONE_MONTH_AT_MONTHLY_RATE (÷ 30): the 59 days to 15 Mar by days (₹5,900) + the part month as exactly one month (₹3,000) = ₹8,900', () => {
    // 1,00,00,000 × 3% × 59/30 = 5,90,000; the month 15 Mar → 15 Apr = 1,00,00,000 × 3% × 1 = 3,00,000.
    const c = cfg({ ...extend(1), partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    const a = run(c, '2026-01-15', '2026-03-20');
    expect(a.breakdown.map((l) => [l.from, l.to, l.months, l.amountPaise])).toEqual([['2026-01-15', '2026-03-15', 0, 590_000n], ['2026-03-15', '2026-04-15', 1, 300_000n]]);
    expect(a.breakdown[1]!.formula).toBe('₹1,00,000 × 3% a month × 1 month = ₹3,000 — part month: 5 days of the month from 15 Mar 2026 (at least 1 day) count as one month at the monthly rate');
  });
  it('ONE_MONTH_AT_MONTHLY_RATE with × 12 ÷ 365: 59 days = 36,00,000 × 59 ÷ 365 = 5,81,917.81 → 5,81,918, + ₹3,000 = ₹8,819.18', () => {
    // 1,00,00,000 × 3% × 12 × 59/365 = 21,24,00,000 ÷ 365 = 5,81,917.81 → 5,81,918; + 3,00,000 = 8,81,918.
    const c = cfg({ ...extend(1), partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', monthlyToDaily: 'ANNUAL_365', monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    expect(run(c, '2026-01-15', '2026-03-20').interestPaise).toBe(881_918n);
  });
  it('CLOSING_ONLY: a statement charges the 64 days (₹6,400); the closure counts the part month as full (₹9,000)', () => {
    const c = cfg({ ...extend(1), partMonthAppliesOn: 'CLOSING_ONLY', monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    expect(run(c, '2026-01-15', '2026-03-20').interestPaise).toBe(640_000n);
    expect(run(c, '2026-01-15', '2026-03-20', LAKH, { closing: true }).interestPaise).toBe(900_000n);
  });
  it('ONE_MONTH_AT_MONTHLY_RATE is the scheme’s rule even where it lowers the charge: a finished 28-day February costs 28/30', () => {
    // From 31 Jan: 31 Jan → 28 Feb is 28 days. On 27 Feb (27 days, threshold 1) the part month is one month = ₹3,000; on
    // 28 Feb the month is finished and charged by days: 28 ÷ 30 × ₹3,000 = ₹2,800. Not monotonic — inherent in this rule.
    const c = cfg({ ...extend(1), partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    expect(run(c, '2026-01-31', '2026-02-27').interestPaise).toBe(300_000n);
    expect(run(c, '2026-01-31', '2026-02-28').interestPaise).toBe(280_000n);
  });
  it('a date exactly on the monthly date has no part month', () => {
    const a = run(cfg({ ...extend(1), monthCounting: 'CALENDAR_FROM_LOAN_DATE' }), '2026-01-15', '2026-03-15');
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
    expect(top!.formula).toBe('Minimum 15 days of interest on closing (closed with 10 days charged): interest for 15 days ₹1,500 − interest charged above ₹1,000 = ₹500');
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
    const a = run(penal({ interestDueCycle: { kind: 'CALENDAR_MONTH_END' }, firstStubCycle: 'OWN_CYCLE', graceDays: 0 }), '2026-01-20', '2026-02-03');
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
  it('PER_STATEMENT to the rupee: the line shows 4,43,835 (floored), the total is rounded once to ₹4,438: rounding −35 paise, in the interest', () => {
    const a = annual365('PER_STATEMENT', { roundingMode: 'RUPEE' });
    expect(a.interestPaise).toBe(443_800n); // 4,43,835 shown + (−35) rounding: principal + interest + penal = total exactly
    expect(a.roundingAdjustmentPaise).toBe(-35n);
    expect(a.totalPaise).toBe(LAKH + 443_800n);
    expect(a.unroundedPaise).toBe('32400000/73');
    const r = a.breakdown.at(-1)!;
    expect(r).toMatchObject({ kind: 'ROUNDING', amountPaise: -35n, unroundedPaise: '32400000/73' });
    expect(r.formula).toBe('Exact total of the lines before rounding: ₹4,438.3561…. Rounded once (rounded to the nearest rupee, an exact half up): ₹4,438. The lines above show ₹4,438.35, so this line is -₹0.35 (counted in the interest)');
    // Allocation settles the total exactly: a payment of the total pays interest, penal and principal with nothing left.
    const paid = allocatePayment(a.totalPaise, { INTEREST: a.interestPaise, PENAL: a.penalPaise, PRINCIPAL: a.principalPaise }, ['INTEREST', 'PENAL', 'PRINCIPAL']);
    expect(paid).toEqual({ INTEREST: 443_800n, PENAL: 0n, PRINCIPAL: LAKH, excessPaise: 0n });
  });
  it('PER_STATEMENT on a tiny loan rounded below its interest: the rest comes off penal, nothing goes negative', () => {
    // ₹10 at 3% a month ÷ 30, due every 30 days, 0 grace, penal 2% on principal after the due date. As of day 40:
    // interest 40 days = 1,000 × 3% × 40/30 = 40 paise; penal 10 days = 1,000 × 2% × 10/30 = 6.67 paise (floored 6).
    // Exact 46.67 paise → nearest rupee ₹0 → rounding −46: interest 40 − 46 = −6 → 0, penal 6 − 6 = 0. Total = ₹10.
    const c = cfg({ roundingApplies: 'PER_STATEMENT', roundingMode: 'RUPEE', interestDueCycle: { kind: 'DAYS', days: 30 }, penalRateBps: 200,
      penalBasis: 'PRINCIPAL', penalStart: 'AFTER_INTEREST_DUE', penalFrom: 'GRACE_END' });
    const a = run(c, '2026-01-01', '2026-02-10', 1_000n);
    expect([a.interestPaise, a.penalPaise, a.roundingAdjustmentPaise, a.totalPaise]).toEqual([0n, 0n, -46n, 1_000n]);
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
  it('PER_BREAKDOWN_LINE rounds each whole month, so completing a month never lowers the total (₹121, rupee rounding)', () => {
    // ₹121 at 3% a month = 363 paise a month → ₹4. 14 Mar: 1 month (₹4) + 27/28 of the next (350.04 paise → ₹4) = ₹8.
    // 15 Mar: 2 whole months, each rounded: ₹4 + ₹4 = ₹8 (rounding the run once, 726 paise → ₹7, would drop a rupee).
    const c = cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'CALENDAR_FROM_LOAN_DATE', roundingMode: 'RUPEE' });
    expect(run(c, '2026-01-15', '2026-03-14', 12_100n).interestPaise).toBe(800n);
    const a = run(c, '2026-01-15', '2026-03-15', 12_100n);
    expect(a.interestPaise).toBe(800n);
    expect(a.breakdown[0]!.formula).toBe('₹121 × 3% a month × 2 months = ₹8 (exact ₹7.26, each month rounded to the nearest rupee, an exact half up)');
  });
  it('PER_DAY with calendar months: 31 days at 3,00,000 ÷ 31 = 9,677.42 → 9,677 and 28 days at 3,00,000 ÷ 28 = 10,714.29 → 10,714', () => {
    // 9,677 × 31 = 2,99,987 and 10,714 × 28 = 2,99,992 → 5,99,979 (exact would be 6,00,000).
    const c = cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'CALENDAR_FROM_LOAN_DATE', roundingApplies: 'PER_DAY' });
    const a = run(c, '2026-01-15', '2026-03-15');
    expect(a.interestPaise).toBe(599_979n);
    expect(a.breakdown[0]!.formula).toContain('31 days × ₹96.77 + 28 days × ₹107.14');
  });
});

describe('imported loans (OPENING_BALANCE) accrue from the day after the as-of date (MMGC 5.1: the sheet’s pending interest includes the import day); months and dues count from the chosen anchor', () => {
  const ASOF = { openingAnchor: { kind: 'AS_OF_DATE' as const } };
  const opening: LoanEventLike = {
    seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-11-01', principalPaise: 28_100_000n, interestPaise: 5_901_000n,
    payload: { monthsDue: 7, lastPaidDate: '2026-04-01', lastPaidPaise: '843000' },
  };
  it('pending ₹59,010 (up to and including 1 Nov) + 29 days from 2 Nov on ₹2,81,000 at 3% ÷ 30 (₹8,149) = ₹67,159', () => {
    // 2,81,00,000 × 3% = 8,43,000 a month; × 29/30 = 8,14,900. 59,01,000 + 8,14,900 = 67,15,900.
    const a = accrue([opening], stored(cfg({ minimumDays: 15 })), '2026-12-01', ASOF);
    checkInvariants(a);
    expect(a.principalPaise).toBe(28_100_000n);
    expect(a.interestPaise).toBe(6_715_900n);
    expect(a.breakdown[1]!.from).toBe('2026-11-02');
    expect(a.breakdown[0]!.formula).toBe('Interest pending when the loan was imported (as of 1 Nov 2026) = ₹59,010');
  });
  it('anchored at the as-of date the minimum-days floor is not applied (the real start is unknown): 2 Nov → 6 Nov = 4 days = ₹1,124', () => {
    // 8,43,000 × 4/30 = 1,12,400.
    const a = accrue([opening], stored(cfg({ minimumDays: 15 })), '2026-11-06', { closing: true, ...ASOF });
    expect(a.interestPaise).toBe(5_901_000n + 112_400n);
  });
  it('as of the import date itself: exactly the sheet (no day charged twice), under either day count', () => {
    for (const dayCount of ['LOAN_DAY_CHARGED_ASOF_NOT', 'BOTH_DAYS_CHARGED'] as const) {
      const a = accrue([opening], stored(cfg({ dayCount })), '2026-11-01', ASOF);
      checkInvariants(a);
      expect([a.principalPaise, a.interestPaise, a.penalPaise]).toEqual([28_100_000n, 5_901_000n, 0n]);
    }
    // The next day: both days charged charges 2 Nov (1 day, ₹281); the as-of day not charged charges nothing yet.
    expect(accrue([opening], stored(cfg({ dayCount: 'BOTH_DAYS_CHARGED' })), '2026-11-02', ASOF).interestPaise).toBe(5_901_000n + 28_100n);
    expect(accrue([opening], stored(cfg()), '2026-11-02', ASOF).interestPaise).toBe(5_901_000n);
    expect(() => accrue([opening], stored(cfg()), '2026-10-31', ASOF)).toThrow(/before the loan started \(2026-11-01\)/);
  });
  it('the anchor is required for an imported loan, and the original date cannot be after the opening balance', () => {
    expect(() => accrue([opening], stored(cfg()), '2026-12-01')).toThrow(/import date or from the original loan date/);
    expect(() => accrue([opening], stored(cfg()), '2026-12-01', { openingAnchor: { kind: 'ORIGINAL_LOAN_DATE', loanDate: '2026-11-02' } })).toThrow(LoanEventError);
  });
  it('ORIGINAL_LOAN_DATE (15 Oct): dues on the 15th, so 15 Nov falls due inside the period and draws penal; AS_OF_DATE: due 1 Dec, none', () => {
    // Due each month on the loan day, 0 grace, penal 2% a month on overdue interest from the due date.
    // 2 Nov → 15 Nov = 13 days on ₹2,81,000 at 3% ÷ 30 = 8,43,000 × 13/30 = 3,65,300; 15 Nov → 20 Nov = 5 days = 1,40,500.
    // Penal on 3,65,300 due 15 Nov for 5 days: × 2% × 5/30 = 1,217.67 → 1,218.
    const c = cfg({ interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' }, monthCounting: 'CALENDAR_FROM_LOAN_DATE', penalRateBps: 200,
      penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE', penalFrom: 'DUE_DATE' });
    const orig = accrue([opening], stored(c), '2026-11-20', { openingAnchor: { kind: 'ORIGINAL_LOAN_DATE', loanDate: '2026-10-15' } });
    checkInvariants(orig);
    expect(orig.breakdown.filter((l) => l.kind === 'INTEREST').map((l) => [l.from, l.to, l.amountPaise])).toEqual([
      ['2026-11-01', '2026-11-01', 5_901_000n], ['2026-11-02', '2026-11-15', 365_300n], ['2026-11-15', '2026-11-20', 140_500n],
    ]);
    expect(orig.penalPaise).toBe(1_218n);
    const asOf = accrue([opening], stored(c), '2026-11-20', ASOF);
    expect(asOf.interestPaise).toBe(orig.interestPaise);
    expect(asOf.penalPaise).toBe(0n);
  });
  it('ORIGINAL_LOAN_DATE: minimum days count from the original date (25 Oct + 15 = 9 Nov): closed 5 Nov → 4 more days (₹400)', () => {
    // ₹1,00,000 opening principal, no pending interest. Charged 2 Nov → 5 Nov = 3 days (₹300); to 9 Nov = 7 days (₹700).
    const ob = { ...opening, principalPaise: LAKH, interestPaise: 0n };
    const a = accrue([ob], stored(cfg({ minimumDays: 15 })), '2026-11-05', { closing: true, openingAnchor: { kind: 'ORIGINAL_LOAN_DATE', loanDate: '2026-10-25' } });
    expect(kinds(a, 'MINIMUM_DAYS').map((l) => [l.from, l.to, l.amountPaise])).toEqual([['2026-11-05', '2026-11-09', 40_000n]]);
    expect(a.interestPaise).toBe(70_000n);
  });
});

describe('imported loan anchored at its original loan date: the loan month that straddles the import date (review I-4)', () => {
  // ₹1,00,000 imported as of 25 Mar 2026; original loan date 10 Jan 2026, so loan months start 10 Jan, 10 Feb, 10 Mar, 10 Apr.
  // The sheet's pending interest (₹1,500 here) covers the loan up to and including 25 Mar (MMGC 5.1). The loan month
  // 10 Mar → 10 Apr is 31 days; the engine charges its days from 26 Mar: 15 days.
  const ORIG = { openingAnchor: { kind: 'ORIGINAL_LOAN_DATE' as const, loanDate: '2026-01-10' } };
  const ob = (date: string, interestPaise: bigint): LoanEventLike => ({
    seq: 1, kind: 'OPENING_BALANCE', eventDate: date, principalPaise: LAKH, interestPaise, payload: { monthsDue: null, lastPaidDate: null, lastPaidPaise: null },
  });
  const imported = ob('2026-03-25', 150_000n);
  const charged = (a: Accrual) => a.breakdown.filter((l) => l.kind === 'INTEREST' && l.days > 0).map((l) => [l.from, l.to, l.days, l.months, l.amountPaise]);
  const oneMonth = (over: Partial<SchemeConfigV2Input> = {}) =>
    cfg({ ...extend(1), partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', monthCounting: 'CALENDAR_FROM_LOAN_DATE', ...over });

  it('ONE_MONTH_AT_MONTHLY_RATE, as of 5 Apr: the 15 days after the import cost 15/31 of ₹3,000 = 45,00,000 ÷ 31 = 1,45,161.29 → ₹1,451.61 (not a whole ₹3,000)', () => {
    // 1,00,00,000 × 3% × 15/31 = 45,00,000 ÷ 31 = 1,45,161.290… paise → to the paisa (half up) 1,45,161.
    const a = accrue([imported], stored(oneMonth()), '2026-04-05', ORIG);
    checkInvariants(a);
    expect(charged(a)).toEqual([['2026-03-26', '2026-04-10', 15, 0, 145_161n]]);
    expect(a.interestPaise).toBe(150_000n + 145_161n);
    expect(a.breakdown[1]!.formula).toBe(
      '₹1,00,000 × 3% a month × 15/31 (15 of the 31 days of the month from 10 Mar 2026) = ₹1,451.61 (exact ₹1,451.6129…, rounded to the nearest paisa, an exact half up)'
      + ' — part month: 26 days of the month from 10 Mar 2026 (at least 1 day) count as one month at the monthly rate, charged here from 26 Mar 2026 (the day after the import)',
    );
    // A closure on the same day (ANY_SETTLEMENT, no minimum days) charges the same.
    expect(accrue([imported], stored(oneMonth()), '2026-04-05', { ...ORIG, closing: true }).interestPaise).toBe(150_000n + 145_161n);
  });

  it('the other part-month options are unchanged: EXTEND_TO_MONTH_END_DAYS 15 ÷ 30 = ₹1,500; CALENDAR_MONTH_THEN_DAILY 15/31 = ₹1,451.61', () => {
    const ext = accrue([imported], stored(cfg({ ...extend(1), monthCounting: 'CALENDAR_FROM_LOAN_DATE' })), '2026-04-05', ORIG);
    expect(charged(ext)).toEqual([['2026-03-26', '2026-04-10', 15, 0, 150_000n]]);
    const cal = cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', partMonthAsFull: { thresholdDays: 1 }, partMonthAppliesOn: 'ANY_SETTLEMENT', monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    expect(charged(accrue([imported], stored(cal), '2026-04-05', ORIG))).toEqual([['2026-03-26', '2026-04-10', 15, 0, 145_161n]]);
  });

  it('a later loan month is still one whole month: as of 15 Apr, 26 Mar → 10 Apr by days ÷ 30 (15 days: ₹1,500) and 10 Apr → 10 May one month (₹3,000)', () => {
    // The straddled month is finished, so it is charged by days (÷ 30); only the unfinished month counts as one month.
    const a = accrue([imported], stored(oneMonth()), '2026-04-15', ORIG);
    expect(charged(a)).toEqual([['2026-03-26', '2026-04-10', 15, 0, 150_000n], ['2026-04-10', '2026-05-10', 30, 1, 300_000n]]);
  });

  it('closing with minimum days: the hypothetical month that straddles the import costs its share too (25 Feb → 25 Mar is 28 days; 25 after the import day)', () => {
    // Original loan date 25 Jan 2026, imported 27 Feb (no pending interest), minimum 45 days (to 11 Mar), part month as
    // full from 10 days. Closed 3 Mar: 28 Feb → 3 Mar = 3 days ÷ 30 = 30,000 (6 days into the month from 25 Feb: under
    // 10, no part month). Had it run to 11 Mar (14 days into the month, at least 10) the month to 25 Mar counts as one
    // month; its 25 days from 28 Feb cost 25/28 × 3,00,000 = 2,67,857.14 → 2,67,857. Top-up 2,67,857 − 30,000 = 2,37,857.
    const c = oneMonth({ partMonthAsFull: { thresholdDays: 10 }, minimumDays: 45 });
    const a = accrue([ob('2026-02-27', 0n)], stored(c), '2026-03-03', { closing: true, openingAnchor: { kind: 'ORIGINAL_LOAN_DATE', loanDate: '2026-01-25' } });
    checkInvariants(a);
    expect(charged(a)).toEqual([['2026-02-28', '2026-03-03', 3, 0, 30_000n]]);
    expect(kinds(a, 'MINIMUM_DAYS').map((l) => [l.from, l.to, l.amountPaise])).toEqual([['2026-03-03', '2026-03-25', 237_857n]]);
    expect(a.interestPaise).toBe(267_857n);
  });
});

describe('principal changes move the base from their date (engine timeline, used by 3b top-ups and repayments)', () => {
  const tl = (delta: bigint) => ({
    start: '2026-01-01', anchor: '2026-01-01', openingInterestPaise: 0n, minimumDaysFrom: '2026-01-01',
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
    expect(() => accrue([disbursal('2026-01-01', LAKH), { ...disbursal('2026-01-02', 1n), seq: 2, kind: 'PAYMENT' }], s, '2026-02-01')).toThrow(/payment details could not be read/);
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

describe('which days are charged (dayCount)', () => {
  // ₹1,00,000 at 3% ÷ 30 = ₹100 a day, 1 Jan → 31 Jan.
  it('LOAN_DAY_CHARGED_ASOF_NOT: 30 days (₹3,000); closed the same day: 0 days', () => {
    expect(run(cfg(), '2026-01-01', '2026-01-31').interestPaise).toBe(300_000n);
    expect(run(cfg(), '2026-01-01', '2026-01-01').interestPaise).toBe(0n);
  });
  it('BOTH_DAYS_CHARGED: 31 days (₹3,100), the line runs up to and including 31 Jan; closed the same day: 1 day (₹100)', () => {
    const a = run(cfg({ dayCount: 'BOTH_DAYS_CHARGED' }), '2026-01-01', '2026-01-31');
    expect(a.breakdown.map((l) => [l.from, l.to, l.days, l.amountPaise])).toEqual([['2026-01-01', '2026-02-01', 31, 310_000n]]);
    expect(run(cfg({ dayCount: 'BOTH_DAYS_CHARGED' }), '2026-01-01', '2026-01-01').interestPaise).toBe(10_000n);
  });
  it('BOTH_DAYS_CHARGED penal also includes the as-of day: 8 days late, 7 grace, GRACE_END → 2 days on ₹3,000 = ₹4', () => {
    // Due every 30 days: cycle 1 Jan → 31 Jan (₹3,000) due 31 Jan; as of 8 Feb it is 8 days late (> 7 grace).
    // Penal from 7 Feb up to and including 8 Feb = 2 days: 3,00,000 × 2% × 2/30 = 400 paise.
    const c = cfg({ dayCount: 'BOTH_DAYS_CHARGED', interestDueCycle: { kind: 'DAYS', days: 30 }, graceDays: 7, penalRateBps: 200,
      penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE', penalFrom: 'GRACE_END' });
    expect(run(c, '2026-01-01', '2026-02-08').penalPaise).toBe(400n);
  });
});

describe('dues at each month end: the first part month (firstStubCycle)', () => {
  // ₹1,00,000 at 3% ÷ 30 from 20 Jan 2026, penal 2% on overdue interest after 0 grace days.
  const c = (firstStubCycle: 'OWN_CYCLE' | 'FOLD_INTO_NEXT') => cfg({ interestDueCycle: { kind: 'CALENDAR_MONTH_END' }, firstStubCycle,
    penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE', penalFrom: 'GRACE_END' });
  it('OWN_CYCLE: 20 Jan → 1 Feb (12 days, ₹1,200) is due 31 Jan; by 3 Feb 3 days of penal (2.40)', () => {
    expect(run(c('OWN_CYCLE'), '2026-01-20', '2026-02-03').penalPaise).toBe(240n);
  });
  it('FOLD_INTO_NEXT: 20 Jan → 1 Mar (40 days, ₹4,000) is due 28 Feb; nothing due by 3 Feb; by 3 Mar 3 days on ₹4,000 = ₹8', () => {
    expect(run(c('FOLD_INTO_NEXT'), '2026-01-20', '2026-02-03').penalPaise).toBe(0n);
    const a = run(c('FOLD_INTO_NEXT'), '2026-01-20', '2026-03-03');
    expect(a.breakdown.filter((l) => l.kind === 'INTEREST').map((l) => [l.from, l.to, l.amountPaise])).toEqual([['2026-01-20', '2026-03-01', 400_000n], ['2026-03-01', '2026-03-03', 20_000n]]);
    expect(kinds(a, 'PENAL').map((l) => [l.from, l.basePaise, l.amountPaise])).toEqual([['2026-02-28', 400_000n, 800n]]);
  });
  it('a loan dated the 1st has no part month: both rules give the same dues', () => {
    expect(run(c('FOLD_INTO_NEXT'), '2026-02-01', '2026-03-05').penalPaise).toBe(run(c('OWN_CYCLE'), '2026-02-01', '2026-03-05').penalPaise);
  });
});

describe('more worked examples (review)', () => {
  it('tenure in months + penal after the tenure: 2 calendar months from 31 Dec 2025 end on 28 Feb 2026', () => {
    // Tenure end 28 Feb (31 Dec + 2 months, month end). As of 12 Mar: 12 days late > 7 grace; GRACE_END from 7 Mar:
    // 5 days on the principal: 1,00,00,000 × 2% × 5/30 = 33,333.33 → 33,333.
    const c = cfg({ tenure: { unit: 'MONTHS', count: 2 }, monthCounting: 'CALENDAR_FROM_LOAN_DATE', graceDays: 7, penalRateBps: 200,
      penalBasis: 'PRINCIPAL', penalStart: 'AFTER_TENURE_END', penalFrom: 'GRACE_END' });
    const a = run(c, '2025-12-31', '2026-03-12');
    expect(kinds(a, 'PENAL').map((l) => [l.from, l.to, l.amountPaise])).toEqual([['2026-03-07', '2026-03-12', 33_333n]]);
  });
  it('penal on a yearly rate: 18% a year ÷ 365, penal 6% a year on principal, 10 days late = 1,00,00,000 × 6% × 10/365 = 16,438.36 → 16,438', () => {
    const c = cfg({ interestBasis: 'ANNUAL_RATE', rateBps: 1800, monthlyToDaily: null, annualToDaily: 'DIV_365', interestDueCycle: { kind: 'DAYS', days: 30 },
      penalRateBps: 600, penalBasis: 'PRINCIPAL', penalStart: 'AFTER_INTEREST_DUE', penalFrom: 'GRACE_END' });
    const a = run(c, '2026-01-01', '2026-02-10');
    expect(kinds(a, 'PENAL').map((l) => [l.from, l.days, l.amountPaise])).toEqual([['2026-01-31', 10, 16_438n]]);
    expect(kinds(a, 'PENAL')[0]!.formula).toContain('₹1,00,000 × 6% a year ÷ 365 × 10 days = ₹164.38');
  });
  it('minimum days under PER_STATEMENT with calendar months: 45-day minimum, closed after 10 days', () => {
    // From 15 Jan: 45 days run to 1 Mar = 1 month (3,00,000) + 14/28 (1,50,000) = 4,50,000.
    // Charged: 10/31 of a month = 30,00,000 ÷ 31 = 96,774.19… (floored 96,774). Top-up exact 4,50,000 − 96,774.19… =
    // 3,53,225.80… (floored 3,53,225). Lines show 4,49,999; the exact total 4,50,000 rounds to itself → rounding +1.
    const c = cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'CALENDAR_FROM_LOAN_DATE', minimumDays: 45, roundingApplies: 'PER_STATEMENT' });
    const a = run(c, '2026-01-15', '2026-01-25', LAKH, { closing: true });
    expect(a.breakdown.map((l) => [l.kind, l.amountPaise])).toEqual([['INTEREST', 96_774n], ['MINIMUM_DAYS', 353_225n], ['ROUNDING', 1n]]);
    expect(a.interestPaise).toBe(450_000n);
  });
  it('a loan dated 29 Feb 2028: monthly dates 29 Mar, 29 Apr …; the next 28 Feb counts as its anniversary', () => {
    // 29 Feb → 29 Apr = 2 months (6,00,000); 29 Apr → 15 May = 16 of the 30 days to 29 May = 1,60,000. Total 7,60,000.
    const c = cfg({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    const a = run(c, '2028-02-29', '2028-05-15');
    expect(a.breakdown.map((l) => [l.from, l.to, l.months, l.amountPaise])).toEqual([['2028-02-29', '2028-04-29', 2, 600_000n], ['2028-04-29', '2028-05-15', 0, 160_000n]]);
    // 12 months later is 28 Feb 2029: exactly 12 months = 36,00,000.
    expect(run(c, '2028-02-29', '2029-02-28').breakdown.map((l) => [l.months, l.amountPaise])).toEqual([[12, 3_600_000n]]);
  });
  it('a very large loan stays exact: ₹1,000 crore at 3% a month for 45 days', () => {
    // DIV_30: 10^12 paise × 3% × 45/30 = 4,50,00,00,000 paise = ₹45 crore exactly.
    expect(run(cfg(), '2026-01-15', '2026-03-01', 10n ** 12n).interestPaise).toBe(45_000_000_000n);
    // × 12 ÷ 365: 10^12 × 300 × 12 × 45 ÷ (10,000 × 365) = 44,38,35,61,643.835… → 44,38,35,61,644 paise.
    expect(run(cfg({ monthlyToDaily: 'ANNUAL_365' }), '2026-01-15', '2026-03-01', 10n ** 12n).interestPaise).toBe(44_383_561_644n);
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
    expect(() => allocatePayment(1n, dues, ['INTEREST', 'PENAL', 'FEES' as never])).toThrow(RangeError);
    expect(() => allocatePayment(1n, { ...dues, PENAL: undefined as never }, ['INTEREST', 'PENAL', 'PRINCIPAL'])).toThrow(RangeError);
  });
});

describe('the tenure end: one helper (@mmgc/domain tenureEndDate) for the engine and the agreement PDF (review M-6)', () => {
  const months = (count: number, monthCounting: SchemeConfigV2['monthCounting']) => ({ tenure: { unit: 'MONTHS' as const, count }, monthCounting });
  it('calendar months keep the loan day (else that month’s last day); 30-day blocks and day tenures count days', () => {
    expect(tenureEndDate('2027-01-31', months(1, 'CALENDAR_FROM_LOAN_DATE'))).toBe('2027-02-28');
    expect(tenureEndDate('2028-01-31', months(1, 'CALENDAR_FROM_LOAN_DATE'))).toBe('2028-02-29');
    expect(tenureEndDate('2026-11-28', months(3, 'BLOCKS_OF_30_DAYS'))).toBe('2027-02-26');
    expect(tenureEndDate('2026-11-28', { tenure: { unit: 'DAYS', count: 90 }, monthCounting: null })).toBe('2027-02-26');
    expect(() => tenureEndDate('2026-11-28', months(3, null))).toThrow(RangeError);
    expect(() => tenureEndDate('2026-02-30', months(1, 'CALENDAR_FROM_LOAN_DATE'))).toThrow(RangeError);
  });
  it('penal after the tenure end starts on that date: a 1-month loan of 31 Jan 2027 ends 28 Feb; as of 3 Mar, 3 days of penal', () => {
    const c = cfg({ ...months(1, 'CALENDAR_FROM_LOAN_DATE'), penalRateBps: 200, penalBasis: 'PRINCIPAL', penalStart: 'AFTER_TENURE_END', penalFrom: 'DUE_DATE' });
    const a = run(c, '2027-01-31', '2027-03-03');
    expect(kinds(a, 'PENAL').map((l) => [l.from, l.to])).toEqual([[tenureEndDate('2027-01-31', c), '2027-03-03']]);
    expect(tenureEndDate('2027-01-31', c)).toBe('2027-02-28');
  });
});

describe('Q3 (product owner, 30 Nov): both days charged + a part month counted as full — the as-of day on the monthly date ends that month', () => {
  // ₹1,00,000 at 3% a month, calendar months from the loan date. Under BOTH_DAYS_CHARGED the as-of day is charged too,
  // so 15 Jan → 15 Feb would reach 1 day into the month from 15 Feb; that day ends the month instead of starting a part
  // month: 15 Jan → 15 Feb is one month, charged exactly as LOAN_DAY_CHARGED_ASOF_NOT charges it on 15 Feb.
  const both = (over: Partial<SchemeConfigV2Input> = {}) => cfg({
    dayCount: 'BOTH_DAYS_CHARGED', monthCounting: 'CALENDAR_FROM_LOAN_DATE', partMonthAsFull: { thresholdDays: 1 }, partMonthAppliesOn: 'ANY_SETTLEMENT', ...over,
  });
  const calendar = () => both({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY' });
  const lines = (a: Accrual) => a.breakdown.map((l) => [l.from, l.to, l.months, l.amountPaise]);

  it('CALENDAR_MONTH_THEN_DAILY: 15 Jan → 15 Feb = 1 month (₹3,000), no part month; a closure the same', () => {
    const a = run(calendar(), '2026-01-15', '2026-02-15');
    expect(lines(a)).toEqual([['2026-01-15', '2026-02-15', 1, 300_000n]]);
    expect(a.breakdown[0]!.formula).toBe('₹1,00,000 × 3% a month × 1 month = ₹3,000 — as of the monthly date 15 Feb 2026: with both days charged, that day ends the month, it does not start a part month');
    expect(run(calendar(), '2026-01-15', '2026-02-15', LAKH, { closing: true }).interestPaise).toBe(300_000n);
  });
  it('CALENDAR_MONTH_THEN_DAILY: 15 Jan → 16 Feb = 1 month + the part month counted as one month (2 days ≥ 1) = 2 months (₹6,000)', () => {
    expect(lines(run(calendar(), '2026-01-15', '2026-02-16'))).toEqual([['2026-01-15', '2026-03-15', 2, 600_000n]]);
  });
  it('÷ 30, EXTEND_TO_MONTH_END_DAYS: 15 Feb = the 31 days to 15 Feb (₹3,100, as LOAN_DAY_CHARGED_ASOF_NOT); 16 Feb = 59 days to 15 Mar (₹5,900)', () => {
    const c = both({ partMonthCharge: 'EXTEND_TO_MONTH_END_DAYS' });
    expect(lines(run(c, '2026-01-15', '2026-02-15'))).toEqual([['2026-01-15', '2026-02-15', 0, 310_000n]]);
    expect(run(cfg({ ...extend(1), monthCounting: 'CALENDAR_FROM_LOAN_DATE' }), '2026-01-15', '2026-02-15').interestPaise).toBe(310_000n);
    expect(lines(run(c, '2026-01-15', '2026-02-16'))).toEqual([['2026-01-15', '2026-03-15', 0, 590_000n]]);
  });
  it('÷ 30, ONE_MONTH_AT_MONTHLY_RATE: 15 Feb = the finished month by days (₹3,100); 16 Feb = ₹3,100 + the part month as one month (₹3,000)', () => {
    const c = both({ partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE' });
    expect(lines(run(c, '2026-01-15', '2026-02-15'))).toEqual([['2026-01-15', '2026-02-15', 0, 310_000n]]);
    expect(lines(run(c, '2026-01-15', '2026-02-16'))).toEqual([['2026-01-15', '2026-02-15', 0, 310_000n], ['2026-02-15', '2026-03-15', 1, 300_000n]]);
  });
  it('month-end clamping: 31 Jan → 28 Feb 2026 and 31 Jan → 29 Feb 2028 are 1 month; 31 Jan → 31 Mar 2026 is 2 months; 31 Jan → 1 Mar 2026 is 2 months (part month)', () => {
    expect(lines(run(calendar(), '2026-01-31', '2026-02-28'))).toEqual([['2026-01-31', '2026-02-28', 1, 300_000n]]);
    expect(lines(run(calendar(), '2028-01-31', '2028-02-29'))).toEqual([['2028-01-31', '2028-02-29', 1, 300_000n]]);
    expect(lines(run(calendar(), '2026-01-31', '2026-03-31'))).toEqual([['2026-01-31', '2026-03-31', 2, 600_000n]]);
    expect(lines(run(calendar(), '2026-01-31', '2026-03-01'))).toEqual([['2026-01-31', '2026-03-31', 2, 600_000n]]);
  });
  it('unchanged: the loan day itself (closed the same day) is still a part month; without a part-month rule both days are charged', () => {
    // Same day: 1 day into the first month (threshold 1) = one month.
    expect(run(calendar(), '2026-01-15', '2026-01-15').interestPaise).toBe(300_000n);
    // No part-month rule: 1 month + 1 day of the 28-day month from 15 Feb = 3,00,000 + 3,00,000 ÷ 28 (10,714.29 → 10,714).
    const noPart = cfg({ dayCount: 'BOTH_DAYS_CHARGED', monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    expect(run(noPart, '2026-01-15', '2026-02-15').interestPaise).toBe(310_714n);
    // CLOSING_ONLY on a statement: no part month applies, so both days are charged (32 days ÷ 30 = ₹3,200).
    const closingOnly = both({ partMonthCharge: 'EXTEND_TO_MONTH_END_DAYS', partMonthAppliesOn: 'CLOSING_ONLY' });
    expect(run(closingOnly, '2026-01-15', '2026-02-15').interestPaise).toBe(320_000n);
    expect(run(closingOnly, '2026-01-15', '2026-02-15', LAKH, { closing: true }).interestPaise).toBe(310_000n);
  });
  it('N-1: a part-month threshold of 7 days is not the decided case — 15 Jan → 15 Feb, ÷ 30, is 32 days (₹3,200), as before Q3', () => {
    // Open question for MMGC (decisions doc): should this also be one month (₹3,100)?
    const c = both({ partMonthAsFull: { thresholdDays: 7 }, partMonthCharge: 'EXTEND_TO_MONTH_END_DAYS' });
    expect(lines(run(c, '2026-01-15', '2026-02-15'))).toEqual([['2026-01-15', '2026-02-16', 0, 320_000n]]);
    expect(lines(run(both({ partMonthCharge: 'EXTEND_TO_MONTH_END_DAYS' }), '2026-01-15', '2026-02-15'))).toEqual([['2026-01-15', '2026-02-15', 0, 310_000n]]);
  });
});
