// Owner: 3a track A (Interest engine). Pure and deterministic; bigint paise only. `accrue` (interest.ts) maps loan events
// to an AccrualTimeline and calls computeAccrual. Not exported from the package index — everything that charges money
// goes through accrue(), which refuses non-bookable scheme versions first.
import { LoanEventError } from './loan-balance';
import { formatBps } from './percent';
import type { MonthCountingRule, SchemeConfigV2 } from './scheme-v2';
import type { Accrual, AccrualLine, AccrualLineKind } from './interest';
import {
  addMonthsClamped, dayNo, daysInYear, firstOfNextMonth, floorR, formatDay, formatExact, formatSigned, isZeroR,
  isoOf, jan1, mulR, rat, ratToString, roundR, subR, sumR, yearOf, type Rational,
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
  /** Interest already pending at `start` (an imported loan's opening interest). */
  openingInterestPaise: bigint;
  /**
   * False for imported loans: they began before the as-of date, which is all the events say, so the minimum-days floor
   * (counted from the loan's start) is not applied by the engine.
   */
  minimumDaysApply: boolean;
  /** Sorted by date; the first is on `start`. Outstanding principal never goes below zero. */
  changes: readonly PrincipalChange[];
}

// ---------- the loan-month grid (monthCounting) ----------

interface MonthGrid {
  /** Day number where loan month k starts (k = 0 is the start date). */
  boundary(k: number): number;
  /** The loan month containing day x (boundary(k) ≤ x < boundary(k + 1)). */
  indexOf(x: number): number;
}

function makeGrid(startIso: string, rule: MonthCountingRule): MonthGrid {
  const s = dayNo(startIso);
  if (rule === 'BLOCKS_OF_30_DAYS') {
    return { boundary: (k) => s + 30 * k, indexOf: (x) => Math.floor((x - s) / 30) };
  }
  const cache = new Map<number, number>();
  const boundary = (k: number) => {
    let v = cache.get(k);
    if (v === undefined) {
      v = dayNo(addMonthsClamped(startIso, k));
      cache.set(k, v);
    }
    return v;
  };
  return {
    boundary,
    indexOf(x) {
      let k = Math.floor((x - s) / 30.437);
      while (boundary(k) > x) k--;
      while (boundary(k + 1) <= x) k++;
      return k;
    },
  };
}

// ---------- lines before rounding ----------

/** `count` consecutive days, each charged base × rate × mult ÷ (10000 × den). */
interface Piece {
  count: number;
  den: number;
}

interface RawLine {
  kind: Exclude<AccrualLineKind, 'ROUNDING'>;
  from: number;
  to: number;
  base: Rational;
  rateBps: number;
  /** Whole loan months (CALENDAR_MONTH_THEN_DAILY full months only). */
  months: number;
  pieces: Piece[];
  /** CALENDAR_MONTH_THEN_DAILY part of a month: the loan month's first day and length. */
  partOf?: { monthStart: number; len: number };
  /** Text before the arithmetic (penal / part-month notes). */
  prefix: string;
  suffix: string;
}

interface Ctx {
  c: SchemeConfigV2;
  s: number;
  A: number;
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

/** Splits [a, b) at the hard cuts (and years for DIV_DAYS_IN_YEAR, months for CALENDAR_MONTH_THEN_DAILY) into lines. */
function buildLines(
  ctx: Ctx, kind: RawLine['kind'], a: number, b: number, baseAt: (x: number) => Rational, hardCuts: readonly number[], rateBps: number,
): RawLine[] {
  if (b <= a) return [];
  const cuts = new Set<number>([a, b]);
  for (const x of hardCuts) if (x > a && x < b) cuts.add(x);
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
          run.pieces.push({ count: len, den: len });
        } else {
          flush(x);
          out.push(line(x, pe, base, 0, [{ count: pe - x, den: len }], { monthStart: mb, len }));
        }
        x = pe;
        k += 1;
      }
      flush(h1);
    } else {
      const den = ctx.conv === 'DIV_30' ? 30 : ctx.conv === 'DIV_DAYS_IN_YEAR' ? daysInYear(yearOf(h0)) : 365;
      out.push(line(h0, h1, base, 0, [{ count: h1 - h0, den }]));
    }
  }
  return out;
}

