// Owner: 3a track A (Interest engine). Pure and deterministic; bigint paise only. `accrue` (interest.ts) maps loan events
// to an AccrualTimeline and calls computeAccrual. Not exported from the package index — everything that charges money
// goes through accrue(), which refuses non-bookable scheme versions first.
//
// Every money rule comes from the scheme (config v2) or the caller; nothing is built in. Days are counted half-open
// internally: a line [from, to) charges the days from `from` up to the day before `to`. The scheme's dayCount decides
// where charging ends: LOAN_DAY_CHARGED_ASOF_NOT ends before the as-of day, BOTH_DAYS_CHARGED includes it.
import { LoanEventError } from './loan-balance';
import { formatBps } from './percent';
import type { MonthCountingRule, SchemeConfigV2 } from './scheme-v2';
import type { Accrual, AccrualLine, AccrualLineKind } from './interest';
import {
  addMonthsClamped, dayNo, daysInYear, firstOfNextMonth, floorR, formatDay, formatExact, formatSigned, isZeroR,
  isoOf, jan1, mulR, rat, ratToString, roundR, subR, sumR, tenureEndDate, yearOf, type Rational,
} from './interest-math';
import { formatINR } from './money';

/** A change of outstanding principal from a date (DISBURSAL +, later TOP_UP +, principal repaid −). */
export interface PrincipalChange {
  date: string;
  deltaPaise: bigint;
}

/** What the engine needs from a loan's events. */
export interface AccrualTimeline {
  /** Day interest starts: the disbursal date, or the as-of date of an imported loan's opening balance. */
  start: string;
  /**
   * Where loan months, due dates and the tenure are counted from: the start, or (imported loan, anchor
   * ORIGINAL_LOAN_DATE) the original loan date, which may be before `start`.
   */
  anchor: string;
  /** Interest already pending at `start` (an imported loan's opening interest). */
  openingInterestPaise: bigint;
  /** The minimum-days floor counts from this date; null = not applied (an imported loan anchored at its as-of date). */
  minimumDaysFrom: string | null;
  /** Sorted by date; the first is on `start`. Outstanding principal never goes below zero. */
  changes: readonly PrincipalChange[];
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
  kind: Exclude<AccrualLineKind, 'ROUNDING'>;
  from: number;
  to: number;
  base: Rational;
  rateBps: number;
  /** Whole loan months in the line (charged at the monthly rate: calendar months, or a part month counted as one month). */
  months: number;
  pieces: Piece[];
  /** Part of a loan month charged at monthly ÷ its days: the loan month's first day and length. */
  partOf?: { monthStart: number; len: number };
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
}

interface Ctx {
  c: SchemeConfigV2;
  /** Accrual start, anchor (day numbers). */
  s: number;
  a0: number;
  /** As-of date and the end of charging (A, or A + 1 when both days are charged). */
  A: number;
  E: number;
  closing: boolean;
  conv: NonNullable<SchemeConfigV2['monthlyToDaily'] | SchemeConfigV2['annualToDaily']>;
  mult: bigint;
  grid: MonthGrid | null;
  changes: { day: number; delta: bigint }[];
}

function principalAt(ctx: Ctx, x: number): bigint {
  let p = 0n;
  for (const ch of ctx.changes) if (ch.day <= x) p += ch.delta;
  return p;
}

/**
 * Splits [a, b) at the hard cuts (and years for DIV_DAYS_IN_YEAR, loan months for CALENDAR_MONTH_THEN_DAILY) into lines.
 * `monthAtRate` marks a part month charged as exactly one month under a day-based conversion.
 */
