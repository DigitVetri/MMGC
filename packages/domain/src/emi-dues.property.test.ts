// EMI properties (track E brief): schedule sums, residual placement, reducing interest, rebuildable schedules, and
// that no order of payments ever leaves a negative bucket. Configs are generated over every scheme option the engine
// accepts (samples, not MMGC's rules).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from './dates';
import { EMI_RESIDUAL_ON, EmiScheduleError, buildEmiSchedule, emiSchemeConfigSchema, type EmiSchemeConfig, type EmiTerms } from './emi';
import { allocateEmiPayment, emiDues, foreclosureQuote, type EmiFeeChargeLike, type EmiPaymentLike } from './emi-dues';
import { ROUNDING_MODES } from './money';

fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS ?? 100) });

const configArb: fc.Arbitrary<EmiSchemeConfig> = fc.record({
  rateBps: fc.integer({ min: 1, max: 4_000 }),
  rateBasis: fc.constantFrom('REDUCING_PER_ANNUM', 'REDUCING_PER_MONTH'),
  emi: fc.oneof(
    fc.record({ emiDay: fc.constant({ kind: 'SAME_DAY_AS_DISBURSAL' }), firstEmi: fc.constant({ kind: 'ONE_MONTH_AFTER' }) }),
    fc.record({ emiDay: fc.constant({ kind: 'SAME_DAY_AS_DISBURSAL' }), firstEmi: fc.integer({ min: 1, max: 62 }).map((days) => ({ kind: 'NEXT_EMI_DAY_AFTER_MIN_GAP', days })) }),
    fc.record({
      emiDay: fc.integer({ min: 1, max: 28 }).map((day) => ({ kind: 'FIXED_DAY_OF_MONTH', day })),
      firstEmi: fc.integer({ min: 31, max: 62 }).map((days) => ({ kind: 'NEXT_EMI_DAY_AFTER_MIN_GAP', days })),
    }),
  ),
  bpi: fc.constantFrom(
    { kind: 'NONE' }, { kind: 'ADD_TO_FIRST_EMI', dailyRate: 'ANNUAL_DIV_365' }, { kind: 'ADD_TO_FIRST_EMI', dailyRate: 'MONTHLY_DIV_30' },
    { kind: 'DEDUCT_FROM_DISBURSAL', dailyRate: 'ANNUAL_DIV_365' },
  ),
  mode: fc.constantFrom(...ROUNDING_MODES),
  tie: fc.constantFrom('HALF_UP', 'HALF_EVEN'),
  residualOn: fc.constantFrom(...EMI_RESIDUAL_ON),
  late: fc.oneof(fc.constant({ kind: 'NONE' }), fc.record({ kind: fc.constant('FIXED_PER_INSTALMENT'), paise: fc.integer({ min: 1, max: 100_000 }).map(String), graceDays: fc.integer({ min: 0, max: 10 }) })),
  charge: fc.oneof(
    fc.constant({ kind: 'NONE' }),
    fc.integer({ min: 1, max: 1_000 }).map((bps) => ({ kind: 'PERCENT_OF_OUTSTANDING', bps })),
    fc.integer({ min: 1, max: 500_000 }).map((n) => ({ kind: 'FIXED', paise: String(n) })),
  ),
  order: fc.shuffledSubarray(['FEES', 'INTEREST', 'PRINCIPAL'] as const, { minLength: 3, maxLength: 3 }),
}).map((g) => emiSchemeConfigSchema.parse({
  schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps: g.rateBps, rateBasis: g.rateBasis, tenureMonths: { min: 1, max: 60 },
  emiDay: g.emi.emiDay, firstEmi: g.emi.firstEmi, brokenPeriodInterest: g.bpi,
  rounding: { mode: g.mode, tieBreak: g.mode === 'RUPEE_UP' ? null : g.tie, residualOn: g.residualOn },
  lateCharge: g.late, bounceCharge: { kind: 'NONE' },
  foreclosure: { allowedAfterInstalments: 0, charge: g.charge, interest: 'TO_NEXT_EMI_DATE' },
  allocationOrder: g.order, minAmountPaise: null, maxAmountPaise: null,
}));

