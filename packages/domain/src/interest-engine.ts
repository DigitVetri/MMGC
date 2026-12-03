// Owner: 3a track A (Interest engine). Pure and deterministic; bigint paise only. `accrue` (interest.ts) maps loan events
// to an AccrualTimeline and calls computeAccrual. Not exported from the package index — everything that charges money
// goes through accrue(), which refuses non-bookable scheme versions first.
//
// Every money rule comes from the scheme (config v2) or the caller; nothing is built in. Days are counted half-open
// internally: a line [from, to) charges the days from `from` up to the day before `to`. The scheme's dayCount decides
// where charging ends: LOAN_DAY_CHARGED_ASOF_NOT ends before the as-of day, BOTH_DAYS_CHARGED includes it.
import { EngineRuleRequiredError, LoanEventError } from './loan-balance';
import { formatBps } from './percent';
import type { MonthCountingRule, SchemeConfigV2 } from './scheme-v2';
import type { PartMonthAfterByDaysRule } from './servicing-events';
import type { Accrual, AccrualLine, AccrualLineKind, DueItem, DueItemKind, DueItemStatus, OverdueEpisode, ServicingComputation, ServicingDetail } from './interest';
import {
  ZERO, addMonthsClamped, addR, dayNo, daysInYear, firstOfNextMonth, floorR, formatDay, formatExact, formatSigned, isZeroR,
  isoOf, jan1, mulR, rat, ratToString, roundR, subR, sumR, tenureEndDate, yearOf, type Rational,
} from './interest-math';
import { formatINR } from './money';

/**
 * A change of outstanding principal (DISBURSAL / OPENING_BALANCE / TOP_UP / ADJUSTMENT_OUT +; repayments −). A servicing
 * event never changes what was already charged on its date (see `kind`), so the ledger's recognised interest stays the
 * engine's interest after every event.
 */
export interface PrincipalChange {
  date: string;
  deltaPaise: bigint;
  /**
   * START (or absent): from its date (a disbursal, an opening balance, a renewed loan's start). INCREASE (a top-up, a
   * correction): from the first day not yet charged on its date (the next day when both days are charged — that day was
   * charged on the old principal). REPAY: from the first day not yet charged, or the end of a part month that counted as
   * full on that settlement.
   */
  kind?: 'START' | 'INCREASE' | 'REPAY';
  /**
   * The change is known only from this date (an opening-balance correction re-derived from the import, I-3): computing
   * as of an earlier date leaves it out. Absent: known from `date`.
   */
  recordedOn?: string;
}

/**
 * I-3 (CATCH_UP_DUE_ON_CORRECTION_DATE): an opening principal corrected by `deltaPaise` on `date`. The change itself is in
 * `changes` (from the correction, like a top-up / repayment); the engine charges (delta > 0) or credits (delta < 0) the
 * interest on it from the day interest started to the day the change counts, as a catch-up on `date`.
 */
export interface CatchUp {
  date: string;
  seq: number;
  deltaPaise: bigint;
}

/**
 * Money rules the scheme does not hold yet (money review, 2 Dec — TBC with MMGC, scheme fields to add in the contracts
 * branch). No defaults: a loan that needs a missing one is refused (EngineRuleRequiredError).
 */
export interface EngineRules {
  /** I-2: see PART_MONTH_AFTER_BY_DAYS_RULES. Needed only when a month counted as one month had days charged by days. */
  partMonthAfterByDays?: PartMonthAfterByDaysRule | undefined;
}

/** Interest and penal settled on a date (3b): a counter payment, a credit adjustment, or interest taken from a top-up. */
export interface Settlement {
  date: string;
  /** The event's seq (orders settlements of one day). */
  seq: number;
  kind: 'PAYMENT' | 'ADJUSTMENT' | 'TOP_UP_DEDUCTION';
  interestPaise: bigint;
  penalPaise: bigint;
  /** The principal part (its change is in `changes`); shown on the explain line. */
  principalPaise: bigint;
  /** "Payment (UPI)", "Customer credit applied", … */
  label: string;
}

/** Interest added on a date (ADJUSTMENT_OUT of an imported opening balance that was too low): due at once, no penal. */
export interface ExtraCharge {
  date: string;
  seq: number;
  interestPaise: bigint;
  label: string;
}

/** A top-up (3b) and the choices stored with it (setting servicing.topUp at the time). */
export interface TopUpTranche {
  date: string;
  amountPaise: bigint;
  /** RESTART_FROM_TOPUP: the tenure (penal AFTER_TENURE_END, maturity) counts again from the top-up date. */
  restartTenure: boolean;
  /** APPLY: on closing, the top-up amount is charged at least the scheme's minimum days from its own date. */
  minimumDays: boolean;
}

/** The loan closed (CLOSURE): accrual ends on `date`; `closing` = whether the closing rules apply. */
export interface ClosureMark {
  date: string;
  closing: boolean;
}

/** What the engine needs from a loan's events. */
export interface AccrualTimeline {
  /** Day interest starts: the disbursal date, or the day after an imported loan's opening balance (MMGC 5.1). */
  start: string;
  /**
   * The first day the loan exists (dates asked for before it are refused): the disbursal date, or the import (as-of)
   * date of an imported loan, whose pending interest already includes that day (MMGC 5.1). Defaults to `start`.
   */
  openedOn?: string;
  /**
   * Where loan months, due dates and the tenure are counted from: the start, or (imported loan, anchor
   * ORIGINAL_LOAN_DATE) the original loan date, which may be before `start`.
   */
  anchor: string;
  /** Interest already pending when the loan opened (an imported loan's opening interest). */
  openingInterestPaise: bigint;
  /** The minimum-days floor counts from this date; null = not applied (an imported loan anchored at its as-of date). */
  minimumDaysFrom: string | null;
  /** The first is on `openedOn`. Outstanding principal never goes below zero. */
  changes: readonly PrincipalChange[];
  /** 3b: interest / penal settled (payments, credit adjustments, top-up deductions). */
  settlements?: readonly Settlement[];
  /** 3b: interest added by a correction. */
  extraCharges?: readonly ExtraCharge[];
  /** 3b: top-ups and their rules. */
  topUps?: readonly TopUpTranche[];
  /** 3b: the closure, if any. */
  closure?: ClosureMark | null;
  /** I-3: opening-principal corrections whose interest since the import is a catch-up on the correction date. */
  catchUps?: readonly CatchUp[];
}

// ---------- the loan-month grid (monthCounting) ----------

interface MonthGrid {
  /** Day number where loan month k starts (k = 0 is the anchor date). */
  boundary(k: number): number;
  /** The loan month containing day x (boundary(k) ≤ x < boundary(k + 1)). */
  indexOf(x: number): number;
}

function makeGrid(anchorIso: string, rule: MonthCountingRule): MonthGrid {
  const a = dayNo(anchorIso);
  if (rule === 'BLOCKS_OF_30_DAYS') {
    return { boundary: (k) => a + 30 * k, indexOf: (x) => Math.floor((x - a) / 30) };
  }
  const cache = new Map<number, number>();
  const boundary = (k: number) => {
    let v = cache.get(k);
    if (v === undefined) {
      v = dayNo(addMonthsClamped(anchorIso, k));
      cache.set(k, v);
    }
    return v;
  };
  return {
    boundary,
    indexOf(x) {
      let k = Math.floor((x - a) / 30.437);
      while (boundary(k) > x) k--;
      while (boundary(k + 1) <= x) k++;
      return k;
    },
  };
}

// ---------- lines before rounding ----------

/** `count` consecutive days, each charged base × rate × mult ÷ (10000 × den). `month`: den is a loan month's length. */
interface Piece {
  count: number;
  den: number;
  mult: bigint;
  month: boolean;
}

interface RawLine {
  kind: 'INTEREST' | 'PENAL' | 'MINIMUM_DAYS';
  from: number;
  to: number;
  base: Rational;
  rateBps: number;
  /** Whole loan months in the line (charged at the monthly rate: calendar months, or a part month counted as one month). */
  months: number;
  pieces: Piece[];
  /** Part of a loan month charged at monthly ÷ its days: the loan month's first day and length. */
  partOf?: { monthStart: number; len: number };
  /**
   * I-2 MONTH_COSTS_ONE_MONTH: the rest of a month counted as one month, after `byDays` of its days were charged by days:
   * the `restDays` left share one month (or `monthDays`/len of one, for an imported loan's first part) less those days.
   */
  rest?: { monthStart: number; len: number; monthDays: number; byDays: number; restDays: number };
  /** Text before the arithmetic (penal / part-month notes). */
  prefix: string;
  suffix: string;
}