function buildLines(
  ctx: Ctx, kind: RawLine['kind'], a: number, b: number, baseAt: (x: number) => Rational, hardCuts: readonly number[], rateBps: number,
  monthAtRate: MonthAtRate | null = null,
): RawLine[] {
  if (b <= a) return [];
  const cuts = new Set<number>([a, b]);
  for (const x of hardCuts) if (x > a && x < b) cuts.add(x);
  if (monthAtRate && monthAtRate.from > a && monthAtRate.from < b) cuts.add(monthAtRate.from);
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
    } else if (monthAtRate && h0 >= monthAtRate.from) {
      // The part month counted as one month at the monthly rate: each of its days costs monthly ÷ that month's days.
      const { monthStart, len } = monthAtRate;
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
  if (ctx.c.roundingApplies === 'PER_DAY') {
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

/** The tenure end counted from the anchor (the same helper the agreement PDF states). */
const tenureEnd = (ctx: Ctx): number => dayNo(tenureEndDate(isoOf(ctx.a0), ctx.c));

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

function interestLines(ctx: Ctx, ie: InterestEnd): RawLine[] {
  const cuts = [...ctx.changes.map((ch) => ch.day), ...dueBoundaries(ctx, ie.end)];
  if (ctx.c.penalRateBps > 0 && ctx.c.penalStart === 'AFTER_TENURE_END') cuts.push(tenureEnd(ctx));
  return buildLines(ctx, 'INTEREST', ctx.s, ie.end, (x) => rat(principalAt(ctx, x)), cuts, ctx.c.rateBps, ie.monthAtRate);
}

// ---------- the accrual ----------

export function computeAccrual(tl: AccrualTimeline, c: SchemeConfigV2, asOf: string, closing: boolean): Accrual {
  const s = dayNo(tl.start);
  const a0 = dayNo(tl.anchor);
  const A = dayNo(asOf);
  if (A < s) throw new LoanEventError(`The date asked for (${asOf}) is before the loan started (${tl.start}).`);
  if (a0 > s) throw new LoanEventError('The original loan date cannot be after the date interest starts.');
  const conv = (c.interestBasis === 'MONTHLY_RATE' ? c.monthlyToDaily : c.annualToDaily)!;
  const ctx: Ctx = {
    c, s, a0, A, E: c.dayCount === 'BOTH_DAYS_CHARGED' ? A + 1 : A, closing, conv,
    mult: conv === 'ANNUAL_365' ? 12n : 1n,
    grid: c.monthCounting ? makeGrid(tl.anchor, c.monthCounting) : null,
    changes: tl.changes.map((ch) => ({ day: dayNo(ch.date), delta: ch.deltaPaise })).filter((ch) => ch.day <= A),
  };
  let running = 0n;
  for (const ch of [...ctx.changes].sort((x, y) => x.day - y.day)) {
    if (ch.day < s) throw new LoanEventError('A principal change is dated before the loan started.');
    running += ch.delta;
    if (running < 0n) throw new LoanEventError('The outstanding principal cannot go below zero.');
  }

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

  // 1. Interest already pending when an imported loan's opening balance was taken.
  if (tl.openingInterestPaise > 0n) {
    lines.push({
      kind: 'INTEREST', from: tl.start, to: tl.start, days: 0, basePaise: tl.openingInterestPaise, rateBps: 0, basis: c.interestBasis,
      conversion, months: 0, unroundedPaise: tl.openingInterestPaise.toString(), amountPaise: tl.openingInterestPaise,
      formula: `Interest pending when the loan was imported (as of ${formatDay(s)}) = ${formatINR(tl.openingInterestPaise)}`,
    });
    exacts.push(rat(tl.openingInterestPaise));
  }

  // 2. Interest on the outstanding principal, per period (split at principal changes, due dates and month/year ends).
  const ie = interestEndFor(ctx, ctx.E, closing, true);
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
      : `count as one month at the monthly rate${mar.from > mar.monthStart ? `, charged here from ${formatDay(mar.from)} (the import date)` : ''}`;
    const note = ` — part month: ${plural(ctx.E - mb, 'day')} of the month from ${formatDay(mb)} (at least ${plural(c.partMonthAsFull!.thresholdDays, 'day')}) ${how}`;
    for (const l of raw) if (l.to > ctx.E || (ie.monthAtRate && l.from >= ie.monthAtRate.from)) l.suffix = note;
  }
  const charged = raw.map((l) => ({ l, ...emit(l) }));
  for (const x of charged) exacts.push(x.exact);

  // 3. Minimum days on an early closure: top up to what the loan would owe had it run the minimum days.
  const minFrom = tl.minimumDaysFrom === null ? null : dayNo(tl.minimumDaysFrom);
  if (closing && minFrom !== null && c.minimumDays > 0 && minFrom + c.minimumDays > ie.end) {
    const minCharge = minFrom + c.minimumDays;
    const hypIe = interestEndFor(ctx, minCharge, true);
    const hyp = interestLines(ctx, { end: Math.max(hypIe.end, minCharge), monthAtRate: hypIe.monthAtRate });
    const hypEnd = Math.max(hypIe.end, minCharge);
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
        kind: 'MINIMUM_DAYS', from: isoOf(ie.end), to: isoOf(hypEnd), days: hypEnd - ie.end, basePaise: principalAt(ctx, A),
        rateBps: c.rateBps, basis: c.interestBasis, conversion, months: 0, unroundedPaise: ratToString(topExact), amountPaise: topAmount, formula,
      });
      exacts.push(topExact);
    }
  }

  // 4. Penal, once the grace days pass with interest (or the loan at the tenure end) unpaid. 3a has no payments yet,
  //    so every due amount is unpaid. Overdue is judged on the as-of date; penal days end where charging ends.
  if (c.penalRateBps > 0) {
    const g = c.graceDays;
    const fromDay = (D: number) => (c.penalFrom === 'DUE_DATE' ? D : D + g);
    const fromText = c.penalFrom === 'DUE_DATE' ? 'charged from the due date' : 'charged after the grace days';
    // Overdue items: the due date and the interest that fell due with it (as charged — rounded unless PER_STATEMENT).
    const overdue: { D: number; due: Rational; onPrincipal: string; onInterest: (due: Rational) => string }[] = [];
    const dueOf = (xs: typeof charged) => (scope === 'PER_STATEMENT' ? sumR(xs.map((x) => x.exact)) : rat(xs.reduce((t, x) => t + x.amount, 0n)));
    const late = (D: number, after: string) => `unpaid ${plural(A - D, 'day')} after ${after}, ${plural(g, 'grace day')}, ${fromText}`;
    if (c.penalStart === 'AFTER_INTEREST_DUE') {
      let prev = s;
      for (const b of dueBoundaries(ctx, A)) {
        const D = dueDayOf(ctx, b);
        if (A - D > g) {
          overdue.push({
            D,
            due: dueOf(charged.filter((x) => x.l.from >= prev && x.l.to <= b)),
            onPrincipal: `Penal on the principal, as the interest due ${formatDay(D)} is ${late(D, 'the due date')}: `,
            onInterest: (due) => `Penal on the interest of ${formatExact(due)} due ${formatDay(D)}, ${late(D, 'the due date')}: `,
          });
        }
        prev = b;
      }
    } else {
      const D = tenureEnd(ctx);
      if (A - D > g) {
        overdue.push({
          D,
          due: dueOf(charged.filter((x) => x.l.to <= D)),
          onPrincipal: `Penal on the principal, as the loan that ended on ${formatDay(D)} is ${late(D, 'its end')}: `,
          onInterest: (due) => `Penal on the interest of ${formatExact(due)} charged until the loan ended on ${formatDay(D)}, ${late(D, 'its end')}: `,
        });
      }
    }
    if (c.penalBasis === 'PRINCIPAL') {
      const first = overdue[0];
      if (first) {
        const pl = buildLines(ctx, 'PENAL', Math.max(fromDay(first.D), s), ctx.E, (x) => rat(principalAt(ctx, x)), ctx.changes.map((ch) => ch.day), c.penalRateBps);
        for (const l of pl) {
          l.prefix = first.onPrincipal;
          exacts.push(emit(l).exact);
        }
      }
    } else {
      for (const o of overdue) {
        if (isZeroR(o.due)) continue;
        for (const l of buildLines(ctx, 'PENAL', Math.max(fromDay(o.D), s), ctx.E, () => o.due, [], c.penalRateBps)) {
          l.prefix = o.onInterest(o.due);
          exacts.push(emit(l).exact);
        }
      }
    }
  }

  // 5. Totals. PER_STATEMENT rounds once and shows the difference as a ROUNDING line; the difference is folded into
  //    interest (controller decision) so principal + interest + penal = total exactly. Should that make interest
  //    negative (a tiny loan rounded down), the rest comes off penal; the rounded total is never negative.
  const exactTotal = sumR(exacts);
  const sumKind = (k: AccrualLineKind[]) => lines.filter((l) => k.includes(l.kind)).reduce((t, l) => t + l.amountPaise, 0n);
  let interestPaise = sumKind(['INTEREST', 'MINIMUM_DAYS']);
  let penalPaise = sumKind(['PENAL']);
  let roundingAdjustmentPaise = 0n;
  if (scope === 'PER_STATEMENT' && lines.length > 0) {
    const rounded = roundR(exactTotal, c.roundingMode, c.roundingTieBreak);
    const shown = interestPaise + penalPaise;
    roundingAdjustmentPaise = rounded - shown;
    lines.push({
      kind: 'ROUNDING', from: tl.start, to: asOf, days: 0, basePaise: 0n, rateBps: 0, basis: c.interestBasis, conversion, months: 0,
      unroundedPaise: ratToString(exactTotal), amountPaise: roundingAdjustmentPaise,
      formula: `Exact total of the lines before rounding: ${formatExact(exactTotal)}. Rounded once (${roundingText(ctx)}): ${formatINR(rounded)}. `
        + `The lines above show ${formatINR(shown)}, so this line is ${formatSigned(roundingAdjustmentPaise)} (counted in the interest)`,
    });
    interestPaise += roundingAdjustmentPaise;
    if (interestPaise < 0n) {
      penalPaise += interestPaise;
      interestPaise = 0n;
    }
  }
  const principalPaise = principalAt(ctx, A);
  return {
    asOf, principalPaise, interestPaise, penalPaise, unroundedPaise: ratToString(exactTotal), roundingAdjustmentPaise,
    totalPaise: principalPaise + interestPaise + penalPaise, breakdown: lines,
  };
}
