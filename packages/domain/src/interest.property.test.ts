/** Property tests for the interest engine (fast-check). Worked examples with the arithmetic are in interest.examples.test.ts. */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { accrue, allocatePayment, type Accrual } from './interest';
import { addMonthsClamped, addR, dayNo, daysInYear, firstOfNextMonth, isoOf, mulR, rat, ratToString, roundR, sumR, yearOf, type Rational } from './interest-math';
import { cfg, checkInvariants, disbursal, stored } from '../test/interest-helpers';
import {
  ALLOCATION_BUCKETS, ANNUAL_TO_DAILY, DAY_COUNT_RULES, FIRST_STUB_CYCLES, MONTHLY_TO_DAILY, MONTH_COUNTING_RULES, PART_MONTH_APPLIES_ON,
  PART_MONTH_CHARGES, PENAL_BASES, PENAL_FROM, PENAL_START_RULES, ROUNDING_SCOPES, ROUNDING_TIE_BREAKS, monthCountingApplies, schemeConfigV2Schema,
  type SchemeConfigV2,
} from './scheme-v2';
import { ROUNDING_MODES } from './money';

fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS ?? 100) });

const START_MIN = dayNo('2024-01-01');
const START_MAX = dayNo('2030-12-31');
const arbStart = fc.integer({ min: START_MIN, max: START_MAX }).map(isoOf);
const arbPrincipal = fc.bigInt({ min: 1n, max: 10_000_000_000n }); // up to ₹10 crore
const arbDays = fc.integer({ min: 0, max: 800 });

