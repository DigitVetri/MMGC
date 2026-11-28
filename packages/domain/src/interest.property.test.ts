/** Property tests for the interest engine (fast-check). Worked examples with the arithmetic are in interest.examples.test.ts. */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { accrue, allocatePayment, type Accrual } from './interest';
import { addMonthsClamped, addR, dayNo, daysInYear, isoOf, rat, ratToString, roundR, sumR, yearOf, type Rational } from './interest-math';
import { checkInvariants, disbursal, stored } from './interest-test-helpers';
import {
  ALLOCATION_BUCKETS, ANNUAL_TO_DAILY, MONTHLY_TO_DAILY, MONTH_COUNTING_RULES, PENAL_BASES, PENAL_FROM, PENAL_START_RULES, ROUNDING_SCOPES,
  ROUNDING_TIE_BREAKS, monthCountingApplies, schemeConfigV2Schema, type SchemeConfigV2,
} from './scheme-v2';
import { ROUNDING_MODES } from './money';

const START_MIN = dayNo('2024-01-01');
const START_MAX = dayNo('2030-12-31');
const arbStart = fc.integer({ min: START_MIN, max: START_MAX }).map(isoOf);
const arbPrincipal = fc.bigInt({ min: 1n, max: 10_000_000_000n }); // up to ₹10 crore
const arbDays = fc.integer({ min: 0, max: 800 });

/** Any valid scheme v2 money configuration (conditional fields filled exactly where the schema requires them). */
const arbConfig: fc.Arbitrary<SchemeConfigV2> = fc
  .record({
    monthly: fc.boolean(),
    monthlyToDaily: fc.constantFrom(...MONTHLY_TO_DAILY),
    annualToDaily: fc.constantFrom(...ANNUAL_TO_DAILY),
    rateBps: fc.integer({ min: 1, max: 5_000 }),
    minimumDays: fc.integer({ min: 0, max: 60 }),
    graceDays: fc.integer({ min: 0, max: 30 }),
    penalRateBps: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 500 })),
    penalBasis: fc.constantFrom(...PENAL_BASES),
    penalStart: fc.constantFrom(...PENAL_START_RULES),
    penalFrom: fc.constantFrom(...PENAL_FROM),
    partMonth: fc.option(fc.integer({ min: 1, max: 31 }), { nil: null }),
    monthCounting: fc.constantFrom(...MONTH_COUNTING_RULES),
    due: fc.oneof(
      fc.integer({ min: 1, max: 120 }).map((days) => ({ kind: 'DAYS' as const, days })),
      fc.constant({ kind: 'MONTHLY_ON_LOAN_DAY' as const }),
      fc.constant({ kind: 'CALENDAR_MONTH_END' as const }),
    ),
    roundingMode: fc.constantFrom(...ROUNDING_MODES),
    tie: fc.constantFrom(...ROUNDING_TIE_BREAKS),
    applies: fc.constantFrom(...ROUNDING_SCOPES),
    tenureMonths: fc.boolean(),
    tenureCount: fc.integer({ min: 1, max: 24 }),
  })
  .map((r) => {
    const penal = r.penalRateBps > 0;
    const base = {
      schemaVersion: 2 as const, interestBasis: r.monthly ? 'MONTHLY_RATE' as const : 'ANNUAL_RATE' as const, rateBps: r.rateBps,
      monthlyToDaily: r.monthly ? r.monthlyToDaily : null, annualToDaily: r.monthly ? null : r.annualToDaily, minimumDays: r.minimumDays,
      graceDays: r.graceDays, penalRateBps: r.penalRateBps, penalBasis: penal ? r.penalBasis : null, penalStart: penal ? r.penalStart : null,
      penalFrom: penal ? r.penalFrom : null, partMonthAsFull: r.monthly && r.partMonth ? { thresholdDays: r.partMonth } : null,
      monthCounting: null as SchemeConfigV2['monthCounting'], interestDueCycle: r.due, roundingMode: r.roundingMode,
      roundingTieBreak: r.roundingMode === 'RUPEE_UP' ? null : r.tie, roundingApplies: r.applies,
      allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'] as SchemeConfigV2['allocationOrder'], loanPerGramPaise: { '916': '500000' }, maxLtvBps: 7500,
      tenure: r.tenureMonths ? { unit: 'MONTHS' as const, count: r.tenureCount } : { unit: 'DAYS' as const, count: r.tenureCount * 30 },
      minAmountPaise: null, maxAmountPaise: null, emiMethod: null,
    };
    if (monthCountingApplies(base)) base.monthCounting = r.due.kind === 'MONTHLY_ON_LOAN_DAY' ? 'CALENDAR_FROM_LOAN_DATE' : r.monthCounting;
    return schemeConfigV2Schema.parse(base);
  });