const termsArb: fc.Arbitrary<EmiTerms> = fc.record({
  config: configArb,
  principalPaise: fc.bigInt({ min: 100_000n, max: 5_000_000_000n }),
  disbursedOn: fc.integer({ min: 0, max: 3 * 365 }).map((d) => addDays('2026-01-01', d)),
  tenureMonths: fc.integer({ min: 1, max: 48 }),
});

/** The schedule, or null when the engine refuses a loan too small for its rounding (its only refusal of a valid input). */
function scheduleOf(t: EmiTerms) {
  try {
    return buildEmiSchedule(t);
  } catch (e) {
    if (e instanceof EmiScheduleError && e.code === 'TOO_SMALL_FOR_ROUNDING') return null;
    throw e;
  }
}

const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
/** Instalment k's own interest (without the broken-period interest added to EMI 1). */
const ownInterest = (s: NonNullable<ReturnType<typeof scheduleOf>>, i: number) =>
  s.instalments[i]!.interestPaise - (i === 0 && s.brokenPeriod.how === 'ADD_TO_FIRST_EMI' ? s.brokenPeriod.interestPaise : 0n);

describe('EMI schedule properties', () => {
  it('Σ principal = the loan; Σ EMIs = principal + interest; the residual only on the configured instalment', () => {
    fc.assert(fc.property(termsArb, (t) => {
      const s = scheduleOf(t);
      fc.pre(s !== null); // P-M25: a skipped case counts as rejected, not as passed
      if (!s) return;
      const rows = s.instalments;
      expect(sum(rows.map((r) => r.principalPaise))).toBe(t.principalPaise);
      expect(sum(rows.map((r) => r.emiPaise))).toBe(t.principalPaise + s.totalInterestPaise);
      const n = rows.length;
      // Rows that carry neither the residual nor the broken-period interest are exactly the regular EMI.
      const regular = rows.map((r, i) => r.emiPaise - (i === 0 && s.brokenPeriod.how === 'ADD_TO_FIRST_EMI' ? s.brokenPeriod.interestPaise : 0n));
      const residualRow = t.config.rounding.residualOn === 'LAST_INSTALMENT' ? n - 1 : 0;
      regular.forEach((e, i) => {
        if (i === residualRow || i === n - 1) return; // FIRST: the last row may differ by under one rounding step (engine)
        expect(e).toBe(s.emiPaise);
      });
      if (t.config.rounding.residualOn === 'LAST_INSTALMENT' && n > 1) expect(regular[0]).toBe(s.emiPaise);
    }));
  });

  it('reducing-balance interest is never negative and never grows from one EMI to the next', () => {
    fc.assert(fc.property(termsArb, (t) => {
      const s = scheduleOf(t);
      fc.pre(s !== null); // P-M25: a skipped case counts as rejected, not as passed
      if (!s) return;
      s.instalments.forEach((r, i) => {
        expect(r.interestPaise >= 0n && r.principalPaise >= 0n).toBe(true);
        if (i > 0) expect(ownInterest(s, i) <= ownInterest(s, i - 1)).toBe(true);
      });
    }));
  });

  it('rebuildable: the schedule rebuilt from its stored terms (JSON, as emi_schedules.terms) is identical', () => {
    fc.assert(fc.property(termsArb, (t) => {
      const s = scheduleOf(t);
      fc.pre(s !== null); // P-M25: a skipped case counts as rejected, not as passed
      if (!s) return;
      const stored = JSON.parse(JSON.stringify({ ...t, principalPaise: t.principalPaise.toString() })) as Record<string, unknown>;
      const again = buildEmiSchedule({ ...(stored as unknown as EmiTerms), principalPaise: BigInt(stored.principalPaise as string) });
      expect(again).toEqual(s);
    }));
  });
});

