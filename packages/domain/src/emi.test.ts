// EMI schedule (REDUCING, MMGC 1.8): worked examples with the arithmetic, and properties.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { EMI_RESIDUAL_ON, EmiScheduleError, buildEmiSchedule, emiSchemeConfigSchema, type EmiSchemeConfig } from './emi';
import { dayNo } from './interest-math';
import { ROUNDING_MODES } from './money';

fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS ?? 100) });

const config = (over: Partial<EmiSchemeConfig> = {}): EmiSchemeConfig => emiSchemeConfigSchema.parse({
  schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps: 1_200, rateBasis: 'REDUCING_PER_ANNUM', tenureMonths: { min: 1, max: 60 },
  emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' }, firstEmi: { kind: 'ONE_MONTH_AFTER' }, brokenPeriodInterest: { kind: 'NONE' },
  rounding: { mode: 'PAISA', tieBreak: 'HALF_UP', residualOn: 'LAST_INSTALMENT' },
  lateCharge: { kind: 'NONE' }, bounceCharge: { kind: 'NONE' },
  foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'NONE' }, interest: 'TO_FORECLOSURE_DATE' },
  allocationOrder: ['FEES', 'INTEREST', 'PRINCIPAL'], minAmountPaise: null, maxAmountPaise: null, ...over,
});
const LAKH = 10_000_000n;

describe('REDUCING EMI schedule (worked examples)', () => {
  it('₹1,00,000 at 12% a year (1% a month) for 12 months: EMI ₹8,884.88; first rows by hand; the last instalment closes the loan', () => {
    // EMI = 1,00,000 × 0.01 × 1.01^12 ÷ (1.01^12 − 1) = 1,126.825 ÷ 0.126825 = 8,884.8788… → ₹8,884.88.
    // 1: interest 1,00,000 × 1% = 1,000.00; principal 7,884.88; left 92,115.12.
    // 2: interest 921.1512 → 921.15; principal 7,963.73; left 84,151.39.
    const s = buildEmiSchedule({ principalPaise: LAKH, disbursedOn: '2026-01-15', tenureMonths: 12, config: config() });
    expect(s.emiPaise).toBe(888_488n);
    expect(s.instalments.slice(0, 2).map((r) => [r.dueDate, r.interestPaise, r.principalPaise, r.closingPaise])).toEqual([
      ['2026-02-15', 100_000n, 788_488n, 9_211_512n], ['2026-03-15', 92_115n, 796_373n, 8_415_139n],
    ]);
    expect(s.instalments.reduce((t, r) => t + r.principalPaise, 0n)).toBe(LAKH);
    expect(s.instalments.at(-1)!.closingPaise).toBe(0n);
    expect(s.instalments.slice(0, 11).every((r) => r.emiPaise === 888_488n)).toBe(true);
    expect(s.brokenPeriod.days).toBe(0);
  });

  it('a fixed EMI day (5th) at least 30 days after 15 Jan: first EMI 5 Mar; 15 Jan → 5 Feb = 21 days of interest added to it', () => {
    // 1,00,000 × 12% × 21 ÷ 365 = 690.4109… → ₹690.41.
    const c = config({ emiDay: { kind: 'FIXED_DAY_OF_MONTH', day: 5 }, firstEmi: { kind: 'NEXT_EMI_DAY_AFTER_MIN_GAP', days: 30 },
      brokenPeriodInterest: { kind: 'ADD_TO_FIRST_EMI', dailyRate: 'ANNUAL_DIV_365' } });
    const s = buildEmiSchedule({ principalPaise: LAKH, disbursedOn: '2026-01-15', tenureMonths: 12, config: c });
    expect([s.instalments[0]!.dueDate, s.brokenPeriod.to, s.brokenPeriod.days, s.brokenPeriod.interestPaise]).toEqual(['2026-03-05', '2026-02-05', 21, 69_041n]);
    expect(s.instalments[0]!.emiPaise).toBe(888_488n + 69_041n);
    expect(s.netDisbursalPaise).toBe(LAKH);
    const deducted = buildEmiSchedule({ principalPaise: LAKH, disbursedOn: '2026-01-15', tenureMonths: 12,
      config: { ...c, brokenPeriodInterest: { kind: 'DEDUCT_FROM_DISBURSAL', dailyRate: 'ANNUAL_DIV_365' } } });
    expect([deducted.netDisbursalPaise, deducted.instalments[0]!.emiPaise]).toEqual([LAKH - 69_041n, 888_488n]);
  });

  it('every rule MMGC has not decided is required (1.9, 1.10, residualOn): no defaults', () => {
    const full = config();
    for (const key of ['emiDay', 'firstEmi', 'brokenPeriodInterest', 'lateCharge', 'bounceCharge', 'foreclosure', 'rounding'] as const) {
      const { [key]: _, ...rest } = full;
      expect(emiSchemeConfigSchema.safeParse(rest).success).toBe(false);
    }
    expect(emiSchemeConfigSchema.safeParse({ ...full, rounding: { mode: 'PAISA', tieBreak: 'HALF_UP' } }).success).toBe(false);
    expect(emiSchemeConfigSchema.safeParse({ ...full, method: 'FLAT' }).success).toBe(false);
    expect(emiSchemeConfigSchema.safeParse({ ...full, emiDay: { kind: 'FIXED_DAY_OF_MONTH', day: 5 } }).success).toBe(false);
  });

  it('refuses a tenure outside the scheme and an amount outside its limits', () => {
    expect(() => buildEmiSchedule({ principalPaise: LAKH, disbursedOn: '2026-01-15', tenureMonths: 61, config: config() })).toThrow(EmiScheduleError);
    expect(() => buildEmiSchedule({ principalPaise: LAKH, disbursedOn: '2026-01-15', tenureMonths: 12, config: config({ maxAmountPaise: '100' }) })).toThrow(/at most/);
  });
});