const TEN_K = 10_000n;

function dailyExact(ctx: Ctx, l: RawLine, den: number): Rational {
  return mulR(l.base, rat(BigInt(l.rateBps) * ctx.mult, TEN_K * BigInt(den)));
}

function exactOf(ctx: Ctx, l: RawLine): Rational {
  return sumR(l.pieces.map((p) => mulR(dailyExact(ctx, l, p.den), rat(BigInt(p.count)))));
}

/** The line's amount per roundingApplies: PER_DAY rounds each day, PER_BREAKDOWN_LINE the line, PER_STATEMENT floors (display). */
function amountOf(ctx: Ctx, l: RawLine): bigint {
  const { roundingMode: mode, roundingTieBreak: tie, roundingApplies } = ctx.c;
  if (roundingApplies === 'PER_DAY') {
    return l.pieces.reduce((t, p) => t + BigInt(p.count) * roundR(dailyExact(ctx, l, p.den), mode, tie), 0n);
  }
  const exact = exactOf(ctx, l);
  return roundingApplies === 'PER_BREAKDOWN_LINE' ? roundR(exact, mode, tie) : floorR(exact);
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

/** "÷ 30" etc. — how one day's share of the rate is taken, for a piece with this denominator. */
function perDayText(ctx: Ctx, den: number, from: number): string {
  switch (ctx.conv) {
    case 'DIV_30':
      return '÷ 30';
    case 'ANNUAL_365':
      return '× 12 ÷ 365';
    case 'DIV_365':
      return '÷ 365';
    case 'DIV_DAYS_IN_YEAR':
      return `÷ ${den} (days in ${yearOf(from)})`;
    case 'CALENDAR_MONTH_THEN_DAILY':
      return `÷ ${den} (days in that month)`;
  }
}

function baseText(r: Rational): string {
  return formatExact(r);
}

function formulaOf(ctx: Ctx, l: RawLine, amount: bigint, exact: Rational): string {
  const B = baseText(l.base);
  const R = rateText(ctx, l.rateBps);
  const days = l.to - l.from;
  let arithmetic: string;
  if (ctx.c.roundingApplies === 'PER_DAY') {
    const parts = l.pieces.map((p) => {
      const daily = roundR(dailyExact(ctx, l, p.den), ctx.c.roundingMode, ctx.c.roundingTieBreak);
      return { p, daily };
    });
    if (parts.length === 1) {
      const { p, daily } = parts[0]!;
      arithmetic = `${B} × ${R} ${perDayText(ctx, p.den, l.from)} = ${formatINR(daily)} a day (each day ${roundingText(ctx)}) × ${plural(p.count, 'day')}`;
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
    arithmetic = `${B} × ${R} ${perDayText(ctx, p.den, l.from)} × ${plural(days, 'day')}`;
  }
  let result = ` = ${formatINR(amount)}`;
  const exactIsAmount = exact.d === 1n && exact.n === amount;
  if (!exactIsAmount) {
    if (ctx.c.roundingApplies === 'PER_BREAKDOWN_LINE') result += ` (exact ${formatExact(exact)}, ${roundingText(ctx)})`;
    else if (ctx.c.roundingApplies === 'PER_STATEMENT') result += ` (exact ${formatExact(exact)}; the total is rounded once, see the rounding line)`;
    else result += ` (${formatExact(exact)} before rounding each day)`;
  }
  return `${l.prefix}${arithmetic}${result}${l.suffix}`;
}

// ---------- due dates, tenure ----------

/** Cycle boundaries b in (s, upTo]: interest for [previous boundary, b) falls due on dueDay(b). */
function dueBoundaries(ctx: Ctx, upTo: number): number[] {
  const { s, c } = ctx;
  const out: number[] = [];
  const cycle = c.interestDueCycle;
  if (cycle.kind === 'DAYS') {
    for (let b = s + cycle.days; b <= upTo; b += cycle.days) out.push(b);
  } else if (cycle.kind === 'MONTHLY_ON_LOAN_DAY') {
    for (let k = 1; ctx.grid!.boundary(k) <= upTo; k++) out.push(ctx.grid!.boundary(k));
  } else {
    for (let b = firstOfNextMonth(s); b <= upTo; b = firstOfNextMonth(b)) out.push(b);
  }
  return out;
}

/** The due date of the cycle ending at boundary b: b itself, or the month's last day for CALENDAR_MONTH_END. */
const dueDayOf = (ctx: Ctx, b: number) => (ctx.c.interestDueCycle.kind === 'CALENDAR_MONTH_END' ? b - 1 : b);

function tenureEnd(ctx: Ctx): number {
  const { tenure } = ctx.c;
  return tenure.unit === 'DAYS' ? ctx.s + tenure.count : ctx.grid!.boundary(tenure.count);
}

/** Where interest stops being counted as of A: A, or the end of the unfinished month when partMonthAsFull applies. */
function interestEndFor(ctx: Ctx, A: number): number {
  const pm = ctx.c.partMonthAsFull;
  if (!pm || !ctx.grid) return A;
  const k = ctx.grid.indexOf(A);
  const d = A - ctx.grid.boundary(k);
  return d > 0 && d >= pm.thresholdDays ? ctx.grid.boundary(k + 1) : A;
}

function interestLines(ctx: Ctx, end: number): RawLine[] {
  const cuts = [...ctx.changes.map((ch) => ch.day), ...dueBoundaries(ctx, end)];
  if (ctx.c.penalRateBps > 0 && ctx.c.penalStart === 'AFTER_TENURE_END') cuts.push(tenureEnd(ctx));
  return buildLines(ctx, 'INTEREST', ctx.s, end, (x) => rat(principalAt(ctx, x)), cuts, ctx.c.rateBps);
}

// ---------- the accrual ----------

export function computeAccrual(tl: AccrualTimeline, c: SchemeConfigV2, asOf: string, closing: boolean): Accrual {
  const s = dayNo(tl.start);
  const A = dayNo(asOf);
  if (A < s) throw new LoanEventError(`The date asked for (${asOf}) is before the loan started (${tl.start}).`);
  const conv = (c.interestBasis === 'MONTHLY_RATE' ? c.monthlyToDaily : c.annualToDaily)!;
  const ctx: Ctx = {
    c, s, A, conv,
    mult: conv === 'ANNUAL_365' ? 12n : 1n,
    grid: c.monthCounting ? makeGrid(tl.start, c.monthCounting) : null,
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
    const exact = exactOf(ctx, l);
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
  const interestEnd = interestEndFor(ctx, A);
  const raw = interestLines(ctx, interestEnd);
  if (interestEnd > A) {
    const k = ctx.grid!.indexOf(A);
    const mb = ctx.grid!.boundary(k);
    const note = ` — part month: ${plural(A - mb, 'day')} of the month from ${formatDay(mb)} (at least ${plural(c.partMonthAsFull!.thresholdDays, 'day')}) count as the full month to ${formatDay(interestEnd)}`;
    for (const l of raw) if (l.to > A) l.suffix = note;
  }
  const charged = raw.map((l) => ({ l, ...emit(l) }));
  for (const x of charged) exacts.push(x.exact);

  // 3. Minimum days on an early closure: top up to what the loan would owe had it run the minimum days.
  if (closing && tl.minimumDaysApply && c.minimumDays > 0 && s + c.minimumDays > interestEnd) {
    const minAsOf = s + c.minimumDays;
    const minEnd = Math.max(interestEndFor(ctx, minAsOf), minAsOf);
    const hyp = interestLines(ctx, minEnd);
    const hypExact = sumR(hyp.map((l) => exactOf(ctx, l)));
    const actualExact = sumR(charged.map((x) => x.exact));
    const topExact = subR(hypExact, actualExact);
    const hypAmount = hyp.reduce((t, l) => t + amountOf(ctx, l), 0n);
    const actualAmount = charged.reduce((t, x) => t + x.amount, 0n);
    const topAmount = scope === 'PER_STATEMENT' ? floorR(topExact) : hypAmount - actualAmount;
    if (topExact.n > 0n || topAmount > 0n) {
      const elapsed = A - s;
      let formula = `Minimum ${plural(c.minimumDays, 'day')} of interest on closing (closed after ${plural(elapsed, 'day')}): `
        + `interest for ${plural(minEnd - s, 'day')} ${scope === 'PER_STATEMENT' ? formatExact(hypExact) : formatINR(hypAmount)}`
        + ` − interest charged above ${scope === 'PER_STATEMENT' ? formatExact(actualExact) : formatINR(actualAmount)} = ${formatINR(topAmount)}`;
      if (scope === 'PER_STATEMENT' && !(topExact.d === 1n && topExact.n === topAmount)) formula += ` (exact ${formatExact(topExact)}; the total is rounded once, see the rounding line)`;
      lines.push({
        kind: 'MINIMUM_DAYS', from: isoOf(interestEnd), to: isoOf(minEnd), days: minEnd - interestEnd, basePaise: principalAt(ctx, A),
        rateBps: c.rateBps, basis: c.interestBasis, conversion, months: 0, unroundedPaise: ratToString(topExact), amountPaise: topAmount, formula,
      });
      exacts.push(topExact);
    }
  }

  // 4. Penal, once the grace days pass with interest (or the loan at the tenure end) unpaid. 3a has no payments yet,
  //    so every due amount is unpaid.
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
        const pl = buildLines(ctx, 'PENAL', fromDay(first.D), A, (x) => rat(principalAt(ctx, x)), ctx.changes.map((ch) => ch.day), c.penalRateBps);
        for (const l of pl) {
          l.prefix = first.onPrincipal;
          exacts.push(emit(l).exact);
        }
      }
    } else {
      for (const o of overdue) {
        if (isZeroR(o.due)) continue;
        for (const l of buildLines(ctx, 'PENAL', fromDay(o.D), A, () => o.due, [], c.penalRateBps)) {
          l.prefix = o.onInterest(o.due);
          exacts.push(emit(l).exact);
        }
      }
    }
  }

  // 5. Totals; PER_STATEMENT rounds once and shows the difference as a ROUNDING line.
  const exactTotal = sumR(exacts);
  const sumKind = (k: AccrualLineKind[]) => lines.filter((l) => k.includes(l.kind)).reduce((t, l) => t + l.amountPaise, 0n);
  const interestPaise = sumKind(['INTEREST', 'MINIMUM_DAYS']);
  const penalPaise = sumKind(['PENAL']);
  let roundingAdjustmentPaise = 0n;
  if (scope === 'PER_STATEMENT' && lines.length > 0) {
    const rounded = roundR(exactTotal, c.roundingMode, c.roundingTieBreak);
    roundingAdjustmentPaise = rounded - (interestPaise + penalPaise);
    lines.push({
      kind: 'ROUNDING', from: tl.start, to: asOf, days: 0, basePaise: 0n, rateBps: 0, basis: c.interestBasis, conversion, months: 0,
      unroundedPaise: ratToString(exactTotal), amountPaise: roundingAdjustmentPaise,
      formula: `The lines add up to ${formatExact(exactTotal)} before rounding; the total is ${roundingText(ctx)} once = ${formatINR(rounded)}. `
        + `The lines above show ${formatINR(interestPaise + penalPaise)}, so rounding = ${formatSigned(roundingAdjustmentPaise)}`,
    });
  }
  const principalPaise = principalAt(ctx, A);
  return {
    asOf, principalPaise, interestPaise, penalPaise, unroundedPaise: ratToString(exactTotal), roundingAdjustmentPaise,
    totalPaise: principalPaise + interestPaise + penalPaise + roundingAdjustmentPaise, breakdown: lines,
  };
}