/** Plain interest only (no penal, part month or minimum days) — what the per-day oracle computes. */
const plain = (c: SchemeConfigV2): SchemeConfigV2 => {
  const out = { ...c, penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null, partMonthAsFull: null, minimumDays: 0 };
  return schemeConfigV2Schema.parse({ ...out, monthCounting: monthCountingApplies(out) ? (c.monthCounting ?? 'CALENDAR_FROM_LOAN_DATE') : null });
};

const accrueAt = (c: SchemeConfigV2, start: string, days: number, p: bigint, closing = false): Accrual =>
  accrue([disbursal(start, p)], stored(c), isoOf(dayNo(start) + days), { closing });

/**
 * Brute force: one day at a time, each day's share of the rate found independently of the engine's line splitting.
 * Returns the exact total and the PER_DAY-rounded total.
 */
function oracle(c: SchemeConfigV2, start: string, days: number, p: bigint): { exact: Rational; perDay: bigint } {
  const s = dayNo(start);
  const conv = c.monthlyToDaily ?? c.annualToDaily!;
  // Loan-month boundaries, only needed for CALENDAR_MONTH_THEN_DAILY.
  const bounds: number[] = [];
  if (conv === 'CALENDAR_MONTH_THEN_DAILY') {
    for (let k = 0; bounds.length === 0 || bounds.at(-1)! <= s + days; k++) {
      bounds.push(c.monthCounting === 'BLOCKS_OF_30_DAYS' ? s + 30 * k : dayNo(addMonthsClamped(start, k)));
    }
  }
  let exact: Rational = rat(0n);
  let perDay = 0n;
  for (let x = s; x < s + days; x++) {
    let den: number;
    let mult = 1n;
    if (conv === 'DIV_30') den = 30;
    else if (conv === 'ANNUAL_365') { den = 365; mult = 12n; }
    else if (conv === 'DIV_365') den = 365;
    else if (conv === 'DIV_DAYS_IN_YEAR') den = daysInYear(yearOf(x));
    else {
      const i = bounds.findIndex((b, j) => b <= x && bounds[j + 1]! > x);
      den = bounds[i + 1]! - bounds[i]!;
    }
    const daily = rat(p * BigInt(c.rateBps) * mult, 10_000n * BigInt(den));
    exact = addR(exact, daily);
    perDay += roundR(daily, c.roundingMode, c.roundingTieBreak);
  }
  return { exact, perDay };
}

fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS ?? 100) });

