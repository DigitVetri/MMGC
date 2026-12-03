// Owner: 3b engine (contracts part 2). Non-gold EMI loans (PDF §7.8): the EMI scheme config and the REDUCING-balance
// schedule (MMGC 1.8). Pure, bigint paise. Every money rule MMGC has not decided (EMI day, late / bounce charge,
// foreclosure — answers 1.9, 1.10 TBC; broken-period interest; which instalment carries the rounding) is a required
// field with no default. The schema agent wires parse-on-read next to parseStoredSchemeConfig (schemaVersion 3, kind EMI).
import { z } from 'zod';
import { isIsoDate } from './dates';
import { addMonthsClamped, dayNo, formatDay, isoOf, rat, roundR, type Rational } from './interest-math';
import { ROUNDING_MODES, formatINR } from './money';
import { formatBps } from './percent';
import { ROUNDING_TIE_BREAKS } from './scheme-v2';
import { paiseString, positivePaiseString } from './validators';

/** MMGC 1.8: reducing balance. (FLAT is not offered.) */
export const EMI_METHODS_3B = ['REDUCING'] as const;
/** Is rateBps a yearly or a monthly reducing rate? */
export const EMI_RATE_BASES = ['REDUCING_PER_ANNUM', 'REDUCING_PER_MONTH'] as const;
export type EmiRateBasis = (typeof EMI_RATE_BASES)[number];
export const EMI_RESIDUAL_ON = ['LAST_INSTALMENT', 'FIRST_INSTALMENT'] as const;
export type EmiResidualOn = (typeof EMI_RESIDUAL_ON)[number];
/** Interest for the days before the first full EMI month: per day from a yearly rate ÷ 365, or a monthly rate ÷ 30. */
export const BROKEN_PERIOD_DAILY_RATES = ['ANNUAL_DIV_365', 'MONTHLY_DIV_30'] as const;
export const EMI_ALLOCATION_BUCKETS = ['FEES', 'INTEREST', 'PRINCIPAL'] as const;
export type EmiAllocationBucket = (typeof EMI_ALLOCATION_BUCKETS)[number];

const bps = z.number().int().min(0).max(100_000);
/**
 * M-4: with a fixed EMI day, the first EMI day at least this many days after the loan date always leaves a full first EMI
 * month (one month before it is on or after the loan date: no month is longer than 31 days, and days 1–28 never clamp).
 */
export const FIXED_DAY_MIN_GAP_DAYS = 31;
const graceDays = z.number().int().min(0).max(366);

