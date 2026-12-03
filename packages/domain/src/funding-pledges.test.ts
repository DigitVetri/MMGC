// Stage 7 · B — pledge interest owed, worked examples per method (₹1,00,000 at 12 % a year from 31 Jan 2027), month ends.
import { describe, expect, it } from 'vitest';
import { ipmStatementPeriod, pledgeAmountGap, pledgeInterestOwed, pledgeRateOf, pledgeRefOf, type PledgeInterestTerms } from './funding-pledges';

const base: PledgeInterestTerms = { principalPaise: 10_000_000n, rateBpsPerYear: 1200, method: 'SIMPLE_DAILY_365', minimumDays: 0, startDate: '2027-01-31' };
const owed = (o: Partial<PledgeInterestTerms>, asOf: string) => pledgeInterestOwed({ ...base, ...o }, asOf);

describe('pledgeInterestOwed', () => {
  it('SIMPLE_DAILY_365: 28 days = ₹1,00,000 × 12 % × 28 / 365 = ₹920.55; nothing on day 0 or before the start', () => {
    expect(owed({}, '2027-02-28')).toBe(92_055n);
    expect(owed({}, '2027-01-31')).toBe(0n);
    expect(owed({}, '2027-01-01')).toBe(0n);
  });
  it('SIMPLE_DAILY_360: 28 days = ₹933.33', () => {
    expect(owed({ method: 'SIMPLE_DAILY_360' }, '2027-02-28')).toBe(93_333n);
  });
  it('the minimum days: released on day 2 with a 7-day minimum owes 7 days (₹230.14)', () => {
    expect(owed({ minimumDays: 7 }, '2027-02-02')).toBe(23_014n);
    expect(owed({ minimumDays: 7 }, '2027-01-31')).toBe(23_014n);
  });
  it('MONTHLY_FLAT: a full month (₹1,000) for each month started; 31 Jan → 28 Feb is one month, 1 Mar starts the second', () => {
    expect(owed({ method: 'MONTHLY_FLAT' }, '2027-02-01')).toBe(100_000n);
    expect(owed({ method: 'MONTHLY_FLAT' }, '2027-02-28')).toBe(100_000n);
    expect(owed({ method: 'MONTHLY_FLAT' }, '2027-03-01')).toBe(200_000n);
  });
  it('MONTHLY_COMPOUND: ₹1,000 added at 28 Feb; 3 more days on ₹1,01,000 = ₹99.62 → ₹1,099.62 at 3 Mar', () => {
    expect(owed({ method: 'MONTHLY_COMPOUND' }, '2027-02-27')).toBe(owed({}, '2027-02-27'));
    expect(owed({ method: 'MONTHLY_COMPOUND' }, '2027-02-28')).toBe(100_000n);
    expect(owed({ method: 'MONTHLY_COMPOUND' }, '2027-03-03')).toBe(100_000n + 9_962n);
    // Two months: 1,000 then 1,010.
    expect(owed({ method: 'MONTHLY_COMPOUND' }, '2027-03-31')).toBe(201_000n);
  });
  it('daily differences sum to the total (the accrual posts differences, so rounding never accumulates)', () => {
    let posted = 0n;
    for (let d = 1; d <= 120; d++) {
      const day = new Date(Date.UTC(2027, 0, 31 + d)).toISOString().slice(0, 10);
      const o = owed({ method: 'MONTHLY_COMPOUND' }, day);
      expect(o).toBeGreaterThanOrEqual(posted);
      posted = o;
    }
    expect(posted).toBe(owed({ method: 'MONTHLY_COMPOUND' }, '2027-05-31'));
  });
});

describe('rate, amount gap, reference', () => {
  it('the card rate unless overridden', () => {
    expect(pledgeRateOf(900, null)).toEqual({ rateBpsPerYear: 900, source: 'CARD' });
    expect(pledgeRateOf(900, 900)).toEqual({ rateBpsPerYear: 900, source: 'CARD' });
    expect(pledgeRateOf(900, 850)).toEqual({ rateBpsPerYear: 850, source: 'OVERRIDE' });
  });
  it('up to 5 % less is accepted; more than that needs an MD; more money is never accepted', () => {
    expect(pledgeAmountGap(10_000_000n, 10_000_000n)).toBe('SAME');
    expect(pledgeAmountGap(10_000_000n, 9_500_000n)).toBe('WITHIN');
    expect(pledgeAmountGap(10_000_000n, 9_499_999n)).toBe('NEEDS_MD');
    expect(pledgeAmountGap(10_000_000n, 10_000_001n)).toBe('MORE');
  });
  it('IPL-0044 (the PDF example)', () => {
    expect(pledgeRefOf(44)).toBe('IPL-0044');
    expect(pledgeRefOf(12345)).toBe('IPL-12345');
  });
});

describe('ipmStatementPeriod (DV 7.037)', () => {
  it('monthly: the month before; quarterly: the quarter before, only in a quarter\'s first month; across the year end', () => {
    expect(ipmStatementPeriod('2026-12-03', 'MONTHLY')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(ipmStatementPeriod('2027-01-01', 'MONTHLY')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(ipmStatementPeriod('2028-03-15', 'MONTHLY')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(ipmStatementPeriod('2027-01-02', 'QUARTERLY')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(ipmStatementPeriod('2027-04-01', 'QUARTERLY')).toEqual({ from: '2027-01-01', to: '2027-03-31' });
    expect(ipmStatementPeriod('2027-05-01', 'QUARTERLY')).toBeNull();
  });
});