/**
 * A part month charged as exactly one month (partMonthCharge ONE_MONTH_AT_MONTHLY_RATE): the loan month [monthStart, to),
 * charged from `from`. `from` is after `monthStart` only for an imported loan counted from its original loan date whose
 * import falls inside that month: its days after the import then cost (to − from) ÷ len of the month, not a whole month.
 */
interface MonthAtRate {
  from: number;
  to: number;
  monthStart: number;
  /** The loan month's length in days (to − monthStart): each of its days costs monthly ÷ len. */
  len: number;
  /**
   * 3b: days before this were already charged by days at a settlement made before the month counted as full; they keep
   * that price (a settlement never re-prices what it charged). Absent / ≤ from: the whole month at the monthly rate.
   */
  byDaysUntil?: number;
  /** Final review: byDaysUntil is the last due boundary inside the month (closing-only month; days already due keep their price). */
  dueByDays?: boolean;
}

interface Ctx {
  c: SchemeConfigV2;
  /** Accrual start, anchor (day numbers). */
  s: number;
  a0: number;
  /** As-of date (or the closure date) and the end of charging (A, or A + 1 when both days are charged). */
  A: number;
  E: number;
  closing: boolean;
  conv: NonNullable<SchemeConfigV2['monthlyToDaily'] | SchemeConfigV2['annualToDaily']>;
  mult: bigint;
  grid: MonthGrid | null;
  /** Principal changes by the day they take effect (see PrincipalChange). */
  changes: { day: number; delta: bigint }[];
  /** The days the principal actually changes (changes of one day that cancel out do not split a line). */
  changeDays: number[];
  /**
   * Interest after the charge end (a part month counted as full, the minimum-days floor) is on the principal of the last
   * day charged: a repayment on the closing date (the closing payment) never lowers the closing charge, and an increase
   * on the computation date never raises what that date already charged. When no day is charged yet (an imported loan
   * on its import day: interest starts the next day, MMGC 5.1) it is the opening principal, without the changes of that
   * date.
   */
  frozenPrincipal: bigint;
  /** Every tenure end ever in effect (the anchor's, each restarting top-up's): lines split there for penal after it. */
  tenureCuts: number[];
  /**
   * Part months a servicing event settled as one month at the monthly rate (ONE_MONTH_AT_MONTHLY_RATE, ANY_SETTLEMENT):
   * they stay one month once finished, instead of being re-priced by days (3b — a settled month is never re-priced).
   */
  settledMonths: (MonthAtRate & { settledOn: number })[];
  /** Per loan month (its start day): days a settlement charged by days before the month counted as full (and when). */
  chargedByDays: Map<number, { until: number; on: number }>;
  /**
   * I-5: increases (top-up, correction) in effect that fell inside a part month a settlement had already charged to its
   * end on the old principal: that line keeps the old principal (it is never split and re-rounded); the increase is
   * charged on its own line from the day it counts (`from`) to that month end (`to`), then joins the principal.
   */
  splits: { from: number; to: number; delta: bigint; on: number }[];
  /** The days the interest base changes (changeDays, with each split increase moved to its `to`). */
  interestChangeDays: number[];
  rules: EngineRules;
}

function principalAt(ctx: Ctx, x: number): bigint {
  let p = 0n;
  for (const ch of ctx.changes) if (ch.day <= x) p += ch.delta;
  return p;
}

/**
 * Splits [a, b) at the hard cuts (and years for DIV_DAYS_IN_YEAR, loan months for CALENDAR_MONTH_THEN_DAILY) into lines.
 * `monthsAtRate` mark part months charged as exactly one month under a day-based conversion (the as-of part month, and
 * months a settlement charged that way, 3b).
 */
function buildLines(
  ctx: Ctx, kind: RawLine['kind'], a: number, b: number, baseAt: (x: number) => Rational, hardCuts: readonly number[], rateBps: number,
  monthsAtRate: readonly MonthAtRate[] = [],
): RawLine[] {
  if (b <= a) return [];
  const cuts = new Set<number>([a, b]);
  for (const x of hardCuts) if (x > a && x < b) cuts.add(x);
  // A month at the monthly rate splits lines where its monthly pricing starts and ends. Days a settlement charged by days
  // before (byDaysUntil) keep the line they were charged in — splitting it at the month start would re-round it
  // (per-line rounding) below what the ledger already recognised.
  for (const m of monthsAtRate) for (const x of [Math.max(m.from, m.byDaysUntil ?? m.from), m.to]) if (x > a && x < b) cuts.add(x);
  if (ctx.conv === 'DIV_DAYS_IN_YEAR') {
    for (let y = yearOf(a) + 1; jan1(y) < b; y++) cuts.add(jan1(y));
  }
  const points = [...cuts].sort((x, y) => x - y);
  const out: RawLine[] = [];
  const line = (from: number, to: number, base: Rational, months: number, pieces: Piece[], partOf?: RawLine['partOf']): RawLine => ({
    kind, from, to, base, rateBps, months, pieces, partOf, prefix: '', suffix: '',
  });
  for (let i = 0; i + 1 < points.length; i++) {
    const h0 = points[i]!;
    const h1 = points[i + 1]!;
    const base = baseAt(h0);
    if (isZeroR(base)) continue;
    if (ctx.conv === 'CALENDAR_MONTH_THEN_DAILY') {
      const grid = ctx.grid!;
      let k = grid.indexOf(h0);
      let x = h0;
      let run: { from: number; months: number; pieces: Piece[] } | null = null;
      const flush = (to: number) => {
        if (run) out.push(line(run.from, to, base, run.months, run.pieces));
        run = null;
      };
      while (x < h1) {
        const mb = grid.boundary(k);
        const me = grid.boundary(k + 1);
        const len = me - mb;
        const pe = Math.min(h1, me);
        if (x === mb && pe === me) {
          run ??= { from: x, months: 0, pieces: [] };
          run.months += 1;
          run.pieces.push({ count: len, den: len, mult: 1n, month: true });
        } else {
          flush(x);
          out.push(line(x, pe, base, 0, [{ count: pe - x, den: len, mult: 1n, month: true }], { monthStart: mb, len }));
        }
        x = pe;
        k += 1;
      }
      flush(h1);
    } else if (monthsAtRate.some((m) => h0 >= m.from && h0 < m.to && h0 >= (m.byDaysUntil ?? m.from))) {
      // A part month counted as one month at the monthly rate: each of its days costs monthly ÷ that month's days.
      const monthAtRate = monthsAtRate.find((m) => h0 >= m.from && h0 < m.to)!;
      const { monthStart, len } = monthAtRate;
      const byDaysUntil = monthAtRate.byDaysUntil ?? monthAtRate.from;
      if (byDaysUntil > monthAtRate.from && restOfMonthRule(ctx, monthAtRate) === 'MONTH_COSTS_ONE_MONTH') {
        out.push(restOfMonthLine(ctx, line(h0, h1, base, 0, []), monthAtRate, byDaysUntil));
        continue;
      }
      const whole = h0 === monthStart && h1 === monthAtRate.to;
      out.push(line(h0, h1, base, whole ? 1 : 0, [{ count: h1 - h0, den: len, mult: 1n, month: true }],
        whole ? undefined : { monthStart, len }));
    } else {
      const den = ctx.conv === 'DIV_30' ? 30 : ctx.conv === 'DIV_DAYS_IN_YEAR' ? daysInYear(yearOf(h0)) : 365;
      out.push(line(h0, h1, base, 0, [{ count: h1 - h0, den, mult: ctx.mult, month: false }]));
    }
  }
  return out;
}

/** I-2: the scheme's rule for the rest of a month counted as one month after days charged by days (no default). */
function restOfMonthRule(ctx: Ctx, m: MonthAtRate): PartMonthAfterByDaysRule {
  const rule = ctx.rules.partMonthAfterByDays;
  if (rule === undefined) {
    throw new EngineRuleRequiredError('partMonthAfterByDays',
      `The part month from ${formatDay(m.monthStart)} counts as one month at the monthly rate, and a settlement earlier in it already charged `
      + `some of its days by days. How the rest of that month is charged is a scheme rule still to be confirmed with MMGC (money review I-2); `
      + 'set it before this loan can be worked out.');
  }
  return rule;
}