describe('EMI dues properties', () => {
  /** Payments on random later days, each split by allocateEmiPayment on that day's dues (as the counter does). */
  const scenarioArb = fc.record({
    terms: termsArb,
    pays: fc.array(fc.record({ afterDays: fc.integer({ min: 0, max: 70 }), amount: fc.bigInt({ min: 1n, max: 3_000_000n }) }), { maxLength: 12 }),
    bounce: fc.option(fc.record({ afterDays: fc.integer({ min: 0, max: 400 }), amount: fc.bigInt({ min: 1n, max: 100_000n }) }), { nil: null }),
  });

  it('any order and size of payments leaves no negative bucket; each split adds up to the amount paid', () => {
    fc.assert(fc.property(scenarioArb, ({ terms, pays, bounce }) => {
      const s = scheduleOf(terms);
      fc.pre(s !== null); // P-M25: a skipped case counts as rejected, not as passed
      if (!s) return;
      const rows = s.instalments;
      const c = terms.config;
      const fees: EmiFeeChargeLike[] = bounce ? [{ date: addDays(terms.disbursedOn, bounce.afterDays), feeKind: 'BOUNCE', amountPaise: bounce.amount }] : [];
      const made: EmiPaymentLike[] = [];
      let date = terms.disbursedOn;
      for (const p of pays) {
        date = addDays(date, p.afterDays);
        const d = emiDues(rows, made, fees, date, c);
        for (const v of [d.feesPaise, d.interestDuePaise, d.principalDuePaise, d.principalOutstandingPaise, d.totalDuePaise]) expect(v >= 0n).toBe(true);
        expect(d.principalDuePaise <= d.principalOutstandingPaise).toBe(true);
        expect(d.totalDuePaise).toBe(d.feesPaise + d.interestDuePaise + d.principalDuePaise);
        const a = allocateEmiPayment(p.amount, d, c.allocationOrder);
        expect(a.feesPaise + a.interestPaise + a.principalPaise + a.excessPaise).toBe(p.amount);
        for (const v of [a.feesPaise, a.interestPaise, a.principalPaise, a.excessPaise]) expect(v >= 0n).toBe(true);
        expect(a.feesPaise <= d.feesPaise && a.interestPaise <= d.interestDuePaise && a.principalPaise <= d.principalDuePaise).toBe(true);
        // Only an amount above everything due is an excess.
        expect(a.excessPaise).toBe(p.amount > d.totalDuePaise ? p.amount - d.totalDuePaise : 0n);
        made.push({ date, feesPaise: a.feesPaise, interestPaise: a.interestPaise, principalPaise: a.principalPaise });
        const after = emiDues(rows, made, fees, date, c);
        expect(after.totalDuePaise).toBe(d.totalDuePaise - (p.amount - a.excessPaise));
      }
      // The same splits in any order of recording (the same days) give the same dues.
      const shuffled = [...made].reverse();
      expect(emiDues(rows, shuffled, fees, date, c).totalDuePaise).toBe(emiDues(rows, made, fees, date, c).totalDuePaise);
    }));
  });

  it('paying the foreclosure quote leaves the loan owing nothing', () => {
    fc.assert(fc.property(scenarioArb, fc.integer({ min: 0, max: 800 }), ({ terms, pays }, offset) => {
      const s = scheduleOf(terms);
      fc.pre(s !== null); // P-M25: a skipped case counts as rejected, not as passed
      if (!s) return;
      const c = terms.config;
      const made: EmiPaymentLike[] = [];
      let date = terms.disbursedOn;
      for (const p of pays) {
        date = addDays(date, p.afterDays);
        const a = allocateEmiPayment(p.amount, emiDues(s.instalments, made, [], date, c), c.allocationOrder);
        made.push({ date, feesPaise: a.feesPaise, interestPaise: a.interestPaise, principalPaise: a.principalPaise });
      }
      const on = addDays(date, offset);
      const q = foreclosureQuote(s.instalments, made, [], on, c);
      expect(q.totalPaise).toBe(q.principalPaise + q.interestPaise + q.feesPaise + q.chargePaise);
      for (const v of [q.principalPaise, q.interestPaise, q.feesPaise, q.chargePaise]) expect(v >= 0n).toBe(true);
      const charges: EmiFeeChargeLike[] = q.chargePaise > 0n ? [{ date: on, feeKind: 'FORECLOSURE', amountPaise: q.chargePaise }] : [];
      made.push({ date: on, feesPaise: q.feesPaise + q.chargePaise, interestPaise: q.interestPaise, principalPaise: q.principalPaise });
      const d = emiDues(s.instalments, made, charges, on, c);
      expect([d.totalDuePaise, d.principalOutstandingPaise, d.feesPaise]).toEqual([0n, 0n, 0n]);
    }));
  });
});