describe('interest engine properties', () => {
  it('every accrual keeps the invariant: Σ lines = interest + penal + rounding = total − principal', () => {
    fc.assert(fc.property(arbConfig, arbStart, arbDays, arbPrincipal, fc.boolean(), (c, start, days, p, closing) => {
      checkInvariants(accrueAt(c, start, days, p, closing));
    }));
  });

  it('the exact amount equals a day-by-day brute force for every conversion; PER_DAY equals the sum of rounded days', () => {
    fc.assert(fc.property(arbConfig.map(plain), arbStart, fc.integer({ min: 0, max: 400 }), arbPrincipal, (c, start, days, p) => {
      const o = oracle(c, start, days, p);
      const a = accrueAt(c, start, days, p);
      expect(a.unroundedPaise).toBe(ratToString(o.exact));
      if (c.roundingApplies === 'PER_DAY') expect(a.interestPaise).toBe(o.perDay);
    }));
  });

  it('is monotonic in days: the total never falls as the date moves on (every option, closing or not)', () => {
    fc.assert(fc.property(arbConfig, arbStart, arbDays, fc.integer({ min: 1, max: 60 }), arbPrincipal, fc.boolean(), (c, start, days, more, p, closing) => {
      const a = accrueAt(c, start, days, p, closing);
      const b = accrueAt(c, start, days + more, p, closing);
      expect(b.totalPaise >= a.totalPaise).toBe(true);
    }));
  });

  it('is additive over splits where the rule is: days [s, s+a) + [s+a, s+a+b) = [s, s+a+b) (per-day conversions, PER_DAY rounding)', () => {
    const perDay = arbConfig.map(plain).filter((c) => c.monthlyToDaily !== 'CALENDAR_MONTH_THEN_DAILY').map((c) => ({ ...c, roundingApplies: 'PER_DAY' as const }));
    fc.assert(fc.property(perDay, arbStart, fc.integer({ min: 0, max: 300 }), fc.integer({ min: 0, max: 300 }), arbPrincipal, (c, start, a, b, p) => {
      const whole = accrueAt(c, start, a + b, p);
      const first = accrueAt(c, start, a, p);
      const second = accrueAt(c, isoOf(dayNo(start) + a), b, p);
      expect(whole.interestPaise).toBe(first.interestPaise + second.interestPaise);
    }));
  });

  it('conversion equivalences: DIV_30 × 30 days = one month; × 12 ÷ 365 × 365 days = 12 months; one loan month = one month', () => {
    fc.assert(fc.property(arbStart, arbPrincipal, fc.integer({ min: 1, max: 5_000 }), (start, p, rateBps) => {
      const monthly = rat(p * BigInt(rateBps), 10_000n);
      const base = (over: Partial<SchemeConfigV2>) => plain(schemeConfigV2Schema.parse({
        schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps, monthlyToDaily: 'DIV_30', annualToDaily: null, minimumDays: 0, graceDays: 0,
        penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null, partMonthAsFull: null, monthCounting: null,
        interestDueCycle: { kind: 'DAYS', days: 7 }, roundingMode: 'PAISA', roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_STATEMENT',
        allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'], loanPerGramPaise: {}, maxLtvBps: null, tenure: { unit: 'DAYS', count: 30 },
        minAmountPaise: null, maxAmountPaise: null, emiMethod: null, ...over,
      }));
      expect(accrueAt(base({}), start, 30, p).unroundedPaise).toBe(ratToString(monthly));
      expect(accrueAt(base({ monthlyToDaily: 'ANNUAL_365' }), start, 365, p).unroundedPaise).toBe(ratToString(rat(monthly.n * 12n, monthly.d)));
      const cal = base({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
      const nextMonth = dayNo(addMonthsClamped(start, 1)) - dayNo(start);
      expect(accrueAt(cal, start, nextMonth, p).unroundedPaise).toBe(ratToString(monthly));
      const blocks = base({ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', monthCounting: 'BLOCKS_OF_30_DAYS' });
      expect(accrueAt(blocks, start, 30, p).unroundedPaise).toBe(ratToString(monthly));
      const annual = base({ interestBasis: 'ANNUAL_RATE', monthlyToDaily: null, annualToDaily: 'DIV_365' });
      expect(accrueAt(annual, start, 365, p).unroundedPaise).toBe(ratToString(monthly));
      // A whole calendar year at ÷ days-in-year is exactly the annual rate.
      const jan1 = `${start.slice(0, 4)}-01-01`;
      const dy = daysInYear(Number(start.slice(0, 4)));
      expect(accrueAt({ ...annual, annualToDaily: 'DIV_DAYS_IN_YEAR' }, jan1, dy, p).unroundedPaise).toBe(ratToString(monthly));
    }));
  });

  it('rounding never drifts: PER_STATEMENT totals are the exact total rounded once; PER_BREAKDOWN_LINE lines are each rounded', () => {
    fc.assert(fc.property(arbConfig, arbStart, arbDays, arbPrincipal, fc.boolean(), (c, start, days, p, closing) => {
      const a = accrueAt(c, start, days, p, closing);
      const exact = sumR(a.breakdown.filter((l) => l.kind !== 'ROUNDING').map((l) => {
        const [n, d] = l.unroundedPaise.split('/');
        return rat(BigInt(n!), BigInt(d ?? '1'));
      }));
      expect(ratToString(exact)).toBe(a.unroundedPaise);
      if (c.roundingApplies === 'PER_STATEMENT' && a.breakdown.length > 0) {
        expect(a.totalPaise - a.principalPaise).toBe(roundR(exact, c.roundingMode, c.roundingTieBreak));
      } else {
        expect(a.roundingAdjustmentPaise).toBe(0n);
      }
      if (c.roundingApplies === 'PER_BREAKDOWN_LINE') {
        for (const l of a.breakdown.filter((x) => x.kind === 'INTEREST' || x.kind === 'PENAL')) {
          const [n, d] = l.unroundedPaise.split('/');
          expect(l.amountPaise).toBe(roundR(rat(BigInt(n!), BigInt(d ?? '1')), c.roundingMode, c.roundingTieBreak));
        }
      }
    }));
  });

  it('zero days → zero, unless a closure with minimum days', () => {
    fc.assert(fc.property(arbConfig, arbStart, arbPrincipal, (c, start, p) => {
      const a = accrueAt(c, start, 0, p);
      expect(a.interestPaise + a.penalPaise + a.roundingAdjustmentPaise).toBe(0n);
      expect(a.unroundedPaise).toBe('0');
      const closed = accrueAt(c, start, 0, p, true);
      if (c.minimumDays > 0) expect(closed.unroundedPaise).not.toBe('0');
      else expect(closed.unroundedPaise).toBe('0');
    }));
  });

  it('no penal within the grace days of the first due date; penal from the day after, when something is overdue', () => {
    const days30 = arbConfig.filter((c) => c.penalRateBps > 0 && c.penalStart === 'AFTER_INTEREST_DUE').map((c) => ({ ...c, interestDueCycle: { kind: 'DAYS' as const, days: 30 } }));
    fc.assert(fc.property(days30, arbStart, arbPrincipal, (c, start, p) => {
      expect(accrueAt(c, start, 30 + c.graceDays, p).penalPaise).toBe(0n);
      const after = accrueAt(c, start, 31 + c.graceDays, p);
      const firstDue = after.breakdown.filter((l) => l.kind === 'INTEREST' && dayNo(l.to) <= dayNo(start) + 30);
      const owed = c.roundingApplies === 'PER_STATEMENT' ? firstDue.some((l) => l.unroundedPaise !== '0') : firstDue.some((l) => l.amountPaise > 0n);
      const penal = after.breakdown.filter((l) => l.kind === 'PENAL');
      expect(penal.length > 0).toBe(c.penalBasis === 'PRINCIPAL' || owed);
      for (const l of penal) expect(l.unroundedPaise).not.toBe('0');
    }));
  });

  it('allocatePayment: the parts add up to the payment and none exceeds its due', () => {
    const due = fc.bigInt({ min: 0n, max: 10_000_000_000n });
    fc.assert(fc.property(fc.bigInt({ min: 0n, max: 30_000_000_000n }), due, due, due, fc.shuffledSubarray([...ALLOCATION_BUCKETS], { minLength: 3, maxLength: 3 }),
      (amount, i, pe, pr, order) => {
        const dues = { INTEREST: i, PENAL: pe, PRINCIPAL: pr };
        const a = allocatePayment(amount, dues, order);
        expect(a.INTEREST + a.PENAL + a.PRINCIPAL + a.excessPaise).toBe(amount);
        for (const b of ALLOCATION_BUCKETS) expect(a[b] <= dues[b]).toBe(true);
      }));
  });
});