export const emiSchemeConfigSchema = z.object({
  schemaVersion: z.literal(3),
  kind: z.literal('EMI'),
  method: z.enum(EMI_METHODS_3B, 'Choose how the EMI is calculated'),
  rateBps: bps.refine((v) => v > 0, 'Interest rate must be more than 0'),
  rateBasis: z.enum(EMI_RATE_BASES, 'Choose whether the rate is per year or per month'),
  tenureMonths: z.object({ min: z.number().int().min(1).max(360), max: z.number().int().min(1).max(360) }).strict(),
  /** TBC (1.9): the day EMIs fall due. */
  emiDay: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('SAME_DAY_AS_DISBURSAL') }).strict(),
    z.object({ kind: z.literal('FIXED_DAY_OF_MONTH'), day: z.number().int().min(1).max(28) }).strict(),
  ], 'Choose the EMI day'),
  /**
   * When the first EMI falls due: one month after the loan date, or the first EMI day at least `days` after it. With a
   * fixed EMI day the gap must be at least 31 days (money review M-4): a first EMI month that would start before the loan
   * date needs a "short first period" rule MMGC has not given, so such a scheme is refused when it is saved, not at the
   * counter.
   */
  firstEmi: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('ONE_MONTH_AFTER') }).strict(),
    z.object({ kind: z.literal('NEXT_EMI_DAY_AFTER_MIN_GAP'), days: z.number().int().min(1).max(62) }).strict(),
  ], 'Choose when the first EMI falls due'),
  /** Interest for the days between the loan date and the start of the first EMI month. */
  brokenPeriodInterest: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('NONE') }).strict(),
    z.object({ kind: z.literal('ADD_TO_FIRST_EMI'), dailyRate: z.enum(BROKEN_PERIOD_DAILY_RATES) }).strict(),
    z.object({ kind: z.literal('DEDUCT_FROM_DISBURSAL'), dailyRate: z.enum(BROKEN_PERIOD_DAILY_RATES) }).strict(),
  ], 'Choose how interest before the first EMI month is charged'),
  rounding: z.object({
    mode: z.enum(ROUNDING_MODES, 'Choose how amounts are rounded'),
    tieBreak: z.enum(ROUNDING_TIE_BREAKS).nullable(),
    /** Plan §5.8: which instalment carries the rounding difference (required; the spec's "last" was an assumption). */
    residualOn: z.enum(EMI_RESIDUAL_ON, 'Choose which instalment carries the rounding difference'),
  }).strict(),
  /** TBC (1.9). */
  lateCharge: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('NONE') }).strict(),
    z.object({ kind: z.literal('FIXED_PER_INSTALMENT'), paise: positivePaiseString, graceDays }).strict(),
    z.object({ kind: z.literal('PERCENT_PER_MONTH_ON_OVERDUE'), bps: bps.refine((v) => v > 0), graceDays }).strict(),
  ], 'Choose the late charge'),
  /** TBC (1.9). */
  bounceCharge: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('NONE') }).strict(),
    z.object({ kind: z.literal('FIXED'), paise: positivePaiseString }).strict(),
  ], 'Choose the bounce charge'),
  /** TBC (1.10). */
  foreclosure: z.object({
    allowedAfterInstalments: z.number().int().min(0).max(360),
    charge: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('NONE') }).strict(),
      z.object({ kind: z.literal('PERCENT_OF_OUTSTANDING'), bps: bps.refine((v) => v > 0) }).strict(),
      z.object({ kind: z.literal('FIXED'), paise: positivePaiseString }).strict(),
    ], 'Choose the foreclosure charge'),
    interest: z.enum(['TO_FORECLOSURE_DATE', 'TO_NEXT_EMI_DATE'], 'Choose the interest charged on foreclosure'),
  }).strict(),
  allocationOrder: z.array(z.enum(EMI_ALLOCATION_BUCKETS)).length(3, 'Put fees, interest and principal in order')
    .refine((l) => new Set(l).size === 3, 'Use fees, interest and principal once each'),
  minAmountPaise: paiseString.nullable(),
  maxAmountPaise: positivePaiseString.nullable(),
}).strict().superRefine((c, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (c.tenureMonths.min > c.tenureMonths.max) issue('tenureMonths', 'The longest tenure must be at least the shortest');
  if (c.emiDay.kind === 'FIXED_DAY_OF_MONTH' && c.firstEmi.kind === 'ONE_MONTH_AFTER') {
    issue('firstEmi', 'With a fixed EMI day, say how many days at least come before the first EMI');
  }
  if (c.emiDay.kind === 'FIXED_DAY_OF_MONTH' && c.firstEmi.kind === 'NEXT_EMI_DAY_AFTER_MIN_GAP' && c.firstEmi.days < FIXED_DAY_MIN_GAP_DAYS) {
    issue('firstEmi', `With a fixed EMI day, the first EMI must be at least ${FIXED_DAY_MIN_GAP_DAYS} days after the loan date (a first period shorter than a month is not supported)`);
  }
  if (c.rounding.mode === 'RUPEE_UP' ? c.rounding.tieBreak !== null : c.rounding.tieBreak === null) {
    issue('rounding', c.rounding.mode === 'RUPEE_UP' ? 'Rounding up has no halves to break' : 'Choose what happens to an exact half when rounding');
  }
  if (c.minAmountPaise !== null && c.maxAmountPaise !== null && BigInt(c.minAmountPaise) > BigInt(c.maxAmountPaise)) {
    issue('maxAmountPaise', 'The maximum amount must be at least the minimum');
  }
});
export type EmiSchemeConfig = z.infer<typeof emiSchemeConfigSchema>;