/**
 * I-2 MONTH_COSTS_ONE_MONTH: the month costs exactly one month at the monthly rate (an imported loan's first part month:
 * its share of one). The k days already charged by days cost k × the by-days share of a month (÷ 30: 1/30 a day;
 * × 12 ÷ 365: 12/365 a day); the days left share the rest equally, never below zero. Each day of [line.from, line.to)
 * costs base × monthly rate × (share of the month − k × by-days share) ÷ days left.
 */
function restOfMonthLine(ctx: Ctx, l: RawLine, m: MonthAtRate, byDaysUntil: number): RawLine {
  const [fn, fd] = ctx.conv === 'DIV_30' ? [1n, 30n] : ctx.conv === 'ANNUAL_365' ? [12n, 365n] : [0n, 0n];
  if (fd === 0n) throw new RangeError(`A month at the monthly rate needs a day-based conversion, not ${ctx.conv}`);
  const monthDays = m.to - m.from;
  const byDays = byDaysUntil - m.from;
  const restDays = m.to - byDaysUntil;
  const num = BigInt(monthDays) * fd - BigInt(byDays) * fn * BigInt(m.len);
  l.pieces = [{ count: l.to - l.from, den: Number(fd) * m.len * restDays, mult: num > 0n ? num : 0n, month: true }];
  l.rest = { monthStart: m.monthStart, len: m.len, monthDays, byDays, restDays };
  return l;
}

const TEN_K = 10_000n;

function dailyExact(l: RawLine, p: Piece): Rational {
  return mulR(l.base, rat(BigInt(l.rateBps) * p.mult, TEN_K * BigInt(p.den)));
}

const pieceExact = (l: RawLine, p: Piece): Rational => mulR(dailyExact(l, p), rat(BigInt(p.count)));

function exactOf(l: RawLine): Rational {
  return sumR(l.pieces.map((p) => pieceExact(l, p)));
}

/**
 * The line's amount per roundingApplies: PER_DAY rounds each day; PER_BREAKDOWN_LINE rounds the line — a run of whole
 * months is rounded month by month, so a month's charge never changes when the next month completes; PER_STATEMENT
 * floors (display only; the total is rounded once).
 */
function amountOf(ctx: Ctx, l: RawLine): bigint {
  const { roundingMode: mode, roundingTieBreak: tie, roundingApplies } = ctx.c;
  if (roundingApplies === 'PER_DAY') {
    return l.pieces.reduce((t, p) => t + BigInt(p.count) * roundR(dailyExact(l, p), mode, tie), 0n);
  }
  if (roundingApplies === 'PER_BREAKDOWN_LINE') return l.pieces.reduce((t, p) => t + roundR(pieceExact(l, p), mode, tie), 0n);
  return floorR(exactOf(l));
}

// ---------- plain-English formulas ----------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function rateText(ctx: Ctx, bps: number): string {
  return `${formatBps(bps)} a ${ctx.c.interestBasis === 'MONTHLY_RATE' ? 'month' : 'year'}`;
}

function roundingText(ctx: Ctx): string {
  const { roundingMode: mode, roundingTieBreak: tie } = ctx.c;
  if (mode === 'RUPEE_UP') return 'rounded up to the next rupee';
  const unit = mode === 'PAISA' ? 'paisa' : 'rupee';
  return `rounded to the nearest ${unit}, an exact half ${tie === 'HALF_EVEN' ? `to the even ${unit}` : 'up'}`;
}

/** "÷ 30" etc. — how one day's share of the rate is taken for this piece. */
function perDayText(ctx: Ctx, p: Piece, from: number): string {
  if (p.month) return `÷ ${p.den} (days in that month)`;
  switch (ctx.conv) {
    case 'DIV_30':
      return '÷ 30';
    case 'ANNUAL_365':
      return '× 12 ÷ 365';
    case 'DIV_365':
      return '÷ 365';
    case 'DIV_DAYS_IN_YEAR':
      return `÷ ${p.den} (days in ${yearOf(from)})`;
    case 'CALENDAR_MONTH_THEN_DAILY':
      return `÷ ${p.den} (days in that month)`;
  }
}

function formulaOf(ctx: Ctx, l: RawLine, amount: bigint, exact: Rational): string {
  const B = formatExact(l.base);
  const R = rateText(ctx, l.rateBps);
  const days = l.to - l.from;
  let arithmetic: string;
  if (l.rest) {
    const { monthStart, len, monthDays, byDays, restDays } = l.rest;
    const share = monthDays === len ? '1 month' : `${monthDays}/${len} of a month`;
    const byDaysText = ctx.conv === 'DIV_30' ? '÷ 30' : '× 12 ÷ 365';
    arithmetic = `${B} × ${R} × (${share} − ${plural(byDays, 'day')} already charged by days ${byDaysText}) × ${days}/${restDays} `
      + `(${days} of the ${restDays} days left of the month from ${formatDay(monthStart)}: the month costs one month in all)`
      + (ctx.c.roundingApplies === 'PER_DAY' ? `, each day ${roundingText(ctx)}` : '');
  } else if (ctx.c.roundingApplies === 'PER_DAY') {
    const parts = l.pieces.map((p) => ({ p, daily: roundR(dailyExact(l, p), ctx.c.roundingMode, ctx.c.roundingTieBreak) }));
    if (parts.length === 1) {
      const { p, daily } = parts[0]!;
      arithmetic = `${B} × ${R} ${perDayText(ctx, p, l.from)} = ${formatINR(daily)} a day (each day ${roundingText(ctx)}) × ${plural(p.count, 'day')}`;
    } else {
      const lead = l.months > 0 ? `${B} × ${R} × ${plural(l.months, 'month')}, charged day by day (each day ${roundingText(ctx)}): ` : `${B} × ${R}, charged day by day: `;
      arithmetic = lead + parts.map(({ p, daily }) => `${plural(p.count, 'day')} × ${formatINR(daily)}`).join(' + ');
    }
  } else if (l.months > 0) {
    arithmetic = `${B} × ${R} × ${plural(l.months, 'month')}`;
  } else if (l.partOf) {
    const { monthStart, len } = l.partOf;
    arithmetic = `${B} × ${R} × ${days}/${len} (${days} of the ${len} days of the month from ${formatDay(monthStart)})`;
  } else {
    const p = l.pieces[0]!;
    arithmetic = `${B} × ${R} ${perDayText(ctx, p, l.from)} × ${plural(days, 'day')}`;
  }
  let result = ` = ${formatINR(amount)}`;
  const exactIsAmount = exact.d === 1n && exact.n === amount;
  if (!exactIsAmount) {
    if (ctx.c.roundingApplies === 'PER_BREAKDOWN_LINE') {
      result += ` (exact ${formatExact(exact)}, ${l.months > 1 ? `each month ${roundingText(ctx)}` : roundingText(ctx)})`;
    } else if (ctx.c.roundingApplies === 'PER_STATEMENT') {
      result += ` (exact ${formatExact(exact)}; shown to the paisa below, the total is rounded once on the rounding line)`;
    } else {
      result += ` (${formatExact(exact)} before rounding each day)`;
    }
  }
  return `${l.prefix}${arithmetic}${result}${l.suffix}`;
}

// ---------- due dates, tenure, part months ----------

/**
 * Cycle boundaries b in (s, upTo], counted from the anchor: interest for [previous boundary, b) falls due on dueDay(b).
 * CALENDAR_MONTH_END with FOLD_INTO_NEXT: a first part month (anchor not on the 1st) joins the next month.
 */
function dueBoundaries(ctx: Ctx, upTo: number): number[] {
  const { s, a0, c } = ctx;
  const out: number[] = [];
  const cycle = c.interestDueCycle;
  if (cycle.kind === 'DAYS') {
    for (let b = a0 + cycle.days; b <= upTo; b += cycle.days) if (b > s) out.push(b);
  } else if (cycle.kind === 'MONTHLY_ON_LOAN_DAY') {
    for (let k = 1; ctx.grid!.boundary(k) <= upTo; k++) if (ctx.grid!.boundary(k) > s) out.push(ctx.grid!.boundary(k));
  } else {
    let b = firstOfNextMonth(a0);
    const anchorOnFirst = isoOf(a0).endsWith('-01');
    if (c.firstStubCycle === 'FOLD_INTO_NEXT' && !anchorOnFirst) b = firstOfNextMonth(b);
    for (; b <= upTo; b = firstOfNextMonth(b)) if (b > s) out.push(b);
  }
  return out;
}

/** The due date of the cycle ending at boundary b: b itself, or the month's last day for CALENDAR_MONTH_END. */
const dueDayOf = (ctx: Ctx, b: number) => (ctx.c.interestDueCycle.kind === 'CALENDAR_MONTH_END' ? b - 1 : b);