describe('REDUCING EMI schedule (properties)', () => {
  it('Σ principal = the loan amount; Σ EMIs = principal + interest; the rounding difference sits on the chosen instalment', () => {
    const arb = fc.record({
      p: fc.bigInt({ min: 100_000n, max: 10_000_000_000n }), rateBps: fc.integer({ min: 1, max: 3_600 }), n: fc.integer({ min: 1, max: 60 }),
      basis: fc.constantFrom('REDUCING_PER_ANNUM' as const, 'REDUCING_PER_MONTH' as const), mode: fc.constantFrom(...ROUNDING_MODES),
      tie: fc.constantFrom('HALF_UP' as const, 'HALF_EVEN' as const), residualOn: fc.constantFrom(...EMI_RESIDUAL_ON),
      day: fc.integer({ min: 0, max: 3_000 }),
    });
    fc.assert(fc.property(arb, (r) => {
      const c = config({ rateBps: r.basis === 'REDUCING_PER_MONTH' ? Math.max(1, Math.round(r.rateBps / 12)) : r.rateBps, rateBasis: r.basis,
        rounding: { mode: r.mode, tieBreak: r.mode === 'RUPEE_UP' ? null : r.tie, residualOn: r.residualOn } });
      const disbursedOn = new Date(Date.UTC(2024, 0, 1) + r.day * 86_400_000).toISOString().slice(0, 10);
      let s;
      try {
        s = buildEmiSchedule({ principalPaise: r.p, disbursedOn, tenureMonths: r.n, config: c });
      } catch (e) {
        if (e instanceof EmiScheduleError) return; // a loan too small for the rounding is refused, never mis-scheduled
        throw e;
      }
      const rows = s.instalments;
      expect(rows.length).toBe(r.n);
      expect(rows.reduce((t, x) => t + x.principalPaise, 0n)).toBe(r.p);
      expect(rows.reduce((t, x) => t + x.emiPaise, 0n)).toBe(r.p + s.totalInterestPaise);
      expect(rows.at(-1)!.closingPaise).toBe(0n);
      for (let i = 0; i < rows.length; i++) {
        expect(rows[i]!.principalPaise >= 0n && rows[i]!.interestPaise >= 0n).toBe(true);
        if (i > 0) expect(dayNo(rows[i]!.dueDate) > dayNo(rows[i - 1]!.dueDate)).toBe(true);
      }
      if (r.residualOn === 'LAST_INSTALMENT') for (const x of rows.slice(0, -1)) expect(x.emiPaise).toBe(s.emiPaise);
      else {
        for (const x of rows.slice(1, -1)) expect(x.emiPaise).toBe(s.emiPaise);
        if (r.n > 1) expect(rows.at(-1)!.emiPaise <= s.emiPaise).toBe(true);
      }
    }));
  });
});