export interface EmiTerms {
  principalPaise: bigint;
  /** YYYY-MM-DD (IST). */
  disbursedOn: string;
  tenureMonths: number;
  config: EmiSchemeConfig;
}

export interface EmiInstalment {
  no: number;
  dueDate: string;
  openingPaise: bigint;
  interestPaise: bigint;
  principalPaise: bigint;
  /** interest + principal (+ broken-period interest on instalment 1 when added to it). */
  emiPaise: bigint;
  closingPaise: bigint;
}

export interface EmiSchedule {
  /** The regular EMI (the exact EMI rounded per the scheme). */
  emiPaise: bigint;
  instalments: EmiInstalment[];
  brokenPeriod: { from: string; to: string; days: number; interestPaise: bigint; how: EmiSchemeConfig['brokenPeriodInterest']['kind'] };
  /** What the customer receives: the principal, less broken-period interest when it is deducted. */
  netDisbursalPaise: bigint;
  totalInterestPaise: bigint;
  lines: string[];
}

/** Why a schedule is refused (the property tests accept only TOO_SMALL_FOR_ROUNDING as a refusal of a valid input). */
export type EmiRefusal = 'AMOUNT' | 'TENURE' | 'FIRST_EMI_TOO_SOON' | 'TOO_SMALL_FOR_ROUNDING';

export class EmiScheduleError extends Error {
  constructor(message: string, readonly code: EmiRefusal) {
    super(message);
    this.name = 'EmiScheduleError';
  }
}

/** The monthly reducing rate as a fraction a / b. */
function monthlyRate(c: EmiSchemeConfig): { a: bigint; b: bigint } {
  return c.rateBasis === 'REDUCING_PER_MONTH' ? { a: BigInt(c.rateBps), b: 10_000n } : { a: BigInt(c.rateBps), b: 120_000n };
}

/** EMI = P × r × (1 + r)^n ÷ ((1 + r)^n − 1), exact; r = a / b. */
function exactEmi(p: bigint, a: bigint, b: bigint, n: number): Rational {
  const up = (b + a) ** BigInt(n);
  const down = b ** BigInt(n);
  return rat(p * a * up, b * (up - down));
}

/**
 * The EMI due dates and the day the first EMI month starts (one month before the first EMI). I-1 (money review): for
 * SAME_DAY_AS_DISBURSAL the months are counted from the loan date itself (k months after it, the shorter month's last day
 * when it has no such day — MMGC 3.3), never by stepping back from a clamped due date: a loan of 31 Jan has its first EMI
 * on 28 Feb and its first EMI month starts on 31 Jan (no broken days), not on 28 Jan.
 */
function dueDates(c: EmiSchemeConfig, start: string, n: number): { dates: string[]; firstMonthStart: string } {
  const earliest = c.firstEmi.kind === 'ONE_MONTH_AFTER' ? null : dayNo(start) + c.firstEmi.days;
  if (c.emiDay.kind === 'SAME_DAY_AS_DISBURSAL') {
    // The loan's day each month (a shorter month uses its last day, as the gold engine's months — MMGC 3.3).
    let k = 1;
    while (earliest !== null && dayNo(addMonthsClamped(start, k)) < earliest) k++;
    return { dates: Array.from({ length: n }, (_, i) => addMonthsClamped(start, k + i)), firstMonthStart: addMonthsClamped(start, k - 1) };
  }
  // A fixed day (1–28, in every month): the first such day at least the minimum gap after the loan date. Days 1–28
  // never clamp, so one month before the first EMI is exact.
  const day = c.emiDay.day;
  let x = earliest!;
  while (Number(isoOf(x).slice(8, 10)) !== day) x++;
  const first = isoOf(x);
  return { dates: Array.from({ length: n }, (_, i) => addMonthsClamped(first, i)), firstMonthStart: addMonthsClamped(first, -1) };
}