interface InterestEnd {
  /** Charging ends here (exclusive): the charge end, or the end of the unfinished month counted as full. */
  end: number;
  /** The part month counted as full, when it is charged as exactly one month (ONE_MONTH_AT_MONTHLY_RATE). */
  monthAtRate: MonthAtRate | null;
  /** Q3: the as-of day (both days charged) fell on this monthly date and ended the month before it. */
  endsOnMonthlyDate?: number;
}

/**
 * Part month counted as full (partMonthAsFull), when it applies on this accrual (partMonthAppliesOn). `asOf`: chargeEnd
 * is the as-of date's charge end (not the minimum-days hypothetical).
 */
function interestEndFor(ctx: Ctx, chargeEnd: number, closing: boolean, asOf = false): InterestEnd {
  const { partMonthAsFull: pm, partMonthAppliesOn, partMonthCharge } = ctx.c;
  if (!pm || !ctx.grid || (partMonthAppliesOn === 'CLOSING_ONLY' && !closing)) return { end: chargeEnd, monthAtRate: null };
  const k = ctx.grid.indexOf(chargeEnd);
  const mb = ctx.grid.boundary(k);
  const d = chargeEnd - mb;
  // Q3 (product owner, 30 Nov): with BOTH_DAYS_CHARGED and a 1-DAY part-month rule, an as-of day on a monthly date ends
  // the month before it, so 15 Jan → 15 Feb is one month, not one month and a 1-day part month. The loan's own first day
  // (k = 0) still counts. Larger thresholds keep the scheme's normal part-month rule (an open question for MMGC).
  if (asOf && ctx.c.dayCount === 'BOTH_DAYS_CHARGED' && pm.thresholdDays === 1 && d === 1 && k > 0) return { end: mb, monthAtRate: null, endsOnMonthlyDate: mb };
  if (d <= 0 || d < pm.thresholdDays) return { end: chargeEnd, monthAtRate: null };
  const me = ctx.grid.boundary(k + 1);
  return {
    end: me,
    monthAtRate: partMonthCharge === 'ONE_MONTH_AT_MONTHLY_RATE' ? { from: Math.max(mb, ctx.s), to: me, monthStart: mb, len: me - mb } : null,
  };
}

/** The months priced at the monthly rate on this computation: those settled as one month, and the as-of part month. */
function monthsFor(ctx: Ctx, ie: InterestEnd): MonthAtRate[] {
  const months: MonthAtRate[] = ctx.settledMonths.filter((m) => m.monthStart !== ie.monthAtRate?.monthStart);
  if (ie.monthAtRate) {
    const settled = ctx.chargedByDays.get(ie.monthAtRate.monthStart)?.until;
    const due = ie.monthAtRate.byDaysUntil;
    const byDaysUntil = settled === undefined ? due : due === undefined ? settled : Math.max(settled, due);
    months.push({ ...ie.monthAtRate, byDaysUntil });
  }
  return months;
}

/** Where interest lines split: base changes, split increases joining the principal, due dates (and tenure ends for penal). */
function interestCuts(ctx: Ctx, end: number): number[] {
  const cuts = [...ctx.interestChangeDays.filter((d) => d < ctx.E), ...ctx.splits.map((x) => x.to), ...dueBoundaries(ctx, end)];
  if (ctx.c.penalRateBps > 0 && ctx.c.penalStart === 'AFTER_TENURE_END') cuts.push(...ctx.tenureCuts);
  return cuts;
}

/** The interest base on day x: the principal (frozen after the charge end) less the increases on their own line (I-5). */
function interestBaseAt(ctx: Ctx, x: number): bigint {
  let p = x < ctx.E ? principalAt(ctx, x) : ctx.frozenPrincipal;
  for (const sp of ctx.splits) if (x >= sp.from && x < sp.to) p -= sp.delta;
  return p;
}

function interestLines(ctx: Ctx, ie: InterestEnd): RawLine[] {
  const cuts = interestCuts(ctx, ie.end);
  const months = monthsFor(ctx, ie);
  const lines = buildLines(ctx, 'INTEREST', ctx.s, ie.end, (x) => rat(interestBaseAt(ctx, x)), cuts, ctx.c.rateBps, months);
  // I-5: each split increase on its own line to the end of the part month that was already charged without it.
  // Final review m-G3: priced as its own part month — never with the by-days discount the earlier principal had in that
  // month (it was not lent then).
  const splitMonths = months.map(({ byDaysUntil: _b, ...m }) => m);
  for (const sp of ctx.splits) {
    for (const l of buildLines(ctx, 'INTEREST', Math.max(sp.from, ctx.s), Math.min(sp.to, ie.end), () => rat(sp.delta), cuts, ctx.c.rateBps, splitMonths)) {
      l.prefix = `On the ${formatINR(sp.delta)} added on ${formatDay(sp.on)} (its own line to the end of the part month already charged before it): `;
      lines.push(l);
    }
  }
  return lines.sort((x, y) => x.from - y.from);
}


// ---------- the accrual (3a) and the servicing state (3b) ----------

const chargeEndOf = (c: SchemeConfigV2, day: number) => (c.dayCount === 'BOTH_DAYS_CHARGED' ? day + 1 : day);

/** The first day a repayment on `day` stops interest on what it repaid (see PrincipalChange). */
function repayEffectiveDay(ctx: Ctx, day: number): number {
  const ce = chargeEndOf(ctx.c, day);
  return Math.max(ce, interestEndFor(ctx, ce, false, true).end);
}

const ltR = (a: Rational, b: Rational) => a.n * b.d < b.n * a.d;

/** One due of the FIFO queue: interest is settled oldest due first. */
interface QueueItem {
  kind: DueItemKind;
  from: number;
  to: number;
  /** Due day; null for an open cycle whose due date is beyond the horizon. */
  due: number | null;
  /** Exact (PER_STATEMENT) or as charged (rounded) amount. */
  val: Rational;
  /** An interest cycle (penal and overdue status apply); not the opening / added interest or the minimum days. */
  cycle: boolean;
  before: Rational;
  end: Rational;
}

export function computeAccrual(tl: AccrualTimeline, c: SchemeConfigV2, asOf: string, closing: boolean, rules: EngineRules = {}): Accrual {
  return computeServicing(tl, c, asOf, closing, rules).accrual;
}

/**
 * The accrual (3a) with the servicing events (3b): charges as of the as-of date (or the closure date, when the loan closed
 * on or before it), less what was settled. Interest dues are settled oldest first, so penal on OVERDUE_INTEREST runs on
 * what is still unpaid after the grace days, and penal on the principal runs while an interest due stays overdue.
 */
