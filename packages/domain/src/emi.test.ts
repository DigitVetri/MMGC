// EMI schedule (REDUCING, MMGC 1.8): worked examples with the arithmetic, and properties.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { EMI_RESIDUAL_ON, EmiScheduleError, buildEmiSchedule, emiSchemeConfigSchema, type EmiSchemeConfig } from './emi';
import { dayNo, rat, roundR } from './interest-math';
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

  it('a fixed EMI day (5th) at least 31 days after 15 Jan: first EMI 5 Mar; 15 Jan → 5 Feb = 21 days of interest added to it', () => {
    // 1,00,000 × 12% × 21 ÷ 365 = 690.4109… → ₹690.41.
    const c = config({ emiDay: { kind: 'FIXED_DAY_OF_MONTH', day: 5 }, firstEmi: { kind: 'NEXT_EMI_DAY_AFTER_MIN_GAP', days: 31 },
      brokenPeriodInterest: { kind: 'ADD_TO_FIRST_EMI', dailyRate: 'ANNUAL_DIV_365' } });
    const s = buildEmiSchedule({ principalPaise: LAKH, disbursedOn: '2026-01-15', tenureMonths: 12, config: c });
    expect([s.instalments[0]!.dueDate, s.brokenPeriod.to, s.brokenPeriod.days, s.brokenPeriod.interestPaise]).toEqual(['2026-03-05', '2026-02-05', 21, 69_041n]);
    expect(s.instalments[0]!.emiPaise).toBe(888_488n + 69_041n);
    expect(s.netDisbursalPaise).toBe(LAKH);
    const deducted = buildEmiSchedule({ principalPaise: LAKH, disbursedOn: '2026-01-15', tenureMonths: 12,
      config: { ...c, brokenPeriodInterest: { kind: 'DEDUCT_FROM_DISBURSAL', dailyRate: 'ANNUAL_DIV_365' } } });
    expect([deducted.netDisbursalPaise, deducted.instalments[0]!.emiPaise]).toEqual([LAKH - 69_041n, 888_488n]);
  });

  it('I-1: a loan of the 29th, 30th or 31st, EMI on the loan day: first EMI the shorter month’s last day, no broken days, EMI ₹8,884.88', () => {
    // The first EMI month starts on the loan date itself (never one month back from a clamped due date: 28 Feb − 1 month
    // = 28 Jan would be before a loan of 31 Jan). Instalment 1's interest is a full month: 1,00,000 × 1% = ₹1,000.
    for (const [disbursedOn, first, second] of [
      ['2026-01-29', '2026-02-28', '2026-03-29'], ['2026-01-30', '2026-02-28', '2026-03-30'], ['2026-01-31', '2026-02-28', '2026-03-31'],
      ['2026-03-31', '2026-04-30', '2026-05-31'], ['2026-05-31', '2026-06-30', '2026-07-31'], ['2028-01-30', '2028-02-29', '2028-03-30'],
    ] as const) {
      const s = buildEmiSchedule({ principalPaise: LAKH, disbursedOn, tenureMonths: 12, config: config() });
      expect([s.instalments[0]!.dueDate, s.instalments[1]!.dueDate, s.brokenPeriod.days, s.brokenPeriod.to, s.emiPaise, s.instalments[0]!.interestPaise])
        .toEqual([first, second, 0, disbursedOn, 888_488n, 100_000n]);
    }
    // With a minimum gap of 40 days (EMI on the loan day): 31 Jan + 40 = 12 Mar → first EMI 31 Mar; its month starts 28 Feb
    // (one loan month after 31 Jan), so 31 Jan → 28 Feb = 28 broken days.
    const gap = buildEmiSchedule({ principalPaise: LAKH, disbursedOn: '2026-01-31', tenureMonths: 12,
      config: config({ firstEmi: { kind: 'NEXT_EMI_DAY_AFTER_MIN_GAP', days: 40 } }) });
    expect([gap.instalments[0]!.dueDate, gap.brokenPeriod.to, gap.brokenPeriod.days]).toEqual(['2026-03-31', '2026-02-28', 28]);
  });

  it('M-4: a fixed EMI day needs a first gap of at least 31 days (refused when the scheme is saved); then every loan date books', () => {
    // Gap 15 with day 5 would put the first EMI month before a loan of 10 Jan or 20 Jan: refused at save time.
    const fixed = (days: number) => ({ ...config(), emiDay: { kind: 'FIXED_DAY_OF_MONTH' as const, day: 5 }, firstEmi: { kind: 'NEXT_EMI_DAY_AFTER_MIN_GAP' as const, days } });
    expect(emiSchemeConfigSchema.safeParse(fixed(15)).success).toBe(false);
    expect(emiSchemeConfigSchema.safeParse(fixed(30)).success).toBe(false);
    const c = emiSchemeConfigSchema.parse(fixed(31));
    // 10 Jan + 31 = 10 Feb → 5 Mar (month from 5 Feb: 26 broken days); 20 Jan → 20 Feb → 5 Mar (16 days); 25 Jan → 5 Mar (11 days).
    expect((['2026-01-10', '2026-01-20', '2026-01-25'] as const).map((d) => {
      const s = buildEmiSchedule({ principalPaise: LAKH, disbursedOn: d, tenureMonths: 12, config: c });
      return [s.instalments[0]!.dueDate, s.brokenPeriod.days];
    })).toEqual([['2026-03-05', 26], ['2026-03-05', 16], ['2026-03-05', 11]]);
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
  it('every loan date books; Σ principal = the loan; EMI = the formula; interest = round(opening × r); the residual is small and on the chosen instalment', () => {
    const arb = fc.record({
      p: fc.bigInt({ min: 100_000n, max: 10_000_000_000n }), rateBps: fc.integer({ min: 1, max: 3_600 }), n: fc.integer({ min: 1, max: 60 }),
      basis: fc.constantFrom('REDUCING_PER_ANNUM' as const, 'REDUCING_PER_MONTH' as const), mode: fc.constantFrom(...ROUNDING_MODES),
      tie: fc.constantFrom('HALF_UP' as const, 'HALF_EVEN' as const), residualOn: fc.constantFrom(...EMI_RESIDUAL_ON),
      day: fc.integer({ min: 0, max: 3_000 }),
      when: fc.oneof(
        fc.constant({ emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' as const }, firstEmi: { kind: 'ONE_MONTH_AFTER' as const } }),
        fc.integer({ min: 1, max: 62 }).map((days) => ({ emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' as const }, firstEmi: { kind: 'NEXT_EMI_DAY_AFTER_MIN_GAP' as const, days } })),
        fc.record({ day: fc.integer({ min: 1, max: 28 }), days: fc.integer({ min: 31, max: 62 }) })
          .map((x) => ({ emiDay: { kind: 'FIXED_DAY_OF_MONTH' as const, day: x.day }, firstEmi: { kind: 'NEXT_EMI_DAY_AFTER_MIN_GAP' as const, days: x.days } })),
      ),
    });
    fc.assert(fc.property(arb, (r) => {
      const rateBps = r.basis === 'REDUCING_PER_MONTH' ? Math.max(1, Math.round(r.rateBps / 12)) : r.rateBps;
      const c = config({ rateBps, rateBasis: r.basis, ...r.when,
        rounding: { mode: r.mode, tieBreak: r.mode === 'RUPEE_UP' ? null : r.tie, residualOn: r.residualOn } });
      const disbursedOn = new Date(Date.UTC(2024, 0, 1) + r.day * 86_400_000).toISOString().slice(0, 10);
      let s;
      try {
        s = buildEmiSchedule({ principalPaise: r.p, disbursedOn, tenureMonths: r.n, config: c });
      } catch (e) {
        // Only a loan too small for the rounding may be refused (never a loan date: I-1, M-4).
        if (e instanceof EmiScheduleError && e.code === 'TOO_SMALL_FOR_ROUNDING') return;
        throw e;
      }
      const rows = s.instalments;
      const unit = r.mode === 'PAISA' ? 1 : 100;
      expect(rows.length).toBe(r.n);
      expect(rows.reduce((t, x) => t + x.principalPaise, 0n)).toBe(r.p);
      expect(rows.reduce((t, x) => t + x.emiPaise, 0n)).toBe(r.p + s.totalInterestPaise);
      expect(rows.at(-1)!.closingPaise).toBe(0n);
      expect(s.brokenPeriod.days >= 0 && dayNo(rows[0]!.dueDate) > dayNo(disbursedOn)).toBe(true);
      // The EMI is the formula P·r·(1+r)^n ÷ ((1+r)^n − 1), rounded per the scheme (checked in floating point, ± one unit).
      const rm = r.basis === 'REDUCING_PER_MONTH' ? rateBps / 10_000 : rateBps / 120_000;
      const g = (1 + rm) ** r.n;
      const formula = (Number(r.p) * rm * g) / (g - 1);
      expect(Math.abs(Number(s.emiPaise) - formula) <= unit + 1e-6 * formula).toBe(true);
      for (let i = 0; i < rows.length; i++) {
        const x = rows[i]!;
        expect(x.principalPaise >= 0n && x.interestPaise >= 0n).toBe(true);
        // Each month's interest is the opening balance × r, rounded (no broken-period interest in this property).
        const ratio = r.basis === 'REDUCING_PER_MONTH' ? { a: BigInt(rateBps), b: 10_000n } : { a: BigInt(rateBps), b: 120_000n };
        expect(x.interestPaise).toBe(roundR(rat(x.openingPaise * ratio.a, ratio.b), r.mode, r.mode === 'RUPEE_UP' ? null : r.tie));
        if (i > 0) expect(dayNo(x.dueDate) > dayNo(rows[i - 1]!.dueDate)).toBe(true);
      }
      // The residual (what the rounding leaves on the instalment that carries it) stays within about one unit per
      // instalment, grown by the rate: |difference| ≤ (n + 1) × unit × (1 + r)^n.
      const carrier = r.residualOn === 'LAST_INSTALMENT' ? rows.at(-1)! : rows[0]!;
      const bound = (r.n + 1) * unit * g;
      expect(Math.abs(Number(carrier.emiPaise - s.emiPaise)) <= bound).toBe(true);
      if (r.residualOn === 'LAST_INSTALMENT') for (const x of rows.slice(0, -1)) expect(x.emiPaise).toBe(s.emiPaise);
      else {
        for (const x of rows.slice(1, -1)) expect(x.emiPaise).toBe(s.emiPaise);
        if (r.n > 1) expect(rows.at(-1)!.emiPaise <= s.emiPaise).toBe(true);
      }
    }));
  });
});
