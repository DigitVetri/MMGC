import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  cardRateBps, financialYearStart, interestStartDate, investmentTermsSchema, investorInterestSchedule, payoutWorkingDay,
  payoutRunNeedsMd, tdsForRun, tdsOnPayout, type InvestmentTerms, type InvestorTdsProfile, type TdsInvestorRule,
} from './funding-investments';

const base: ScheduleTerms = {
  method: 'DAILY_365', leapYear366: false, compounding: 'NONE', payoutDay: 'OWN_DATE', fixedDay: null,
  firstPeriod: 'PRO_RATA', lastPeriod: 'PRO_RATA', rounding: 'NEAREST_RUPEE',
};
type ScheduleTerms = Pick<InvestmentTerms, 'method' | 'leapYear366' | 'compounding' | 'payoutDay' | 'fixedDay' | 'firstPeriod' | 'lastPeriod' | 'rounding'>;
const L = 100n; // paise per rupee
const brief = (ls: ReturnType<typeof investorInterestSchedule>) => ls.map((l) => [l.periodFrom, l.dueDate, l.days, l.interestPaise / L, l.principalPaise / L]);

describe('investorInterestSchedule — worked examples', () => {
  it('DAILY_365, monthly on its own date: ₹5,00,000 at 12 % from 10 Jan 2026 for 3 months', () => {
    // A year's interest = 5,00,000 × 12 % = ₹60,000. 10 Jan → 10 Feb = 31 days: 60,000 × 31 ÷ 365 = 5,095.89 → ₹5,096.
    // 10 Feb → 10 Mar = 28 days: 60,000 × 28 ÷ 365 = 4,602.74 → ₹4,603. 10 Mar → 10 Apr = 31 days → ₹5,096, with the principal.
    const ls = investorInterestSchedule({ principalPaise: 50_000_000n, rateBpsPerYear: 1200, startDate: '2026-01-10', tenureMonths: 3, frequency: 'MONTHLY', terms: base });
    expect(brief(ls)).toEqual([
      ['2026-01-10', '2026-02-10', 31, 5096n, 0n],
      ['2026-02-10', '2026-03-10', 28, 4603n, 0n],
      ['2026-03-10', '2026-04-10', 31, 5096n, 500000n],
    ]);
    expect(ls[2]!.periodTo).toBe('2026-04-09');
  });

  it('rounding: down to the rupee (₹5,095) and to the paisa (₹5,095.89)', () => {
    const run = (rounding: ScheduleTerms['rounding']) => investorInterestSchedule({ principalPaise: 50_000_000n, rateBpsPerYear: 1200, startDate: '2026-01-10', tenureMonths: 1, frequency: 'MONTHLY', terms: { ...base, rounding } })[0]!.interestPaise;
    expect(run('DOWN_RUPEE')).toBe(509_500n);
    expect(run('PAISA')).toBe(509_589n); // 60,000 × 31 ÷ 365 = 5,095.8904
  });

  it('MONTHLY_FLAT: 1 % a month (12 % a year) is ₹5,000 every month whatever its days', () => {
    const ls = investorInterestSchedule({ principalPaise: 50_000_000n, rateBpsPerYear: 1200, startDate: '2026-01-10', tenureMonths: 3, frequency: 'MONTHLY', terms: { ...base, method: 'MONTHLY_FLAT' } });
    expect(ls.map((l) => l.interestPaise / L)).toEqual([5000n, 5000n, 5000n]);
  });

  it('MONTHLY_FLAT on the 31st: 31 Jan → 28 Feb → 31 Mar are whole months', () => {
    const ls = investorInterestSchedule({ principalPaise: 50_000_000n, rateBpsPerYear: 1200, startDate: '2026-01-31', tenureMonths: 2, frequency: 'MONTHLY', terms: { ...base, method: 'MONTHLY_FLAT' } });
    expect(brief(ls)).toEqual([['2026-01-31', '2026-02-28', 28, 5000n, 0n], ['2026-02-28', '2026-03-31', 31, 5000n, 500000n]]);
  });

  it('a fixed payout day (the 5th): broken first and last months pro-rata', () => {
    // From 20 Jan: the first payout is 5 Feb. 20 Jan → 5 Feb = 16 of the 31 days of 5 Jan → 5 Feb: 5,000 × 16 ÷ 31 = 2,580.65 → ₹2,581.
    // 5 Feb → 5 Mar and 5 Mar → 5 Apr are whole months: ₹5,000 each. Maturity 20 Apr: 5 Apr → 20 Apr = 15 of the 30 days
    // of 5 Apr → 5 May: 5,000 × 15 ÷ 30 = ₹2,500, with the principal.
    const terms: ScheduleTerms = { ...base, method: 'MONTHLY_FLAT', payoutDay: 'FIXED', fixedDay: 5 };
    const ls = investorInterestSchedule({ principalPaise: 50_000_000n, rateBpsPerYear: 1200, startDate: '2026-01-20', tenureMonths: 3, frequency: 'MONTHLY', terms });
    expect(brief(ls)).toEqual([
      ['2026-01-20', '2026-02-05', 16, 2581n, 0n],
      ['2026-02-05', '2026-03-05', 28, 5000n, 0n],
      ['2026-03-05', '2026-04-05', 31, 5000n, 0n],
      ['2026-04-05', '2026-04-20', 15, 2500n, 500000n],
    ]);
    // Interest starts from the first payout day; only completed periods are paid.
    const strict = investorInterestSchedule({ principalPaise: 50_000_000n, rateBpsPerYear: 1200, startDate: '2026-01-20', tenureMonths: 3, frequency: 'MONTHLY', terms: { ...terms, firstPeriod: 'FROM_NEXT_PERIOD', lastPeriod: 'COMPLETED_ONLY' } });
    expect(strict.map((l) => l.interestPaise / L)).toEqual([0n, 5000n, 5000n, 0n]);
    expect(strict[3]!.principalPaise).toBe(50_000_000n);
  });

  it('a fixed payout day that is the start date: no broken first month', () => {
    const ls = investorInterestSchedule({ principalPaise: 50_000_000n, rateBpsPerYear: 1200, startDate: '2026-01-05', tenureMonths: 2, frequency: 'MONTHLY', terms: { ...base, method: 'MONTHLY_FLAT', payoutDay: 'FIXED', fixedDay: 5, firstPeriod: 'FROM_NEXT_PERIOD', lastPeriod: 'COMPLETED_ONLY' } });
    expect(brief(ls)).toEqual([['2026-01-05', '2026-02-05', 31, 5000n, 0n], ['2026-02-05', '2026-03-05', 28, 5000n, 500000n]]);
  });

  it('quarterly, DAILY_365 with leap years on 366: ₹10,00,000 at 9 % from 1 Apr 2027 for a year', () => {
    // A year's interest = ₹90,000. 1 Apr → 1 Jul = 91 days: 90,000 × 91 ÷ 365 = 22,438.36 → ₹22,438. Jul → Oct = 92 days
    // → 22,684.93 → ₹22,685; Oct → 1 Jan 2028 = 92 days → ₹22,685. 1 Jan → 1 Apr 2028 = 91 days, all in 2028 (a leap
    // year): 90,000 × 91 ÷ 366 = 22,377.05 → ₹22,377 (÷ 365 it would be ₹22,438).
    const run = (leapYear366: boolean) => investorInterestSchedule({ principalPaise: 100_000_000n, rateBpsPerYear: 900, startDate: '2027-04-01', tenureMonths: 12, frequency: 'QUARTERLY', terms: { ...base, leapYear366 } });
    expect(run(true).map((l) => l.interestPaise / L)).toEqual([22438n, 22685n, 22685n, 22377n]);
    expect(run(false).map((l) => l.interestPaise / L)).toEqual([22438n, 22685n, 22685n, 22438n]);
  });

  it('a period across 1 Jan of a leap year splits its days: 15 Dec 2027 → 15 Jan 2028', () => {
    // 17 days in 2027 ÷ 365 + 14 days in 2028 ÷ 366: 90,000 × (17/365 + 14/366) = 4,191.78 + 3,442.62 = 7,634.40 → ₹7,634.
    const ls = investorInterestSchedule({ principalPaise: 100_000_000n, rateBpsPerYear: 900, startDate: '2027-12-15', tenureMonths: 1, frequency: 'MONTHLY', terms: { ...base, leapYear366: true } });
    expect(ls[0]!.interestPaise / L).toBe(7634n);
    expect(ls[0]!.basis).toBe('17 days ÷ 365 + 14 days ÷ 366');
  });

  it('a tenure that is not a multiple of the period: the last quarter is broken (pro-rata or not paid)', () => {
    // 4 months, quarterly, own date from 1 Jan 2026: 1 Jan → 1 Apr (90 days) and 1 Apr → 1 May (30 days).
    // MONTHLY_FLAT ₹1,00,000 at 12 %: ₹3,000 for the quarter, ₹1,000 for the last month.
    const run = (lastPeriod: ScheduleTerms['lastPeriod']) => investorInterestSchedule({ principalPaise: 10_000_000n, rateBpsPerYear: 1200, startDate: '2026-01-01', tenureMonths: 4, frequency: 'QUARTERLY', terms: { ...base, method: 'MONTHLY_FLAT', lastPeriod } });
    expect(brief(run('PRO_RATA'))).toEqual([['2026-01-01', '2026-04-01', 90, 3000n, 0n], ['2026-04-01', '2026-05-01', 30, 1000n, 100000n]]);
    expect(run('COMPLETED_ONLY').map((l) => l.interestPaise / L)).toEqual([3000n, 0n]);
  });

  it('half-yearly and yearly', () => {
    const h = investorInterestSchedule({ principalPaise: 10_000_000n, rateBpsPerYear: 1200, startDate: '2026-01-01', tenureMonths: 12, frequency: 'HALF_YEARLY', terms: { ...base, method: 'MONTHLY_FLAT' } });
    expect(h.map((l) => [l.dueDate, l.interestPaise / L])).toEqual([['2026-07-01', 6000n], ['2027-01-01', 6000n]]);
    const y = investorInterestSchedule({ principalPaise: 10_000_000n, rateBpsPerYear: 1200, startDate: '2026-01-01', tenureMonths: 24, frequency: 'YEARLY', terms: base });
    expect(y.map((l) => [l.dueDate, l.interestPaise / L])).toEqual([['2027-01-01', 12000n], ['2028-01-01', 12000n]]); // 365 days each
  });

  it('at maturity, simple: ₹1,00,000 at 10 % for a year of 365 days = ₹10,000 with the principal', () => {
    const ls = investorInterestSchedule({ principalPaise: 10_000_000n, rateBpsPerYear: 1000, startDate: '2026-06-01', tenureMonths: 12, frequency: 'AT_MATURITY', terms: base });
    expect(brief(ls)).toEqual([['2026-06-01', '2027-06-01', 365, 10000n, 100000n]]);
  });

  it('at maturity, compounded quarterly (MONTHLY_FLAT 12 %): 3,000 + 3,090 + 3,182.70 + 3,278.18 = 12,550.88 → ₹12,551', () => {
    // Each quarter 3 % on the balance: 1,00,000 → 1,03,000 → 1,06,090 → 1,09,272.70 → + 3,278.181 → 3,278.18 (to the paisa).
    const ls = investorInterestSchedule({ principalPaise: 10_000_000n, rateBpsPerYear: 1200, startDate: '2026-06-01', tenureMonths: 12, frequency: 'AT_MATURITY', terms: { ...base, method: 'MONTHLY_FLAT', compounding: 'QUARTERLY' } });
    expect(ls[0]!.interestPaise).toBe(1_255_100n);
    const paisa = investorInterestSchedule({ principalPaise: 10_000_000n, rateBpsPerYear: 1200, startDate: '2026-06-01', tenureMonths: 12, frequency: 'AT_MATURITY', terms: { ...base, method: 'MONTHLY_FLAT', compounding: 'QUARTERLY', rounding: 'PAISA' } });
    expect(paisa[0]!.interestPaise).toBe(1_255_088n);
  });

  it('at maturity, compounded monthly and yearly', () => {
    // Yearly on a 12-month tenure is one step = simple: ₹12,000. Monthly 1 %: 1,000 + 1,010 + 1,020.10 + 1,030.30 + 1,040.60 + 1,051.01 + 1,061.52
    // + 1,072.14 + 1,082.86 + 1,093.69 + 1,104.62 + 1,115.67 = 12,682.51 (each step to the paisa; exact (1.01¹² − 1) would be 12,682.50).
    const run = (compounding: ScheduleTerms['compounding']) => investorInterestSchedule({ principalPaise: 10_000_000n, rateBpsPerYear: 1200, startDate: '2026-06-01', tenureMonths: 12, frequency: 'AT_MATURITY', terms: { ...base, method: 'MONTHLY_FLAT', compounding, rounding: 'PAISA' } })[0]!.interestPaise;
    expect(run('YEARLY')).toBe(1_200_000n);
    expect(run('MONTHLY')).toBe(1_268_251n);
  });

  it('properties: contiguous periods from start to maturity; principal only on the last line; interest never negative', () => {
    fc.assert(fc.property(
      fc.record({
        p: fc.bigInt({ min: 1_000_00n, max: 5_00_00_000_00n }), r: fc.integer({ min: 100, max: 3000 }),
        day: fc.integer({ min: 0, max: 1500 }), tenure: fc.integer({ min: 1, max: 60 }),
        freq: fc.constantFrom('MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'AT_MATURITY' as const),
        method: fc.constantFrom('MONTHLY_FLAT', 'DAILY_365' as const), leap: fc.boolean(), fixed: fc.option(fc.integer({ min: 1, max: 28 }), { nil: null }),
        first: fc.constantFrom('PRO_RATA', 'FROM_NEXT_PERIOD' as const), last: fc.constantFrom('PRO_RATA', 'COMPLETED_ONLY' as const),
      }),
      (x) => {
        const start = new Date(Date.UTC(2025, 0, 1) + x.day * 86_400_000).toISOString().slice(0, 10);
        const ls = investorInterestSchedule({ principalPaise: x.p, rateBpsPerYear: x.r, startDate: start, tenureMonths: x.tenure, frequency: x.freq,
          terms: { ...base, method: x.method, leapYear366: x.leap, payoutDay: x.fixed ? 'FIXED' : 'OWN_DATE', fixedDay: x.fixed, firstPeriod: x.first, lastPeriod: x.last, rounding: 'PAISA' } });
        expect(ls[0]!.periodFrom).toBe(start);
        for (let i = 1; i < ls.length; i++) expect(ls[i]!.periodFrom).toBe(ls[i - 1]!.dueDate);
        const maturity = ls.at(-1)!.dueDate;
        expect(ls.reduce((a, l) => a + l.days, 0)).toBe(Math.round((Date.parse(maturity) - Date.parse(start)) / 86_400_000));
        expect(ls.slice(0, -1).every((l) => l.principalPaise === 0n)).toBe(true);
        expect(ls.at(-1)!.principalPaise).toBe(x.p);
        expect(ls.every((l) => l.interestPaise >= 0n && l.days > 0)).toBe(true);
        // DAILY_365 without leap days, every period paid: Σ interest is the whole-tenure interest within a paisa per line.
        if (x.method === 'DAILY_365' && !x.leap && x.first === 'PRO_RATA' && x.last === 'PRO_RATA' && x.freq !== 'AT_MATURITY') {
          const days = BigInt(ls.reduce((a, l) => a + l.days, 0));
          const whole = (x.p * BigInt(x.r) * days * 2n + 10000n * 365n) / (2n * 10000n * 365n);
          const sum = ls.reduce((a, l) => a + l.interestPaise, 0n);
          expect(sum - whole <= BigInt(ls.length) && whole - sum <= BigInt(ls.length)).toBe(true);
        }
      },
    ), { numRuns: 300 });
  });
});

describe('tdsOnPayout — every tds.investor option', () => {
  const rule: TdsInvestorRule = {
    mode: 'PER_INVESTOR', section: '194A', rateBps: 1000, formRates: {}, thresholdPaise: '4000000', seniorThresholdPaise: '5000000',
    countPer: 'INVESTOR', onCrossing: 'WHOLE_YEAR', noPan: 'HIGHER_RATE', noPanRateBps: 2000, inoperativePan: 'AS_NO_PAN', form15WarnAbovePaise: null, rounding: 'NEAREST_RUPEE',
  };
  const who: InvestorTdsProfile = { form: 'INDIVIDUAL', senior: false, pan: 'VALID', rateBps: null, form15Fy: null, lowerCert: null };
  const R = (n: number) => BigInt(n) * 100n;
  const pay = (r: TdsInvestorRule, w: InvestorTdsProfile, interest: number, soFar: number, tdsSoFar = 0) =>
    tdsOnPayout(r, w, { date: '2026-12-10', interestPaise: R(interest), yearSoFarPaise: R(soFar), yearTdsSoFarPaise: R(tdsSoFar) });
  const amt = (x: ReturnType<typeof tdsOnPayout>) => (x.kind === 'TDS' ? x.tdsPaise / 100n : x.kind);

  it('within the yearly threshold: nothing (₹30,000 + ₹5,000 ≤ ₹40,000)', () => expect(amt(pay(rule, who, 5000, 30000))).toBe('NONE'));
  it('crossing, WHOLE_YEAR: 10 % on the year so far — 30,000 + 15,000 = 45,000 → ₹4,500', () => expect(amt(pay(rule, who, 15000, 30000))).toBe(4500n));
  it('after crossing: only this payout — 10 % of ₹5,000 = ₹500', () => expect(amt(pay(rule, who, 5000, 45000, 4500))).toBe(500n));
  it('crossing, FROM_CROSSING: only this payout — 10 % of ₹15,000 = ₹1,500', () => expect(amt(pay({ ...rule, onCrossing: 'FROM_CROSSING' }, who, 15000, 30000))).toBe(1500n));
  it('WHOLE_YEAR never takes more than the payout: 39,000 + 2,000 → 10 % of 41,000 = 4,100, capped at ₹2,000', () => expect(amt(pay(rule, who, 2000, 39000))).toBe(2000n));
  it('a senior citizen\'s threshold (₹50,000): 45,000 → nothing', () => expect(amt(pay(rule, { ...who, senior: true }, 15000, 30000))).toBe('NONE'));
  it('Form 15G/15H for this financial year: nothing; for last year: deducted', () => {
    expect(amt(pay(rule, { ...who, form15Fy: '2026-04-01' }, 15000, 30000))).toBe('NONE');
    expect(amt(pay(rule, { ...who, form15Fy: '2025-04-01' }, 15000, 30000))).toBe(4500n);
  });
  it('no PAN: the higher rate (20 % of 45,000 = ₹9,000), or held when the rule blocks it', () => {
    expect(amt(pay(rule, { ...who, pan: 'NONE' }, 15000, 30000))).toBe(9000n);
    expect(amt(pay({ ...rule, noPan: 'BLOCK', noPanRateBps: null }, { ...who, pan: 'NONE' }, 15000, 30000))).toBe('HOLD');
  });
  it('an inoperative PAN: as no PAN, or held', () => {
    expect(amt(pay(rule, { ...who, pan: 'INOPERATIVE' }, 15000, 30000))).toBe(9000n);
    expect(amt(pay({ ...rule, inoperativePan: 'HOLD' }, { ...who, pan: 'INOPERATIVE' }, 15000, 30000))).toBe('HOLD');
  });
  it('Accounts\' rate per investor (5 % → ₹2,250); ignored when the rule is FIXED', () => {
    expect(amt(pay(rule, { ...who, rateBps: 500 }, 15000, 30000))).toBe(2250n);
    expect(amt(pay({ ...rule, mode: 'FIXED' }, { ...who, rateBps: 500 }, 15000, 30000))).toBe(4500n);
  });
  it('PER_FORM: a firm at 20 % (₹9,000); a form with no rate uses the normal rate', () => {
    const r = { ...rule, mode: 'PER_FORM' as const, formRates: { FIRM: 2000 } };
    expect(amt(pay(r, { ...who, form: 'FIRM' }, 15000, 30000))).toBe(9000n);
    expect(amt(pay(r, { ...who, form: 'HUF' }, 15000, 30000))).toBe(4500n);
  });
  it('a lower-deduction certificate in force: its rate (2 % → ₹900); expired: the normal rate', () => {
    expect(amt(pay(rule, { ...who, lowerCert: { rateBps: 200, from: '2026-04-01', to: '2027-03-31' } }, 15000, 30000))).toBe(900n);
    expect(amt(pay(rule, { ...who, lowerCert: { rateBps: 200, from: '2025-04-01', to: '2026-03-31' } }, 15000, 30000))).toBe(4500n);
  });
  it('rounding: to the rupee (₹123.456 → ₹123) or to the paisa (₹123.46)', () => {
    const r = { ...rule, onCrossing: 'FROM_CROSSING' as const };
    const x = tdsOnPayout(r, who, { date: '2026-12-10', interestPaise: 123_456n, yearSoFarPaise: R(50000), yearTdsSoFarPaise: 0n });
    expect(x.kind === 'TDS' && x.tdsPaise).toBe(12_300n);
    const y = tdsOnPayout({ ...r, rounding: 'PAISA' }, who, { date: '2026-12-10', interestPaise: 123_456n, yearSoFarPaise: R(50000), yearTdsSoFarPaise: 0n });
    expect(y.kind === 'TDS' && y.tdsPaise).toBe(12_346n);
  });
  it('the financial year runs 1 April – 31 March', () => {
    expect(financialYearStart('2027-03-31')).toBe('2026-04-01');
    expect(financialYearStart('2027-04-01')).toBe('2027-04-01');
  });
});

describe('dates, rates and terms', () => {
  it('payout on a Sunday or holiday: the working day before (DV 7.188) or after', () => {
    // 6 Dec 2026 is a Sunday; 5 Dec a holiday here.
    expect(new Date('2026-12-06T00:00:00Z').getUTCDay()).toBe(0);
    expect(payoutWorkingDay('2026-12-06', new Set(), 'PREVIOUS')).toBe('2026-12-05');
    expect(payoutWorkingDay('2026-12-06', new Set(['2026-12-05']), 'PREVIOUS')).toBe('2026-12-04');
    expect(payoutWorkingDay('2026-12-06', new Set(['2026-12-07']), 'NEXT')).toBe('2026-12-08');
    expect(payoutWorkingDay('2026-12-04', new Set(), 'PREVIOUS')).toBe('2026-12-04');
  });
  it('interest runs from the money day, the next day or the receipt date', () => {
    expect(interestStartDate('MONEY_DAY', '2026-12-01', '2026-12-03')).toBe('2026-12-01');
    expect(interestStartDate('NEXT_DAY', '2026-12-31', '2026-12-03')).toBe('2027-01-01');
    expect(interestStartDate('RECEIPT_DATE', '2026-12-01', '2026-12-03')).toBe('2026-12-03');
  });
  it('the rate card: the best row the amount and tenure meet, plus the senior extra', () => {
    const rates = { mode: 'CARD' as const, seniorExtraBps: 50, card: [
      { minAmountPaise: '0', minMonths: 12, rateBpsPerYear: 1000 }, { minAmountPaise: '100000000', minMonths: 12, rateBpsPerYear: 1100 },
      { minAmountPaise: '100000000', minMonths: 24, rateBpsPerYear: 1150 }] };
    expect(cardRateBps(rates, 50_000_000n, 12, false)).toBe(1000);
    expect(cardRateBps(rates, 100_000_000n, 36, false)).toBe(1150);
    expect(cardRateBps(rates, 100_000_000n, 12, true)).toBe(1150);
    expect(cardRateBps(rates, 100_000_000n, 6, false)).toBeNull();
  });
  it('terms need the fixed day when payouts are on a fixed day, and max ≥ min', () => {
    const t = { method: 'DAILY_365', leapYear366: true, interestFrom: 'MONEY_DAY', frequencies: ['MONTHLY'], compounding: 'NONE', payoutDay: 'FIXED', fixedDay: null,
      firstPeriod: 'PRO_RATA', lastPeriod: 'PRO_RATA', rounding: 'NEAREST_RUPEE', tenureMonths: [12], minAmountPaise: '10000000', maxAmountPaise: null, lockInMonths: 6 };
    expect(investmentTermsSchema.safeParse(t).success).toBe(false);
    expect(investmentTermsSchema.safeParse({ ...t, fixedDay: 5 }).success).toBe(true);
    expect(investmentTermsSchema.safeParse({ ...t, fixedDay: 5, maxAmountPaise: '100' }).success).toBe(false);
  });
});

describe('D2 — TDS across a payout run (tdsForRun) and when an MD approves a run', () => {
  const rule: TdsInvestorRule = {
    mode: 'FIXED', section: '194A', rateBps: 1000, formRates: {}, thresholdPaise: '4000000', seniorThresholdPaise: null,
    countPer: 'INVESTOR', onCrossing: 'WHOLE_YEAR', noPan: 'HIGHER_RATE', noPanRateBps: 2000, inoperativePan: 'HOLD', form15WarnAbovePaise: null, rounding: 'NEAREST_RUPEE',
  };
  const who: InvestorTdsProfile = { form: 'INDIVIDUAL', senior: false, pan: 'VALID', rateBps: null, form15Fy: null, lowerCert: null };
  const R = (n: number) => BigInt(n) * 100n;
  const none = () => ({ interestPaise: 0n, tdsPaise: 0n });
  const amt = (m: Map<string, ReturnType<typeof tdsOnPayout>>, id: string) => { const x = m.get(id)!; return x.kind === 'TDS' ? x.tdsPaise / 100n : x.kind; };

  it('two investments of one investor in one run: ₹25,000 then ₹25,000 — the second crosses ₹40,000 and bears 10 % of ₹50,000', () => {
    const m = tdsForRun(rule, [
      { id: 'a', scope: 'V1', date: '2026-12-10', interestPaise: R(25000), profile: who },
      { id: 'b', scope: 'V1', date: '2026-12-10', interestPaise: R(25000), profile: who },
    ], none);
    expect(amt(m, 'a')).toBe('NONE');
    expect(amt(m, 'b')).toBe(5000n);
  });
  it('counted per investment: each ₹25,000 stays within the threshold', () => {
    const m = tdsForRun({ ...rule, countPer: 'INVESTMENT' }, [
      { id: 'a', scope: 'I1', date: '2026-12-10', interestPaise: R(25000), profile: who },
      { id: 'b', scope: 'I2', date: '2026-12-10', interestPaise: R(25000), profile: who },
    ], none);
    expect([amt(m, 'a'), amt(m, 'b')]).toEqual(['NONE', 'NONE']);
  });
  it('what was paid earlier this year counts (₹38,000 paid, ₹2,000 TDS so far not yet taken): ₹5,000 crosses → 10 % of ₹43,000 = ₹4,300', () => {
    const m = tdsForRun(rule, [{ id: 'a', scope: 'V1', date: '2026-12-10', interestPaise: R(5000), profile: who }], () => ({ interestPaise: R(38000), tdsPaise: 0n }));
    expect(amt(m, 'a')).toBe(4300n);
  });
  it('a held line (inoperative PAN, HOLD) adds nothing; a new financial year starts again from nothing', () => {
    const m = tdsForRun(rule, [
      { id: 'h', scope: 'V1', date: '2027-03-10', interestPaise: R(50000), profile: { ...who, pan: 'INOPERATIVE' } },
      { id: 'a', scope: 'V1', date: '2027-03-20', interestPaise: R(30000), profile: who },
      { id: 'b', scope: 'V1', date: '2027-04-10', interestPaise: R(30000), profile: who },
    ], (_s, fy) => (fy === '2026-04-01' ? { interestPaise: R(20000), tdsPaise: 0n } : none()));
    expect(amt(m, 'h')).toBe('HOLD');
    expect(amt(m, 'a')).toBe(5000n); // 20,000 + 30,000 crosses: 10 % of 50,000
    expect(amt(m, 'b')).toBe('NONE'); // FY 2027-28: within the threshold
  });
  it('payoutRunNeedsMd: every run; above an amount (counted); Accounts only', () => {
    expect(payoutRunNeedsMd({ mode: 'MD_RUN', abovePaise: null }, [R(1)])).toEqual({ needed: true, reason: 'EVERY_RUN', aboveCount: 0 });
    expect(payoutRunNeedsMd({ mode: 'MD_ABOVE', abovePaise: '5000000' }, [R(10000), R(60000), R(50000)])).toEqual({ needed: true, reason: 'ABOVE', aboveCount: 1 });
    expect(payoutRunNeedsMd({ mode: 'MD_ABOVE', abovePaise: '5000000' }, [R(50000)]).needed).toBe(false);
    expect(payoutRunNeedsMd({ mode: 'ACCOUNTS', abovePaise: null }, [R(9_99_999)]).needed).toBe(false);
  });
});