export function computeServicing(tl: AccrualTimeline, c: SchemeConfigV2, asOf: string, closingAsked: boolean, rules: EngineRules = {}): ServicingComputation {
  const opened = tl.openedOn ?? tl.start;
  const O = dayNo(opened);
  const s = dayNo(tl.start);
  const a0 = dayNo(tl.anchor);
  const asked = dayNo(asOf);
  if (asked < O) throw new LoanEventError(`The date asked for (${asOf}) is before the loan started (${opened}).`);
  if (a0 > s) throw new LoanEventError('The original loan date cannot be after the date interest starts.');
  const closure = tl.closure && dayNo(tl.closure.date) <= asked ? tl.closure : null;
  const A = closure ? dayNo(closure.date) : asked;
  const closing = closingAsked || (closure?.closing ?? false);
  const conv = (c.interestBasis === 'MONTHLY_RATE' ? c.monthlyToDaily : c.annualToDaily)!;
  const E = chargeEndOf(c, A);
  const ctx: Ctx = {
    c, s, a0, A, E, closing, conv, mult: conv === 'ANNUAL_365' ? 12n : 1n,
    grid: c.monthCounting ? makeGrid(tl.anchor, c.monthCounting) : null,
    changes: [], changeDays: [], frozenPrincipal: 0n, tenureCuts: [], settledMonths: [], chargedByDays: new Map(),
    splits: [], interestChangeDays: [], rules,
  };

  // Principal changes up to the computation date. Same-day increases count before same-day repayments.
  const dated = tl.changes.filter((ch) => ch.recordedOn === undefined || dayNo(ch.recordedOn) <= A)
    .map((ch) => ({ day: dayNo(ch.date), delta: ch.deltaPaise, kind: ch.kind ?? 'START' })).filter((ch) => ch.day <= A)
    .sort((x, y) => x.day - y.day || (x.delta === y.delta ? 0 : x.delta > y.delta ? -1 : 1));
  let running = 0n;
  for (const ch of dated) {
    if (ch.day < O) throw new LoanEventError('A principal change is dated before the loan started.');
    running += ch.delta;
    if (running < 0n) throw new LoanEventError('The outstanding principal cannot go below zero.');
  }
  const principalOutstanding = running;
  const principalByDate = (d: number) => dated.reduce((t, ch) => (ch.day <= d ? t + ch.delta : t), 0n);
  ctx.changes = dated.map((ch) => ({
    day: ch.kind === 'REPAY' ? repayEffectiveDay(ctx, ch.day) : ch.kind === 'INCREASE' ? chargeEndOf(c, ch.day) : ch.day, delta: ch.delta,
  }));
  // The principal of the last day charged (E − 1): every change in effect by then, and the loan's start (on or before s).
  ctx.frozenPrincipal = dated.reduce((t, ch, i) => (ch.kind === 'START' || ctx.changes[i]!.day <= E - 1 ? t + ch.delta : t), 0n);
  const netDays = (xs: readonly { day: number; delta: bigint }[]) => {
    const net = new Map<number, bigint>();
    for (const ch of xs) net.set(ch.day, (net.get(ch.day) ?? 0n) + ch.delta);
    return [...net].filter(([, v]) => v !== 0n).map(([d]) => d);
  };
  ctx.changeDays = netDays(ctx.changes);
  // I-5: an increase that counts from inside a part month a settlement already charged to its end (on the old principal)
  // does not split that line: it gets its own line to the month end. In effect only once a day after it is charged.
  const splitAt = new Set<number>();
  dated.forEach((ch, i) => {
    const from = ctx.changes[i]!.day;
    if (ch.kind !== 'INCREASE' || from > E - 1) return;
    const to = interestEndFor(ctx, from, false, true).end;
    if (to <= from) return;
    ctx.splits.push({ from, to, delta: ch.delta, on: ch.day });
    splitAt.add(i);
  });
  ctx.interestChangeDays = netDays(ctx.changes.filter((_, i) => !splitAt.has(i)));
  // ONE_MONTH_AT_MONTHLY_RATE under a day-based conversion prices a part month differently once it counts as full, so
  // what a servicing event (before the computation date) charged keeps its price: a part month it settled as one month
  // stays one month; days it charged by days, before their month counted as full, stay by days.
  if (c.partMonthCharge === 'ONE_MONTH_AT_MONTHLY_RATE' && ctx.grid) {
    const eventDays = [...(tl.settlements ?? []).map((x) => dayNo(x.date)), ...dated.filter((ch) => ch.kind !== 'START').map((ch) => ch.day)];
    for (const d of [...new Set(eventDays)].filter((d) => d < A).sort((x, y) => x - y)) {
      const ce = chargeEndOf(c, d);
      const m = interestEndFor(ctx, ce, false, true).monthAtRate;
      if (m) {
        if (!ctx.settledMonths.some((x) => x.monthStart === m.monthStart)) {
          ctx.settledMonths.push({ ...m, byDaysUntil: ctx.chargedByDays.get(m.monthStart)?.until, settledOn: d });
        }
      } else if (ce > s) {
        const mb = ctx.grid.boundary(ctx.grid.indexOf(ce - 1));
        if (!ctx.settledMonths.some((x) => x.monthStart === mb)) ctx.chargedByDays.set(mb, { until: ce, on: d });
      }
    }
  }

  // Tenure ends: from the anchor, and again from each top-up that restarts the tenure.
  const restarts = (tl.topUps ?? []).filter((t) => t.restartTenure && dayNo(t.date) <= A).map((t) => dayNo(t.date)).sort((x, y) => x - y);
  const tenures = [a0, ...restarts].map((from) => ({ from, end: dayNo(tenureEndDate(isoOf(from), c)) }));
  ctx.tenureCuts = tenures.map((t) => t.end);

  const scope = c.roundingApplies;
  const lines: AccrualLine[] = [];
  const conversion = conv;
  const emit = (l: RawLine): { amount: bigint; exact: Rational } => {
    const exact = exactOf(l);
    const amount = amountOf(ctx, l);
    lines.push({
      kind: l.kind, from: isoOf(l.from), to: isoOf(l.to), days: l.to - l.from, basePaise: floorR(l.base), rateBps: l.rateBps,
      basis: c.interestBasis, conversion, months: l.months, unroundedPaise: ratToString(exact), amountPaise: amount,
      formula: formulaOf(ctx, l, amount, exact),
    });
    return { amount, exact };
  };
  const exacts: Rational[] = [];
  const valOf = (xs: readonly { amount: bigint; exact: Rational }[]): Rational =>
    (scope === 'PER_STATEMENT' ? sumR(xs.map((x) => x.exact)) : rat(xs.reduce((t, x) => t + x.amount, 0n)));
  const queue: Omit<QueueItem, 'before' | 'end'>[] = [];

  // 1. Interest already pending when an imported loan's opening balance was taken (it includes the import day, 5.1).
  if (tl.openingInterestPaise > 0n) {
    lines.push({
      kind: 'INTEREST', from: opened, to: opened, days: 0, basePaise: tl.openingInterestPaise, rateBps: 0, basis: c.interestBasis,
      conversion, months: 0, unroundedPaise: tl.openingInterestPaise.toString(), amountPaise: tl.openingInterestPaise,
      formula: `Interest pending when the loan was imported (as of ${formatDay(O)}) = ${formatINR(tl.openingInterestPaise)}`,
    });
    exacts.push(rat(tl.openingInterestPaise));
    queue.push({ kind: 'OPENING_INTEREST', from: O, to: O, due: O, val: rat(tl.openingInterestPaise), cycle: false });
  }

  // 1b. Interest added by a correction (3b ADJUSTMENT_OUT): due on its date.
  let addedInterest = 0n;
  for (const x of [...(tl.extraCharges ?? [])].filter((x) => dayNo(x.date) <= A).sort((p, q) => dayNo(p.date) - dayNo(q.date) || p.seq - q.seq)) {
    const d = dayNo(x.date);
    if (d < O) throw new LoanEventError('An adjustment is dated before the loan started.');
    lines.push({
      kind: 'ADJUSTMENT', from: x.date, to: x.date, days: 0, basePaise: 0n, rateBps: 0, basis: c.interestBasis, conversion, months: 0,
      unroundedPaise: x.interestPaise.toString(), amountPaise: x.interestPaise,
      formula: `${x.label} on ${formatDay(d)}: interest added ${formatINR(x.interestPaise)}`,
    });
    exacts.push(rat(x.interestPaise));
    addedInterest += x.interestPaise;
    queue.push({ kind: 'ADDED_INTEREST', from: d, to: d, due: d, val: rat(x.interestPaise), cycle: false });
  }

  // 2. Interest on the outstanding principal, per period (split at principal changes, due dates and month/year ends).
  const ie = interestEndFor(ctx, ctx.E, closing, true);
  // Final review (3 Dec, CI seed 1888974599): a part month counted as one month ONLY on closing must not re-price the days
  // of it that already fell due in an earlier interest cycle (their interest, and the penal on it, may already be paid).
  // Those days keep their by-days price, as days a settlement charged by days do; the rest of the month follows the
  // scheme's partMonthAfterByDays rule. Closing only ever adds.
  if (closing && c.partMonthAppliesOn === 'CLOSING_ONLY' && ie.monthAtRate) {
    const m = ie.monthAtRate;
    const dueUntil = dueBoundaries(ctx, ctx.E).filter((b) => b > m.from && b < m.to).at(-1);
    if (dueUntil !== undefined) ie.monthAtRate = { ...m, byDaysUntil: dueUntil, dueByDays: true };
  }
  const raw = interestLines(ctx, ie);
  if (ie.endsOnMonthlyDate !== undefined) {
    const last = raw.at(-1);
    if (last) last.suffix = ` — as of the monthly date ${formatDay(ie.endsOnMonthlyDate)}: with both days charged, that day ends the month, it does not start a part month`;
  }
  if (ie.end > ctx.E) {
    const k = ctx.grid!.indexOf(ctx.E);
    const mb = ctx.grid!.boundary(k);
    const mar = ie.monthAtRate;
    const how = !mar
      ? `count as the full month to ${formatDay(ie.end)}`
      : `count as one month at the monthly rate${mar.from > mar.monthStart ? `, charged here from ${formatDay(mar.from)} (the day after the import)` : ''}`;
    const note = ` — part month: ${plural(ctx.E - mb, 'day')} of the month from ${formatDay(mb)} (at least ${plural(c.partMonthAsFull!.thresholdDays, 'day')}) ${how}`;
    for (const l of raw) if (l.to > ctx.E || (ie.monthAtRate && l.from >= ie.monthAtRate.from)) l.suffix = note;
  }
  for (const m of ctx.settledMonths) {
    if (m.monthStart === ie.monthAtRate?.monthStart) continue;
    const note = ` — part month from ${formatDay(m.monthStart)} counted as one month at the monthly rate when it was settled on ${formatDay(m.settledOn)}`;
    for (const l of raw) if (l.from >= Math.max(m.from, m.byDaysUntil ?? m.from) && l.to <= m.to && !l.suffix) l.suffix = note;
  }
  if (ie.monthAtRate?.dueByDays && ie.monthAtRate.byDaysUntil !== undefined) {
    const { monthStart: mb, byDaysUntil: until, from } = ie.monthAtRate;
    const note = ' — already due before closing: charged by days (closing counts only the rest of this part month as one month)';
    for (const l of raw) if (l.from >= Math.max(mb, from) && l.to <= until) l.suffix = note;
  }
  for (const [mb, x] of ctx.chargedByDays) {
    const counted = ie.monthAtRate?.monthStart === mb || ctx.settledMonths.some((m) => m.monthStart === mb);
    if (!counted) continue;
    const note = ` — charged by days, as settled on ${formatDay(x.on)} before this part month counted as one month`;
    for (const l of raw) if (l.from >= mb && l.to <= x.until) l.suffix = note;
  }
  const charged = raw.map((l) => ({ l, ...emit(l) }));
  for (const x of charged) exacts.push(x.exact);

  // 2b. I-3 CATCH_UP_DUE_ON_CORRECTION_DATE: interest on a corrected opening principal from the day interest started to the
  //     day the correction counts, computed here (PDF §10.2: never by hand) and priced exactly as the loan's own lines.
  //     Up: added interest due on the correction date (no penal). Down: a credit of that interest on that date.
  const catchUpAdded: { day: number; val: Rational }[] = [];
  const catchUpCredits: Settlement[] = [];
  /** Final review m-G2: each catch-up credit's exact value (PER_STATEMENT: priced from the one rounded total, step 5). */
  const catchUpCreditExacts: { settlement: Settlement; exact: Rational }[] = [];
  for (const cu of [...(tl.catchUps ?? [])].filter((x) => dayNo(x.date) <= A).sort((p, q) => dayNo(p.date) - dayNo(q.date) || p.seq - q.seq)) {
    const d = dayNo(cu.date);
    const up = cu.deltaPaise > 0n;
    const amount = up ? cu.deltaPaise : -cu.deltaPaise;
    const until = up ? chargeEndOf(c, d) : repayEffectiveDay(ctx, d);
    const xs = buildLines(ctx, 'INTEREST', s, until, () => rat(amount), dueBoundaries(ctx, until), c.rateBps, monthsFor(ctx, ie));
    if (up) {
      const done = xs.map((l) => {
        l.prefix = `Interest on the ${formatINR(amount)} added to the opening principal on ${formatDay(d)}, for the days before the correction (catch-up, due on ${formatDay(d)}): `;
        return emit(l);
      });
      for (const x of done) exacts.push(x.exact);
      const val = valOf(done);
      catchUpAdded.push({ day: d, val });
      queue.push({ kind: 'ADDED_INTEREST', from: s, to: until, due: d, val, cycle: false });
    } else {
      const exact = sumR(xs.map((l) => exactOf(l)));
      const credit = scope === 'PER_STATEMENT' ? roundR(exact, c.roundingMode, c.roundingTieBreak) : xs.reduce((t, l) => t + amountOf(ctx, l), 0n);
      const how = xs.map((l) => formulaOf(ctx, l, amountOf(ctx, l), exactOf(l))).join('; ');
      const settlement: Settlement = {
        date: cu.date, seq: cu.seq, kind: 'ADJUSTMENT', interestPaise: credit, penalPaise: 0n, principalPaise: 0n,
        label: `Interest on the ${formatINR(amount)} taken off the opening principal, for the days before the correction, credited (${how})`,
      };
      catchUpCredits.push(settlement);
      catchUpCreditExacts.push({ settlement, exact });
    }
  }
  // Interest cycles (each falls due on its due date), then the open cycle (not yet due).
  let prev = s;
  for (const b of dueBoundaries(ctx, ie.end)) {
    queue.push({ kind: 'INTEREST', from: prev, to: b, due: dueDayOf(ctx, b), val: valOf(charged.filter((x) => x.l.from >= prev && x.l.to <= b)), cycle: true });
    prev = b;
  }
  const open = charged.filter((x) => x.l.from >= prev);
  if (open.length > 0) {
    const next = dueBoundaries(ctx, ie.end + 400).find((b) => b > prev);
    queue.push({ kind: 'INTEREST', from: prev, to: ie.end, due: next === undefined ? null : dueDayOf(ctx, next), val: valOf(open), cycle: true });
  }

  // 3. Minimum days on an early closure: top up to what the loan would owe had it run the minimum days.
  const minFrom = tl.minimumDaysFrom === null ? null : dayNo(tl.minimumDaysFrom);
  let floorEnd = ie.end;
  if (closing && minFrom !== null && c.minimumDays > 0 && minFrom + c.minimumDays > ie.end) {
    const minCharge = minFrom + c.minimumDays;
    const hypIe = interestEndFor(ctx, minCharge, true);
    const hyp = interestLines(ctx, { end: Math.max(hypIe.end, minCharge), monthAtRate: hypIe.monthAtRate });
    const hypEnd = Math.max(hypIe.end, minCharge);
    floorEnd = hypEnd;
    const hypExact = sumR(hyp.map((l) => exactOf(l)));
    const actualExact = sumR(charged.map((x) => x.exact));
    const topExact = subR(hypExact, actualExact);
    const hypAmount = hyp.reduce((t, l) => t + amountOf(ctx, l), 0n);
    const actualAmount = charged.reduce((t, x) => t + x.amount, 0n);
    const topAmount = scope === 'PER_STATEMENT' ? floorR(topExact) : hypAmount - actualAmount;
    if (topExact.n > 0n || topAmount > 0n) {
      const elapsed = ctx.E - minFrom;
      const shown = (exact: Rational, amount: bigint) => (scope === 'PER_STATEMENT' ? formatExact(exact) : formatINR(amount));
      let formula = `Minimum ${plural(c.minimumDays, 'day')} of interest on closing (closed with ${plural(elapsed, 'day')} charged): `
        + `interest for ${plural(hypEnd - s, 'day')} ${shown(hypExact, hypAmount)} − interest charged above ${shown(actualExact, actualAmount)} = ${formatINR(topAmount)}`;
      if (scope === 'PER_STATEMENT' && !(topExact.d === 1n && topExact.n === topAmount)) formula += ` (exact ${formatExact(topExact)}; the total is rounded once on the rounding line)`;
      lines.push({
        kind: 'MINIMUM_DAYS', from: isoOf(ie.end), to: isoOf(hypEnd), days: hypEnd - ie.end, basePaise: ctx.frozenPrincipal,
        rateBps: c.rateBps, basis: c.interestBasis, conversion, months: 0, unroundedPaise: ratToString(topExact), amountPaise: topAmount, formula,
      });
      exacts.push(topExact);
      queue.push({ kind: 'MINIMUM_DAYS', from: ie.end, to: hypEnd, due: A, val: scope === 'PER_STATEMENT' ? topExact : rat(topAmount), cycle: false });
    }
  }
  // 3b. A top-up whose rules say the minimum days apply to it: on closing, its amount is charged to at least the minimum
  //     days from its own date (beyond what the loan's own floor already charged).
  if (closing && c.minimumDays > 0) {
    for (const t of tl.topUps ?? []) {
      const T = dayNo(t.date);
      if (!t.minimumDays || T > A) continue;
      // M-7: a top-up not yet charged on any day (it counts from the closing day's charge end) is in neither the loan's
      // lines nor its floor: its own floor starts where it counts.
      const counts = chargeEndOf(c, T);
      const from = counts <= E - 1 ? Math.max(ie.end, floorEnd) : counts;
      const to = T + c.minimumDays;
      if (to <= from) continue;
      const xs = buildLines(ctx, 'MINIMUM_DAYS', from, to, () => rat(t.amountPaise), [], c.rateBps).map((l) => {
        l.prefix = `Minimum ${plural(c.minimumDays, 'day')} of interest on the top-up of ${formatINR(t.amountPaise)} of ${formatDay(T)} (closed after ${plural(Math.max(0, ctx.E - T), 'day')} charged): `;
        return emit(l);
      });
      for (const x of xs) exacts.push(x.exact);
      queue.push({ kind: 'MINIMUM_DAYS', from, to, due: A, val: valOf(xs), cycle: false });
    }
  }

  // The FIFO queue: oldest due first (stable: opening, added interest, cycles, minimum days).
  const order = queue.map((q, i) => ({ q, i })).sort((x, y) => (x.q.due ?? Infinity) - (y.q.due ?? Infinity) || x.i - y.i);
  let cum = ZERO;
  const items: QueueItem[] = order.map(({ q }) => {
    const before = cum;
    cum = addR(cum, q.val);
    return { ...q, before, end: cum };
  });

  // Settlements up to the computation date (interest paid settles the queue oldest first).
  const settlements = [...(tl.settlements ?? []), ...catchUpCredits].filter((x) => dayNo(x.date) <= A).sort((x, y) => dayNo(x.date) - dayNo(y.date) || x.seq - y.seq);
  for (const x of settlements) if (dayNo(x.date) < O) throw new LoanEventError('A payment is dated before the loan started.');
  const pays = settlements.filter((x) => x.interestPaise > 0n).map((x) => ({ day: dayNo(x.date), eff: chargeEndOf(c, dayNo(x.date)), amt: x.interestPaise }));
  const paidBy = (d: number) => pays.reduce((t, p) => (p.day <= d ? t + p.amt : t), 0n);
  const paidEff = (y: number) => pays.reduce((t, p) => (p.eff <= y ? t + p.amt : t), 0n);
  // PER_STATEMENT: a part of a due left unpaid by at most half a rounding unit after a payment counts as paid (M-1): the
  // statement rounds interest + penal once, so its interest can sit below the exact interest by up to half a unit (to the
  // nearest); rounded up (RUPEE_UP) it never does, so nothing is excused. Nothing paid towards a due: never.
  const dust = scope === 'PER_STATEMENT' && c.roundingMode !== 'RUPEE_UP' ? rat(c.roundingMode === 'PAISA' ? 1n : 100n, 2n) : null;
  const unpaidOf = (it: QueueItem, paid: bigint): Rational => {
    let u = subR(it.end, rat(paid));
    if (u.n <= 0n) return ZERO;
    if (ltR(it.val, u)) u = it.val;
    else if (dust && ltR(u, it.val) && !ltR(dust, u)) return ZERO;
    return u;
  };
  // A due that rounded to nothing counts as settled only once interest has been paid through it (as 3a: with nothing
  // paid, every due date past its grace days is overdue — penal on the principal runs).
  const settledBy = (it: QueueItem, paid: bigint): boolean =>
    (it.val.n === 0n ? paid > 0n && !ltR(rat(paid), it.end) : unpaidOf(it, paid).n === 0n);
  const settledOn = (it: QueueItem): number | null => {
    for (const p of pays) if (settledBy(it, paidBy(p.day))) return p.day;
    return null;
  };

  // 4. Penal, once the grace days pass with an interest due (or the loan at its tenure end) unpaid. Overdue is judged on
  //    the computation date; penal days end where charging ends, or where a later payment settled the due.
  const g = c.graceDays;
  const graceEnd = (D: number) => chargeEndOf(c, D + g);
  const overdueItems = items.filter((it) => it.cycle && it.due !== null && A - it.due > g && !settledBy(it, paidBy(it.due + g)));
  if (c.penalRateBps > 0) {
    const fromDay = (D: number) => (c.penalFrom === 'DUE_DATE' ? D : D + g);
    const fromText = c.penalFrom === 'DUE_DATE' ? 'charged from the due date' : 'charged after the grace days';
    const late = (D: number, after: string) => `unpaid ${plural(A - D, 'day')} after ${after}, ${plural(g, 'grace day')}, ${fromText}`;
    const paidLate = (D: number, on: number, after: string) => `paid on ${formatDay(on)}, ${plural(on - D, 'day')} after ${after}, ${plural(g, 'grace day')}, ${fromText}`;
    const status = (D: number, on: number | null, after: string) => (on === null ? late(D, after) : paidLate(D, on, after));
    const penalLines = (a: number, b: number, base: (x: number) => Rational, cuts: readonly number[], prefix: (l: RawLine) => string) => {
      for (const l of buildLines(ctx, 'PENAL', a, b, base, cuts, c.penalRateBps)) {
        l.prefix = prefix(l);
        exacts.push(emit(l).exact);
      }
    };
    // Where an item's unpaid part changes (a payment taking effect), after its grace days.
    const stepsOf = (unpaidAt: (y: number) => Rational, from: number) =>
      [...new Set(pays.map((p) => p.eff))].filter((y) => y > from && y < E && ratToString(unpaidAt(y)) !== ratToString(unpaidAt(y - 1)));
    const onInterest = (it: { val: Rational }, D: number, on: number | null, after: string, what: string) => (l: RawLine) => {
      const part = ratToString(l.base) === ratToString(it.val) ? '' : `${formatExact(l.base)} still unpaid of `;
      return `Penal on ${part}the interest of ${formatExact(it.val)} ${what} ${formatDay(D)}, ${status(D, on, after)}: `;
    };
    if (c.penalStart === 'AFTER_INTEREST_DUE') {
      if (c.penalBasis === 'PRINCIPAL') {
        const spans = overdueItems.map((it) => {
          const on = settledOn(it);
          return { a: Math.max(fromDay(it.due!), s), b: on === null ? E : Math.min(E, chargeEndOf(c, on)), it, on };
        }).filter((x) => x.b > x.a).sort((x, y) => x.a - y.a);
        const merged: (typeof spans[number])[] = [];
        for (const x of spans) {
          const last = merged.at(-1);
          if (last && x.a <= last.b) last.b = Math.max(last.b, x.b);
          else merged.push({ ...x });
        }
        for (const m of merged) {
          const D = m.it.due!;
          penalLines(m.a, m.b, (x) => rat(principalAt(ctx, x)), ctx.changeDays,
            () => `Penal on the principal, as the interest due ${formatDay(D)} ${m.on === null ? `is ${late(D, 'the due date')}` : `was ${paidLate(D, m.on, 'the due date')}`}: `);
        }
      } else {
        for (const it of overdueItems) {
          const D = it.due!;
          const ge = graceEnd(D);
          const unpaidAt = (y: number) => unpaidOf(it, paidEff(Math.max(y, ge)));
          penalLines(Math.max(fromDay(D), s), E, unpaidAt, stepsOf(unpaidAt, ge), onInterest(it, D, settledOn(it), 'the due date', 'due'));
        }
      }
    } else {
      tenures.forEach((t, i) => {
        const D = t.end;
        const next = tenures[i + 1]?.from;
        if (!((next ?? A) - D > g)) return;
        const stop = next === undefined ? E : Math.min(E, chargeEndOf(c, next));
        if (c.penalBasis === 'PRINCIPAL') {
          if (principalByDate(D + g) <= 0n) return;
          penalLines(Math.max(fromDay(D), s), stop, (x) => rat(principalAt(ctx, x)), ctx.changeDays,
            () => `Penal on the principal, as the loan that ended on ${formatDay(D)} is ${late(D, 'its end')}: `);
        } else {
          const before = charged.filter((x) => x.l.to <= D);
          const val = valOf(before);
          const added = sumR(catchUpAdded.filter((x) => x.day <= D).map((x) => x.val));
          const end = addR(addR(rat(tl.openingInterestPaise + (tl.extraCharges ?? []).filter((x) => dayNo(x.date) <= D).reduce((u, x) => u + x.interestPaise, 0n)), added), val);
          const it = { val, end } as QueueItem;
          const ge = graceEnd(D);
          if (unpaidOf(it, paidBy(D + g)).n === 0n) return;
          const unpaidAt = (y: number) => unpaidOf(it, paidEff(Math.max(y, ge)));
          const on = pays.find((p) => unpaidOf(it, paidBy(p.day)).n === 0n)?.day ?? null;
          penalLines(Math.max(fromDay(D), s), stop, unpaidAt, stepsOf(unpaidAt, ge), onInterest(it, D, on, 'its end', 'charged until the loan ended on'));
        }
      });
    }
  }

  // 5. Totals. PER_STATEMENT rounds once and shows the difference as a ROUNDING line; the difference is folded into
  //    interest (controller decision, 3a) so principal + interest + penal = total exactly.
  const exactTotal = sumR(exacts);
  // m-G2 (3.5: rounding once on the total): a catch-up credit is the difference the exact credit makes to the ONE
  // rounded total — round(T − credits before) − round(T − credits up to it) — never rounded on its own.
  if (scope === 'PER_STATEMENT' && catchUpCreditExacts.length > 0) {
    let taken: Rational = ZERO;
    for (const x of catchUpCreditExacts) {
      if (dayNo(x.settlement.date) > A) continue;
      const before = roundR(subR(exactTotal, taken), c.roundingMode, c.roundingTieBreak);
      taken = addR(taken, x.exact);
      x.settlement.interestPaise = before - roundR(subR(exactTotal, taken), c.roundingMode, c.roundingTieBreak);
    }
  }
  const sumKind = (k: AccrualLineKind[]) => lines.filter((l) => k.includes(l.kind)).reduce((t, l) => t + l.amountPaise, 0n);
  let interestCharged = sumKind(['INTEREST', 'MINIMUM_DAYS']) + addedInterest;
  const penalCharged = sumKind(['PENAL']);
  let roundingAdjustmentPaise = 0n;
  if (scope === 'PER_STATEMENT' && lines.length > 0) {
    const rounded = roundR(exactTotal, c.roundingMode, c.roundingTieBreak);
    const shown = interestCharged + penalCharged;
    roundingAdjustmentPaise = rounded - shown;
    lines.push({
      kind: 'ROUNDING', from: opened, to: isoOf(A), days: 0, basePaise: 0n, rateBps: 0, basis: c.interestBasis, conversion, months: 0,
      unroundedPaise: ratToString(exactTotal), amountPaise: roundingAdjustmentPaise,
      formula: `Exact total of the lines before rounding: ${formatExact(exactTotal)}. Rounded once (${roundingText(ctx)}): ${formatINR(rounded)}. `
        + `The lines above show ${formatINR(shown)}, so this line is ${formatSigned(roundingAdjustmentPaise)} (counted in the interest)`,
    });
    interestCharged += roundingAdjustmentPaise;
  }

  // 6. What was settled, and what is still due. Should the rounding fold leave one bucket below zero, the rest comes off
  //    the other (3a: a tiny loan rounded down); both below zero = more was settled than was ever owed.
  const interestPaid = settlements.reduce((t, x) => t + x.interestPaise, 0n);
  const penalPaid = settlements.reduce((t, x) => t + x.penalPaise, 0n);
  let interestPaise = interestCharged - interestPaid;
  let penalPaise = penalCharged - penalPaid;
  // Final review m-G1: the fold is for rounding only — less than one rounding unit. More than that settled in one
  // bucket is an over-settlement (e.g. a payment slipped in before a later one): refused, never hidden in the other.
  const unit = c.roundingMode === 'PAISA' ? 1n : 100n;
  // A re-priced history (a part month charged as a full month when settled, then priced by days once that month ends)
  // can round the one total a unit lower than when it was settled. Settled − exactly charged below one unit is that
  // rounding only: the bucket is folded / clamped to 0, never refused (the settled statement stands).
  const overExact = subR(rat(interestPaid + penalPaid), exactTotal);
  const roundingOnly = overExact.n < unit * overExact.d;
  const overSettled = () => new LoanEventError('More interest was settled on this loan than it was ever charged. Reverse the later payment first'
    + (tl.catchUps?.some((x) => x.deltaPaise < 0n) || tl.changes.some((x) => x.recordedOn !== undefined && x.deltaPaise < 0n)
      ? ' (an opening-balance correction down credits interest that was already paid: that excess is the customer’s, as credit or a refund).'
      : '.'));
  if (interestPaise < 0n) {
    if (-interestPaise >= unit && !roundingOnly) throw overSettled();
    penalPaise += interestPaise;
    interestPaise = 0n;
  }
  if (penalPaise < 0n) {
    if (-penalPaise >= unit && !roundingOnly) throw overSettled();
    interestPaise += penalPaise;
    penalPaise = 0n;
  }
  if (interestPaise < 0n && roundingOnly) interestPaise = 0n;
  if (interestPaise < 0n) {
    throw new LoanEventError('More interest was settled on this loan than it was ever charged. Reverse the later payment first'
      + (tl.catchUps?.some((x) => x.deltaPaise < 0n) || tl.changes.some((x) => x.recordedOn !== undefined && x.deltaPaise < 0n)
        ? ' (an opening-balance correction down credits interest that was already paid: that excess is the customer’s, as credit or a refund).'
        : '.'));
  }
  for (const x of settlements) {
    const kind: AccrualLineKind = x.kind;
    const parts = `interest ${formatINR(x.interestPaise)}, penal ${formatINR(x.penalPaise)}, principal ${formatINR(x.principalPaise)}`;
    lines.push({
      kind, from: x.date, to: x.date, days: 0, basePaise: 0n, rateBps: 0, basis: c.interestBasis, conversion, months: 0,
      unroundedPaise: (-(x.interestPaise + x.penalPaise)).toString(), amountPaise: -(x.interestPaise + x.penalPaise),
      formula: `${x.label} on ${formatDay(dayNo(x.date))}: ${parts}`,
    });
  }

  // 7. The due items (a schedule view) and the overdue episodes (repayment history).
  const shownOf = (r: Rational) => (scope === 'PER_STATEMENT' ? roundR(r, c.roundingMode, c.roundingTieBreak) : r.n);
  const dueItems: DueItem[] = items.map((it) => {
    const amountPaise = shownOf(it.end) - shownOf(it.before);
    const settled = it.val.n === 0n ? (interestPaid > 0n && !ltR(rat(interestPaid), it.end)) || it.due === null || it.due > A || !it.cycle
      : unpaidOf(it, interestPaid).n === 0n;
    const on = settled ? settledOn(it) : null;
    let paidPaise = interestPaid - shownOf(it.before);
    paidPaise = paidPaise < 0n ? 0n : paidPaise > amountPaise ? amountPaise : paidPaise;
    if (settled) paidPaise = amountPaise;
    const status: DueItemStatus = settled ? 'PAID'
      : it.due === null || it.due > A ? 'NOT_YET_DUE'
        : it.cycle && A - it.due > g ? 'OVERDUE' : 'DUE';
    return {
      kind: it.kind, from: isoOf(it.from), to: isoOf(it.to), dueDate: it.due === null ? null : isoOf(it.due), amountPaise, paidPaise,
      unpaidPaise: amountPaise - paidPaise, status, paidOn: on === null ? null : isoOf(on),
    };
  });
  const overdue: OverdueEpisode[] = overdueItems.map((it) => {
    const on = settledOn(it);
    return { kind: 'INTEREST', dueDate: isoOf(it.due!), overdueFrom: isoOf(it.due! + g + 1), settledOn: on === null ? null : isoOf(on) };
  });
  tenures.forEach((t, i) => {
    const D = t.end;
    const next = tenures[i + 1]?.from;
    if (!((next ?? A) - D > g) || principalByDate(D + g) <= 0n) return;
    let on: number | null = next ?? null;
    if (on === null) {
      let r = 0n;
      for (const ch of dated) {
        r += ch.delta;
        if (ch.day > D + g && r === 0n) {
          on = ch.day;
          break;
        }
      }
    }
    overdue.push({ kind: 'MATURITY', dueDate: isoOf(D), overdueFrom: isoOf(D + g + 1), settledOn: on === null ? null : isoOf(on) });
  });

  const accrual: Accrual = {
    asOf, principalPaise: principalOutstanding, interestPaise, penalPaise,
    unroundedPaise: ratToString(subR(exactTotal, rat(interestPaid + penalPaid))), roundingAdjustmentPaise,
    totalPaise: principalOutstanding + interestPaise + penalPaise, breakdown: lines,
  };
  const detail: ServicingDetail = {
    openedOn: opened, computedAt: isoOf(A), closedOn: closure ? closure.date : null, closing,
    interestChargedPaise: interestCharged, penalChargedPaise: penalCharged, interestPaidPaise: interestPaid, penalPaidPaise: penalPaid,
    principalRepaidPaise: -dated.filter((ch) => ch.delta < 0n).reduce((t, ch) => t + ch.delta, 0n),
    items: dueItems, overdue: overdue.sort((x, y) => (x.dueDate < y.dueDate ? -1 : x.dueDate > y.dueDate ? 1 : 0)),
    maturity: isoOf(tenures.at(-1)!.end),
  };
  return { accrual, detail };
}