/** Any valid scheme v2 money configuration (conditional fields filled exactly where the schema requires them). */
const arbConfig: fc.Arbitrary<SchemeConfigV2> = fc
  .record({
    monthly: fc.boolean(),
    dayCount: fc.constantFrom(...DAY_COUNT_RULES),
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
    partMonthCharge: fc.constantFrom(...PART_MONTH_CHARGES),
    partMonthAppliesOn: fc.constantFrom(...PART_MONTH_APPLIES_ON),
    monthCounting: fc.constantFrom(...MONTH_COUNTING_RULES),
    due: fc.oneof(
      fc.integer({ min: 1, max: 120 }).map((days) => ({ kind: 'DAYS' as const, days })),
      fc.constant({ kind: 'MONTHLY_ON_LOAN_DAY' as const }),
      fc.constant({ kind: 'CALENDAR_MONTH_END' as const }),
    ),
    firstStubCycle: fc.constantFrom(...FIRST_STUB_CYCLES),
    roundingMode: fc.constantFrom(...ROUNDING_MODES),
    tie: fc.constantFrom(...ROUNDING_TIE_BREAKS),
    applies: fc.constantFrom(...ROUNDING_SCOPES),
    tenureMonths: fc.boolean(),
    tenureCount: fc.integer({ min: 1, max: 24 }),
  })
  .map((r) => {
    const penal = r.penalRateBps > 0;
    const partMonth = r.monthly && r.partMonth !== null;
    const conv = r.monthly ? r.monthlyToDaily : null;
    const base = {
      schemaVersion: 2 as const, interestBasis: r.monthly ? 'MONTHLY_RATE' as const : 'ANNUAL_RATE' as const, rateBps: r.rateBps, dayCount: r.dayCount,
      monthlyToDaily: conv, annualToDaily: r.monthly ? null : r.annualToDaily, minimumDays: r.minimumDays,
      graceDays: r.graceDays, penalRateBps: r.penalRateBps, penalBasis: penal ? r.penalBasis : null, penalStart: penal ? r.penalStart : null,
      penalFrom: penal ? r.penalFrom : null, partMonthAsFull: partMonth ? { thresholdDays: r.partMonth! } : null,
      partMonthCharge: partMonth && conv !== 'CALENDAR_MONTH_THEN_DAILY' ? r.partMonthCharge : null,
      partMonthAppliesOn: partMonth ? r.partMonthAppliesOn : null,
      monthCounting: null as SchemeConfigV2['monthCounting'], interestDueCycle: r.due,
      firstStubCycle: r.due.kind === 'CALENDAR_MONTH_END' ? r.firstStubCycle : null, roundingMode: r.roundingMode,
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
  const out = {
    ...c, penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null, partMonthAsFull: null, partMonthCharge: null,
    partMonthAppliesOn: null, minimumDays: 0,
  };
  return schemeConfigV2Schema.parse({ ...out, monthCounting: monthCountingApplies(out) ? (c.monthCounting ?? 'CALENDAR_FROM_LOAN_DATE') : null });
};

const accrueAt = (c: SchemeConfigV2, start: string, days: number, p: bigint, closing = false): Accrual =>
  accrue([disbursal(start, p)], stored(c), isoOf(dayNo(start) + days), { closing });

/** Days charged as of `days` after the start, per the scheme's dayCount. */
const chargedDays = (c: SchemeConfigV2, days: number) => days + (c.dayCount === 'BOTH_DAYS_CHARGED' ? 1 : 0);

/** One day's share of the rate (× rate ÷ 10,000 to be applied), worked out from the calendar without the engine. */
function dayWeight(c: SchemeConfigV2, start: string, x: number, bounds: number[]): Rational {
  const conv = c.monthlyToDaily ?? c.annualToDaily!;
  if (conv === 'DIV_30') return rat(1n, 30n);
  if (conv === 'ANNUAL_365') return rat(12n, 365n);
  if (conv === 'DIV_365') return rat(1n, 365n);
  if (conv === 'DIV_DAYS_IN_YEAR') return rat(1n, BigInt(daysInYear(yearOf(x))));
  const i = bounds.findIndex((b, j) => b <= x && bounds[j + 1]! > x);
  void start;
  return rat(1n, BigInt(bounds[i + 1]! - bounds[i]!));
}

function monthBounds(c: SchemeConfigV2, start: string, upTo: number): number[] {
  const s = dayNo(start);
  const bounds: number[] = [];
  for (let k = 0; bounds.length === 0 || bounds.at(-1)! <= upTo; k++) {
    bounds.push(c.monthCounting === 'BLOCKS_OF_30_DAYS' ? s + 30 * k : dayNo(addMonthsClamped(start, k)));
  }
  return bounds;
}

/**
 * Brute force: one day at a time, each day's share of the rate found independently of the engine's line splitting.
 * Returns the exact total and the PER_DAY-rounded total.
 */
function oracle(c: SchemeConfigV2, start: string, days: number, p: bigint): { exact: Rational; perDay: bigint } {
  const s = dayNo(start);
  const n = chargedDays(c, days);
  const bounds = monthBounds(c, start, s + n);
  let exact: Rational = rat(0n);
  let perDay = 0n;
  for (let x = s; x < s + n; x++) {
    const daily = mulR(rat(p * BigInt(c.rateBps), 10_000n), dayWeight(c, start, x, bounds));
    exact = addR(exact, daily);
    perDay += roundR(daily, c.roundingMode, c.roundingTieBreak);
  }
  return { exact, perDay };
}

/**
 * Independent penal oracle (day by day), for day-based conversions, dues every N days or at month ends (either first
 * part month rule), a tenure in days, no part month, no minimum days, PER_STATEMENT (so due amounts are exact).
 * Returns the exact interest + penal.
 */
function penalOracle(c: SchemeConfigV2, start: string, days: number, p: bigint): Rational {
  const s = dayNo(start);
  const A = s + days;
  const E = s + chargedDays(c, days);
  const w = (x: number) => dayWeight(c, start, x, []);
  const interestDay = (x: number) => mulR(rat(p * BigInt(c.rateBps), 10_000n), w(x));
  let total: Rational = rat(0n);
  for (let x = s; x < E; x++) total = addR(total, interestDay(x));
  // Due items: [cycle start, boundary) and its due date.
  const items: { D: number; due: Rational }[] = [];
  const sumInterest = (a: number, b: number) => { let t = rat(0n); for (let x = a; x < b; x++) t = addR(t, interestDay(x)); return t; };
  if (c.penalStart === 'AFTER_TENURE_END') {
    const D = s + c.tenure.count;
    items.push({ D, due: sumInterest(s, D) });
  } else {
    const bs: number[] = [];
    if (c.interestDueCycle.kind === 'DAYS') {
      for (let b = s + c.interestDueCycle.days; b <= A; b += c.interestDueCycle.days) bs.push(b);
    } else {
      let b = firstOfNextMonth(s);
      if (c.firstStubCycle === 'FOLD_INTO_NEXT' && !start.endsWith('-01')) b = firstOfNextMonth(b);
      for (; b <= A; b = firstOfNextMonth(b)) bs.push(b);
    }
    let prev = s;
    for (const b of bs) {
      items.push({ D: c.interestDueCycle.kind === 'DAYS' ? b : b - 1, due: sumInterest(prev, b) });
      prev = b;
    }
  }
  const overdue = items.filter((i) => A - i.D > c.graceDays);
  const from = (D: number) => (c.penalFrom === 'DUE_DATE' ? D : D + c.graceDays);
  const penalRate = (base: Rational, x: number) => mulR(mulR(base, rat(BigInt(c.penalRateBps), 10_000n)), w(x));
  if (c.penalBasis === 'PRINCIPAL') {
    if (overdue[0]) for (let x = Math.max(from(overdue[0].D), s); x < E; x++) total = addR(total, penalRate(rat(p), x));
  } else {
    for (const o of overdue) for (let x = Math.max(from(o.D), s); x < E; x++) total = addR(total, penalRate(o.due, x));
  }
  return total;
}

describe('interest engine properties', () => {
  it('every accrual keeps the invariant: Σ lines = interest + penal = total − principal, nothing negative but the rounding line', () => {
    fc.assert(fc.property(arbConfig, arbStart, arbDays, arbPrincipal, fc.boolean(), (c, start, days, p, closing) => {
      checkInvariants(accrueAt(c, start, days, p, closing));
    }));
  });

  it('the exact amount equals a day-by-day brute force for every conversion and day count; PER_DAY equals the sum of rounded days', () => {
    fc.assert(fc.property(arbConfig.map(plain), arbStart, fc.integer({ min: 0, max: 400 }), arbPrincipal, (c, start, days, p) => {
      const o = oracle(c, start, days, p);
      const a = accrueAt(c, start, days, p);
      expect(a.unroundedPaise).toBe(ratToString(o.exact));
      if (c.roundingApplies === 'PER_DAY') expect(a.interestPaise).toBe(o.perDay);
    }));
  });

  it('penal equals an independent day-by-day oracle (dues every N days or at month ends, after the tenure, both bases, both from-dates)', () => {
    const penalCfg = arbConfig
      .filter((c) => c.penalRateBps > 0 && c.monthlyToDaily !== 'CALENDAR_MONTH_THEN_DAILY' && c.interestDueCycle.kind !== 'MONTHLY_ON_LOAN_DAY')
      .map((c) => {
        const out = { ...c, partMonthAsFull: null, partMonthCharge: null, partMonthAppliesOn: null, minimumDays: 0, roundingApplies: 'PER_STATEMENT' as const,
          tenure: { unit: 'DAYS' as const, count: c.tenure.unit === 'DAYS' ? c.tenure.count : 90 } };
        return schemeConfigV2Schema.parse({ ...out, monthCounting: monthCountingApplies(out) ? c.monthCounting ?? 'CALENDAR_FROM_LOAN_DATE' : null });
      });
    fc.assert(fc.property(penalCfg, arbStart, fc.integer({ min: 0, max: 300 }), fc.bigInt({ min: 1n, max: 1_000_000_000n }), (c, start, days, p) => {
      expect(accrueAt(c, start, days, p).unroundedPaise).toBe(ratToString(penalOracle(c, start, days, p)));
    }), { numRuns: Math.max(50, Math.floor(Number(process.env.FC_RUNS ?? 100) / 2)) });
  });

  it('is monotonic in days: the total never falls as the date moves on (every option, closing or not)', () => {
    // Except partMonthCharge ONE_MONTH_AT_MONTHLY_RATE, whose own rule can lower the charge when a short month finishes
    // (a part month = one month; the finished 28-day month = 28/30 under ÷ 30) — shown in the worked examples.
    const cfgs = arbConfig.filter((c) => c.partMonthCharge !== 'ONE_MONTH_AT_MONTHLY_RATE');
    fc.assert(fc.property(cfgs, arbStart, arbDays, fc.integer({ min: 1, max: 60 }), arbPrincipal, fc.boolean(), (c, start, days, more, p, closing) => {
      const a = accrueAt(c, start, days, p, closing);
      const b = accrueAt(c, start, days + more, p, closing);
      expect(b.totalPaise >= a.totalPaise).toBe(true);
    }));
  });

  it('is monotonic day by day across month ends under per-line rounding (whole months are rounded one by one)', () => {
    const cal = arbConfig.map(plain).filter((c) => c.monthlyToDaily === 'CALENDAR_MONTH_THEN_DAILY')
      .map((c) => ({ ...c, roundingApplies: 'PER_BREAKDOWN_LINE' as const }));
    fc.assert(fc.property(cal, arbStart, fc.bigInt({ min: 1n, max: 200_000n }), (c, start, p) => {
      let prev = -1n;
      for (let d = 0; d <= 70; d++) {
        const t = accrueAt(c, start, d, p).totalPaise;
        expect(t >= prev).toBe(true);
        prev = t;
      }
    }), { numRuns: 40 });
  });

  it('is additive over splits where the rule is: days [s, s+a) + [s+a, s+a+b) = [s, s+a+b) (per-day conversions, PER_DAY rounding)', () => {
    const perDay = arbConfig.map(plain)
      .filter((c) => c.monthlyToDaily !== 'CALENDAR_MONTH_THEN_DAILY' && c.dayCount === 'LOAN_DAY_CHARGED_ASOF_NOT')
      .map((c) => ({ ...c, roundingApplies: 'PER_DAY' as const }));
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
        schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30', annualToDaily: null,
        minimumDays: 0, graceDays: 0, penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null, partMonthAsFull: null, monthCounting: null,
        interestDueCycle: { kind: 'DAYS', days: 7 }, roundingMode: 'PAISA', roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_STATEMENT',
        allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'], loanPerGramPaise: {}, maxLtvBps: null, tenure: { unit: 'DAYS', count: 30 },
        minAmountPaise: null, maxAmountPaise: null, emiMethod: null, ...over,
      }));
      expect(accrueAt(base({}), start, 30, p).unroundedPaise).toBe(ratToString(monthly));
      // Both days charged: 29 days after the start is 30 charged days.
      expect(accrueAt(base({ dayCount: 'BOTH_DAYS_CHARGED' }), start, 29, p).unroundedPaise).toBe(ratToString(monthly));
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
    const parse = (u: string) => { const [n, d] = u.split('/'); return rat(BigInt(n!), BigInt(d ?? '1')); };
    fc.assert(fc.property(arbConfig, arbStart, arbDays, arbPrincipal, fc.boolean(), (c, start, days, p, closing) => {
      const a = accrueAt(c, start, days, p, closing);
      const exact = sumR(a.breakdown.filter((l) => l.kind !== 'ROUNDING').map((l) => parse(l.unroundedPaise)));
      expect(ratToString(exact)).toBe(a.unroundedPaise);
      if (c.roundingApplies === 'PER_STATEMENT' && a.breakdown.length > 0) {
        expect(a.totalPaise - a.principalPaise).toBe(roundR(exact, c.roundingMode, c.roundingTieBreak));
      } else {
        expect(a.roundingAdjustmentPaise).toBe(0n);
      }
      if (c.roundingApplies === 'PER_BREAKDOWN_LINE') {
        const unit = c.roundingMode === 'PAISA' ? 1n : 100n;
        for (const l of a.breakdown.filter((x) => x.kind === 'INTEREST' || x.kind === 'PENAL')) {
          if (l.months <= 1) expect(l.amountPaise).toBe(roundR(parse(l.unroundedPaise), c.roundingMode, c.roundingTieBreak));
          else {
            // A run of whole months is rounded month by month: within one unit per month of the exact amount.
            const diff = l.amountPaise * parse(l.unroundedPaise).d - parse(l.unroundedPaise).n;
            expect((diff < 0n ? -diff : diff) <= BigInt(l.months) * unit * parse(l.unroundedPaise).d).toBe(true);
          }
        }
      }
    }));
  });

  it('zero days → zero, unless a closure with minimum days, or both days are charged', () => {
    fc.assert(fc.property(arbConfig, arbStart, arbPrincipal, (c, start, p) => {
      const a = accrueAt(c, start, 0, p);
      if (c.dayCount === 'BOTH_DAYS_CHARGED') {
        expect(a.unroundedPaise).not.toBe('0');
      } else {
        expect(a.interestPaise + a.penalPaise).toBe(0n);
        expect(a.unroundedPaise).toBe('0');
        const closed = accrueAt(c, start, 0, p, true);
        if (c.minimumDays > 0) expect(closed.unroundedPaise).not.toBe('0');
        else expect(closed.unroundedPaise).toBe('0');
      }
    }));
  });

  it('no penal within the grace days of the first due date; penal from the day after, when something is overdue', () => {
    const days30 = arbConfig.filter((c) => c.penalRateBps > 0 && c.penalStart === 'AFTER_INTEREST_DUE')
      .map((c) => ({ ...c, interestDueCycle: { kind: 'DAYS' as const, days: 30 }, firstStubCycle: null }));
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

  it('an imported loan counted from its original loan date: the unfinished month that straddles the import counts as one month, so its days after the import cost (month end − import) ÷ the month’s days of it (I-4)', () => {
    // Both ways of charging a part month counted as full at the monthly rate agree: ONE_MONTH_AT_MONTHLY_RATE (÷ 30 days
    // otherwise) and CALENDAR_MONTH_THEN_DAILY. The days before the import are in the sheet's pending interest.
    const arb = fc.record({
      anchor: arbStart, after: fc.integer({ min: 0, max: 150 }), more: fc.integer({ min: 0, max: 40 }), threshold: fc.integer({ min: 1, max: 31 }),
      counting: fc.constantFrom(...MONTH_COUNTING_RULES), dayCount: fc.constantFrom(...DAY_COUNT_RULES), p: arbPrincipal,
      rateBps: fc.integer({ min: 1, max: 5_000 }), closing: fc.boolean(),
      due: fc.constantFrom({ kind: 'DAYS' as const, days: 365 }, { kind: 'MONTHLY_ON_LOAN_DAY' as const }),
    });
    fc.assert(fc.property(arb, (r) => {
      const s = dayNo(r.anchor) + r.after;
      const A = s + r.more;
      const E = A + (r.dayCount === 'BOTH_DAYS_CHARGED' ? 1 : 0);
      const counting = r.due.kind === 'MONTHLY_ON_LOAN_DAY' ? 'CALENDAR_FROM_LOAN_DATE' : r.counting;
      const bounds = monthBounds({ monthCounting: counting } as SchemeConfigV2, r.anchor, E);
      const i = bounds.findIndex((b, j) => b <= E && bounds[j + 1]! > E);
      const mb = bounds[i]!;
      const me = bounds[i + 1]!;
      // (Both days charged with the as-of day on a later monthly date: that day ends the month before it — Q3, below.)
      fc.pre(mb <= s && E - mb >= r.threshold && !(r.dayCount === 'BOTH_DAYS_CHARGED' && r.threshold === 1 && E - mb === 1 && mb > dayNo(r.anchor)));
      const base = {
        rateBps: r.rateBps, dayCount: r.dayCount, interestDueCycle: r.due, monthCounting: counting,
        partMonthAsFull: { thresholdDays: r.threshold }, partMonthAppliesOn: 'ANY_SETTLEMENT' as const,
      };
      const configs = [
        cfg({ ...base, monthlyToDaily: 'DIV_30', partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE' }),
        cfg({ ...base, monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY', partMonthCharge: null }),
      ];
      const opening = { seq: 1, kind: 'OPENING_BALANCE' as const, eventDate: isoOf(s), principalPaise: r.p, interestPaise: 0n,
        payload: { monthsDue: null, lastPaidDate: null, lastPaidPaise: null } };
      const expected = ratToString(rat(r.p * BigInt(r.rateBps) * BigInt(me - s), 10_000n * BigInt(me - mb)));
      for (const c of configs) {
        const a = accrue([opening], stored(c), isoOf(A), { closing: r.closing, openingAnchor: { kind: 'ORIGINAL_LOAN_DATE', loanDate: r.anchor } });
        checkInvariants(a);
        expect(a.unroundedPaise).toBe(expected);
      }
    }));
  });

  it('Q3: with both days charged and a 1-day part-month rule, an as-of date on monthly date n is exactly n months, no part month (every part-month option)', () => {
    // Charged exactly as LOAN_DAY_CHARGED_ASOF_NOT charges that date (which has no part month); whole calendar months
    // (CALENDAR_MONTH_THEN_DAILY) cost exactly n × the monthly interest.
    const arb = fc.record({
      start: arbStart, n: fc.integer({ min: 1, max: 24 }), threshold: fc.constant(1), p: arbPrincipal, rateBps: fc.integer({ min: 1, max: 5_000 }),
      counting: fc.constantFrom(...MONTH_COUNTING_RULES), conv: fc.constantFrom(...MONTHLY_TO_DAILY), charge: fc.constantFrom(...PART_MONTH_CHARGES),
      appliesOn: fc.constantFrom(...PART_MONTH_APPLIES_ON), closing: fc.boolean(), applies: fc.constantFrom(...ROUNDING_SCOPES),
    });
    fc.assert(fc.property(arb, (r) => {
      const asOf = r.counting === 'BLOCKS_OF_30_DAYS' ? isoOf(dayNo(r.start) + 30 * r.n) : addMonthsClamped(r.start, r.n);
      const closing = r.closing || r.appliesOn === 'CLOSING_ONLY';
      const of = (dayCount: SchemeConfigV2['dayCount']) => cfg({
        dayCount, rateBps: r.rateBps, monthlyToDaily: r.conv, monthCounting: r.counting, partMonthAsFull: { thresholdDays: r.threshold },
        partMonthAppliesOn: r.appliesOn, partMonthCharge: r.conv === 'CALENDAR_MONTH_THEN_DAILY' ? null : r.charge, roundingApplies: r.applies,
      });
      const both = accrue([disbursal(r.start, r.p)], stored(of('BOTH_DAYS_CHARGED')), asOf, { closing });
      const asOfNot = accrue([disbursal(r.start, r.p)], stored(of('LOAN_DAY_CHARGED_ASOF_NOT')), asOf, { closing });
      checkInvariants(both);
      expect(both.unroundedPaise).toBe(asOfNot.unroundedPaise);
      expect(both.interestPaise).toBe(asOfNot.interestPaise);
      expect(both.breakdown.filter((l) => l.kind === 'INTEREST').at(-1)!.to).toBe(asOf);
      if (r.conv === 'CALENDAR_MONTH_THEN_DAILY') expect(both.unroundedPaise).toBe(ratToString(rat(r.p * BigInt(r.rateBps) * BigInt(r.n), 10_000n)));
    }));
  });

  it('N-1: with a part-month threshold above 1 day, Q3 does not apply — the as-of day on monthly date n is charged as the scheme says (as LOAN_DAY_CHARGED_ASOF_NOT one day later)', () => {
    const arb = fc.record({
      start: arbStart, n: fc.integer({ min: 1, max: 24 }), threshold: fc.integer({ min: 2, max: 31 }), p: arbPrincipal, rateBps: fc.integer({ min: 1, max: 5_000 }),
      counting: fc.constantFrom(...MONTH_COUNTING_RULES), conv: fc.constantFrom(...MONTHLY_TO_DAILY), charge: fc.constantFrom(...PART_MONTH_CHARGES),
      appliesOn: fc.constantFrom(...PART_MONTH_APPLIES_ON), closing: fc.boolean(), applies: fc.constantFrom(...ROUNDING_SCOPES),
    });
    fc.assert(fc.property(arb, (r) => {
      const asOf = r.counting === 'BLOCKS_OF_30_DAYS' ? isoOf(dayNo(r.start) + 30 * r.n) : addMonthsClamped(r.start, r.n);
      const closing = r.closing || r.appliesOn === 'CLOSING_ONLY';
      const of = (dayCount: SchemeConfigV2['dayCount']) => cfg({
        dayCount, rateBps: r.rateBps, monthlyToDaily: r.conv, monthCounting: r.counting, partMonthAsFull: { thresholdDays: r.threshold },
        partMonthAppliesOn: r.appliesOn, partMonthCharge: r.conv === 'CALENDAR_MONTH_THEN_DAILY' ? null : r.charge, roundingApplies: r.applies,
      });
      const both = accrue([disbursal(r.start, r.p)], stored(of('BOTH_DAYS_CHARGED')), asOf, { closing });
      const dayLater = accrue([disbursal(r.start, r.p)], stored(of('LOAN_DAY_CHARGED_ASOF_NOT')), isoOf(dayNo(asOf) + 1), { closing });
      checkInvariants(both);
      expect(both.unroundedPaise).toBe(dayLater.unroundedPaise);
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