/** The regular schedule from a first-instalment principal adjustment `adj` (0 for LAST_INSTALMENT). */
function run(p: bigint, e: bigint, a: bigint, b: bigint, n: number, round: (r: Rational) => bigint, adj: bigint) {
  const rows: { opening: bigint; interest: bigint; principal: bigint }[] = [];
  let o = p;
  for (let k = 1; k <= n; k++) {
    const interest = o > 0n ? round(rat(o * a, b)) : 0n; // a balance overpaid by rounding is refused below
    let principal = e - interest + (k === 1 ? adj : 0n);
    if (k === n) principal = o; // the loan closes on the last instalment
    rows.push({ opening: o, interest, principal });
    o -= principal;
  }
  return rows;
}

/** O_n before the last instalment closes the loan: what a regular last EMI would leave (the residual). */
function residual(p: bigint, e: bigint, a: bigint, b: bigint, n: number, round: (r: Rational) => bigint, adj: bigint): bigint {
  let o = p;
  for (let k = 1; k <= n; k++) {
    const interest = o > 0n ? round(rat(o * a, b)) : 0n; // a balance overpaid by rounding is refused below
    o -= e - interest + (k === 1 ? adj : 0n);
  }
  return o;
}

/**
 * The REDUCING-balance EMI schedule (MMGC 1.8): the exact EMI rounded per the scheme; each month's interest on the
 * opening balance (rounded); principal = EMI − interest. The rounding difference sits on the instalment the scheme names:
 * LAST_INSTALMENT — the last instalment pays exactly what is left; FIRST_INSTALMENT — the first instalment's principal is
 * set so the later ones are the regular EMI (when the rounding steps make an exact fit impossible, the last instalment
 * differs from the EMI by less than one rounding step, shown). Σ principal = the loan amount, always.
 */
export function buildEmiSchedule(terms: EmiTerms): EmiSchedule {
  const c = emiSchemeConfigSchema.parse(terms.config);
  const { principalPaise: p, tenureMonths: n } = terms;
  if (!isIsoDate(terms.disbursedOn)) throw new RangeError(`Not a date: ${terms.disbursedOn}`);
  if (p <= 0n) throw new EmiScheduleError('The loan amount must be more than zero.', 'AMOUNT');
  if (!Number.isInteger(n) || n < c.tenureMonths.min || n > c.tenureMonths.max) {
    throw new EmiScheduleError(`Choose a tenure of ${c.tenureMonths.min} to ${c.tenureMonths.max} months.`, 'TENURE');
  }
  if (c.minAmountPaise !== null && p < BigInt(c.minAmountPaise)) throw new EmiScheduleError(`The scheme lends at least ${formatINR(BigInt(c.minAmountPaise))}.`, 'AMOUNT');
  if (c.maxAmountPaise !== null && p > BigInt(c.maxAmountPaise)) throw new EmiScheduleError(`The scheme lends at most ${formatINR(BigInt(c.maxAmountPaise))}.`, 'AMOUNT');
  const round = (r: Rational) => roundR(r, c.rounding.mode, c.rounding.tieBreak);
  const { a, b } = monthlyRate(c);
  const e = round(exactEmi(p, a, b, n));
  const { dates, firstMonthStart } = dueDates(c, terms.disbursedOn, n);

  // Broken period: from the loan date to the start of the first EMI month (one month before the first due date).
  const days = dayNo(firstMonthStart) - dayNo(terms.disbursedOn);
  // Unreachable for a config the schema accepts (M-4); kept as a guard, never a silent short month.
  if (days < 0) throw new EmiScheduleError('The first EMI must be at least one month after the loan date.', 'FIRST_EMI_TOO_SOON');
  let bpi = 0n;
  const bp = c.brokenPeriodInterest;
  if (bp.kind !== 'NONE' && days > 0) {
    const yearlyBps = c.rateBasis === 'REDUCING_PER_ANNUM' ? BigInt(c.rateBps) : BigInt(c.rateBps) * 12n;
    bpi = bp.dailyRate === 'ANNUAL_DIV_365'
      ? round(rat(p * yearlyBps * BigInt(days), 10_000n * 365n))
      : round(rat(p * yearlyBps * BigInt(days), 10_000n * 12n * 30n));
  }

  let adj = 0n;
  if (c.rounding.residualOn === 'FIRST_INSTALMENT' && n > 1) {
    // R(adj) falls by at least one paisa per paisa of adj: the smallest adj with R ≤ 0, by bisection.
    const r0 = residual(p, e, a, b, n, round, 0n);
    let lo = r0 < 0n ? r0 : 0n;
    let hi = r0 > 0n ? r0 : 0n;
    while (lo < hi) {
      const mid = lo + (hi - lo) / 2n;
      if (residual(p, e, a, b, n, round, mid) <= 0n) hi = mid;
      else lo = mid + 1n;
    }
    adj = lo;
  }
  const rows = run(p, e, a, b, n, round, adj);
  let o = p;
  const instalments: EmiInstalment[] = rows.map((r, i) => {
    if (r.principal < 0n || r.principal > r.opening) {
      throw new EmiScheduleError('This loan is too small for the scheme’s rounding: an instalment would not repay principal.', 'TOO_SMALL_FOR_ROUNDING');
    }
    const extra = i === 0 && bp.kind === 'ADD_TO_FIRST_EMI' ? bpi : 0n;
    const row = { no: i + 1, dueDate: dates[i]!, openingPaise: o, interestPaise: r.interest + extra, principalPaise: r.principal,
      emiPaise: r.interest + extra + r.principal, closingPaise: o - r.principal };
    o -= r.principal;
    return row;
  });
  const totalInterestPaise = instalments.reduce((t, x) => t + x.interestPaise, 0n);
  const netDisbursalPaise = bp.kind === 'DEDUCT_FROM_DISBURSAL' ? p - bpi : p;
  const rateText = `${formatBps(c.rateBps)} a ${c.rateBasis === 'REDUCING_PER_ANNUM' ? 'year' : 'month'}`;
  const lines = [
    `EMI = ${formatINR(p)} × r × (1 + r)^${n} ÷ ((1 + r)^${n} − 1), r = ${rateText}${c.rateBasis === 'REDUCING_PER_ANNUM' ? ' ÷ 12' : ''} = ${formatINR(e)}`,
    `First EMI on ${formatDay(dayNo(dates[0]!))}; last on ${formatDay(dayNo(dates[n - 1]!))}`,
    ...(days > 0 ? [`Days before the first EMI month (${formatDay(dayNo(terms.disbursedOn))} to ${formatDay(dayNo(firstMonthStart))}): ${days} — interest ${formatINR(bpi)}${bp.kind === 'ADD_TO_FIRST_EMI' ? ' added to the first EMI' : bp.kind === 'DEDUCT_FROM_DISBURSAL' ? ' taken from the payout' : ' (not charged)'}`] : []),
    `Total interest ${formatINR(totalInterestPaise)}; the rounding difference is on the ${c.rounding.residualOn === 'LAST_INSTALMENT' ? 'last' : 'first'} instalment`,
  ];
  return {
    emiPaise: e, instalments, totalInterestPaise, netDisbursalPaise, lines,
    brokenPeriod: { from: terms.disbursedOn, to: firstMonthStart, days, interestPaise: bpi, how: bp.kind },
  };
}
