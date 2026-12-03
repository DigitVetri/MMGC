import { z } from 'zod';
import { ROUNDING_MODES } from './money';
import type { LoanType } from './org';
import { EMI_METHODS, schemeConfigSchema, type SchemeConfig } from './scheme';
import { paiseString, positivePaiseString } from './validators';

/**
 * Scheme config v2 (Stage 3a spec §2.1, D7). Stored in scheme_versions.config with `schemaVersion: 2`.
 * Old v1 configs (no schemaVersion) are upgraded on read by parseStoredSchemeConfig — never rewritten in place,
 * because loans pin the exact version they were booked under.
 *
 * Nothing about MMGC's interest rules is assumed: every money-changing choice is a required field with no default.
 * The only default is `partMonthAsFull: null` (off), which the spec sets explicitly.
 */

/** Is rateBps per month or per year? */
export const INTEREST_BASES = ['MONTHLY_RATE', 'ANNUAL_RATE'] as const;
export type InterestBasis = (typeof INTEREST_BASES)[number];

/**
 * How a monthly rate becomes a daily one (required for MONTHLY_RATE, no default):
 * DIV_30 = monthly ÷ 30 per day; ANNUAL_365 = monthly × 12 ÷ 365 per day;
 * CALENDAR_MONTH_THEN_DAILY = whole months (counted per `monthCounting`) at the monthly rate + the remaining days at
 * monthly ÷ the days in that month (the calendar month's days for CALENDAR_FROM_LOAN_DATE, 30 for BLOCKS_OF_30_DAYS).
 */
export const MONTHLY_TO_DAILY = ['DIV_30', 'ANNUAL_365', 'CALENDAR_MONTH_THEN_DAILY'] as const;
export type MonthlyToDaily = (typeof MONTHLY_TO_DAILY)[number];

/** How an annual rate becomes a daily one (required for ANNUAL_RATE): ÷ 365, or ÷ the days in that year (365/366). */
export const ANNUAL_TO_DAILY = ['DIV_365', 'DIV_DAYS_IN_YEAR'] as const;
export type AnnualToDaily = (typeof ANNUAL_TO_DAILY)[number];

/** What the penal rate is charged on. */
export const PENAL_BASES = ['PRINCIPAL', 'OVERDUE_INTEREST'] as const;
export type PenalBasis = (typeof PENAL_BASES)[number];

/** When penal starts (after the grace days): from an unpaid interest due date, or from the end of the tenure. */
export const PENAL_START_RULES = ['AFTER_INTEREST_DUE', 'AFTER_TENURE_END'] as const;
export type PenalStartRule = (typeof PENAL_START_RULES)[number];

/**
 * Once the grace days pass unpaid, which day penal is charged from (required with a penal rate, no default):
 * DUE_DATE = back to the due date itself (the grace days are charged too); GRACE_END = only from the day after the
 * grace days end.
 */
export const PENAL_FROM = ['DUE_DATE', 'GRACE_END'] as const;
export type PenalFrom = (typeof PENAL_FROM)[number];

/**
 * What "one month" of a loan is, wherever whole months are counted (see monthCountingApplies; required there, no
 * default): CALENDAR_FROM_LOAN_DATE = from the loan date to the same day of the next month (when that month has no such
 * day, its last day: 31 Jan → 28/29 Feb); BLOCKS_OF_30_DAYS = every 30 days from the loan date.
 */
export const MONTH_COUNTING_RULES = ['CALENDAR_FROM_LOAN_DATE', 'BLOCKS_OF_30_DAYS'] as const;
export type MonthCountingRule = (typeof MONTH_COUNTING_RULES)[number];

/**
 * Rounding granularity (required, no default): PER_DAY = each day's charge is rounded, then added up; PER_BREAKDOWN_LINE
 * = each breakdown line (one rate over one period) is rounded once; PER_STATEMENT = nothing is rounded until the
 * statement / payment total, which is rounded once (the breakdown then shows a ROUNDING line — see interest.ts).
 */
export const ROUNDING_SCOPES = ['PER_DAY', 'PER_BREAKDOWN_LINE', 'PER_STATEMENT'] as const;
export type RoundingScope = (typeof ROUNDING_SCOPES)[number];

/**
 * What happens to an exact half when rounding to the nearest paisa (PAISA) or rupee (RUPEE). Required for those modes,
 * no default; null for RUPEE_UP (always up, no tie). HALF_UP = away from zero; HALF_EVEN = to the even paisa / rupee.
 */
export const ROUNDING_TIE_BREAKS = ['HALF_UP', 'HALF_EVEN'] as const;
export type RoundingTieBreak = (typeof ROUNDING_TIE_BREAKS)[number];

/**
 * Which days a loan is charged for (required, no default): LOAN_DAY_CHARGED_ASOF_NOT = from the loan date up to the day
 * before the as-of / closing date (1 Jan → 31 Jan = 30 days; closed the same day = 0 days); BOTH_DAYS_CHARGED = the loan
 * date and the as-of date both count (1 Jan → 31 Jan = 31 days; closed the same day = 1 day).
 */
export const DAY_COUNT_RULES = ['LOAN_DAY_CHARGED_ASOF_NOT', 'BOTH_DAYS_CHARGED'] as const;
export type DayCountRule = (typeof DAY_COUNT_RULES)[number];

/**
 * How a part month counted as a full month is charged under a day-based conversion (DIV_30 / ANNUAL_365; required there,
 * no default): ONE_MONTH_AT_MONTHLY_RATE = the month costs exactly the monthly rate; EXTEND_TO_MONTH_END_DAYS = the days
 * to the month's end are charged at the daily rate (a 31-day month under ÷ 30 costs 31/30 of a month). Under
 * CALENDAR_MONTH_THEN_DAILY a whole month is the monthly rate already, so it stays empty.
 */
export const PART_MONTH_CHARGES = ['ONE_MONTH_AT_MONTHLY_RATE', 'EXTEND_TO_MONTH_END_DAYS'] as const;
export type PartMonthCharge = (typeof PART_MONTH_CHARGES)[number];

/** When a part month is counted as full (required with partMonthAsFull, no default): only on a closure, or on any settlement / statement. */
export const PART_MONTH_APPLIES_ON = ['CLOSING_ONLY', 'ANY_SETTLEMENT'] as const;
export type PartMonthAppliesOn = (typeof PART_MONTH_APPLIES_ON)[number];

/**
 * TBC with MMGC (money review I-2). A part month counted as ONE month at the monthly rate (partMonthCharge
 * ONE_MONTH_AT_MONTHLY_RATE — on any settlement, or only at closing) in which an earlier settlement already charged some
 * days by days (it fell before the threshold, or — under CLOSING_ONLY — every payment before the closing charges by
 * days). Scheme field `partMonthAfterByDays` (2 Dec: required whenever partMonthCharge is ONE_MONTH_AT_MONTHLY_RATE,
 * whatever partMonthAppliesOn says; no default — a version saved before it existed is not bookable until an MD saves it
 * again). The engine reads it from the scheme; a loan that hits the case without it is refused (EngineRuleRequiredError).
 * - MONTH_COSTS_ONE_MONTH: the month costs exactly one month at the monthly rate. Its remaining days share one month less
 *   what was already charged by days (never below zero). Example: ₹1,00,000 at 3%, ₹1,000 charged by days for 10 days,
 *   then the month counts as full: the rest costs ₹3,000 − ₹1,000 = ₹2,000.
 * - DAYS_KEPT_PLUS_MONTHLY_SHARE (as built on 1 Dec): the days already charged keep their by-days price; each remaining
 *   day costs the monthly rate ÷ the month's days (₹1,000 + 21/31 × ₹3,000 = ₹3,032.26 in a 31-day month; ₹2,928.57 in
 *   a 28-day one — paying early moves the price either way).
 */
export const PART_MONTH_AFTER_BY_DAYS_RULES = ['MONTH_COSTS_ONE_MONTH', 'DAYS_KEPT_PLUS_MONTHLY_SHARE'] as const;
export type PartMonthAfterByDaysRule = (typeof PART_MONTH_AFTER_BY_DAYS_RULES)[number];
const PART_MONTH_AFTER_BY_DAYS_MESSAGE = 'Choose how the rest of a part month is charged after some of its days were charged by days';

/**
 * Whether a scheme needs `partMonthAfterByDays` (I-2): a part month counted as ONE month at the monthly rate, on any
 * settlement or only at closing. The engine records days charged by days for every such scheme (interest-engine.ts,
 * "ONE_MONTH_AT_MONTHLY_RATE … prices a part month differently once it counts as full"): under CLOSING_ONLY each payment
 * before the closing charges its part month by days, and the closing then counts that month as one month. (2 Dec review
 * C1: the first cut asked for it only on ANY_SETTLEMENT, so a CLOSING_ONLY loan paid mid-month could never be closed.)
 */
export function needsPartMonthAfterByDays(c: Pick<z.output<typeof baseV2>, 'partMonthAsFull' | 'partMonthCharge'>): boolean {
  return c.partMonthAsFull !== null && c.partMonthCharge === 'ONE_MONTH_AT_MONTHLY_RATE';
}

/**
 * Dues at each calendar month end, for a loan not dated the 1st (required for CALENDAR_MONTH_END, no default): OWN_CYCLE =
 * the first part month falls due at its own month end (20 Jan loan: 12 days due 31 Jan); FOLD_INTO_NEXT = the first part
 * month is added to the next month (20 Jan loan: 20 Jan – 28 Feb due 28 Feb).
 */
export const FIRST_STUB_CYCLES = ['OWN_CYCLE', 'FOLD_INTO_NEXT'] as const;
export type FirstStubCycle = (typeof FIRST_STUB_CYCLES)[number];

/** Buckets a payment is allocated to, in the scheme's order (3b uses it). */
export const ALLOCATION_BUCKETS = ['INTEREST', 'PENAL', 'PRINCIPAL'] as const;
export type AllocationBucket = (typeof ALLOCATION_BUCKETS)[number];

export const TENURE_UNITS = ['DAYS', 'MONTHS'] as const;
export type TenureUnit = (typeof TENURE_UNITS)[number];

/**
 * When interest falls due: every N days from the loan date; MONTHLY_ON_LOAN_DAY = on the loan's day each month (same
 * month-end rule as CALENDAR_FROM_LOAN_DATE); CALENDAR_MONTH_END = on the last day of every calendar month.
 */
export const INTEREST_DUE_CYCLE_KINDS = ['DAYS', 'MONTHLY_ON_LOAN_DAY', 'CALENDAR_MONTH_END'] as const;
export type InterestDueCycleKind = (typeof INTEREST_DUE_CYCLE_KINDS)[number];

const bps = z.number().int().min(0).max(100_000);
const days = z.number().int().min(0).max(366);

export const interestDueCycleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('DAYS'), days: z.number().int().min(1).max(366) }).strict(),
  z.object({ kind: z.literal('MONTHLY_ON_LOAN_DAY') }).strict(),
  z.object({ kind: z.literal('CALENDAR_MONTH_END') }).strict(),
], 'Choose when interest falls due');
export type InterestDueCycle = z.infer<typeof interestDueCycleSchema>;

const baseV2 = z
  .object({
    schemaVersion: z.literal(2),
    interestBasis: z.enum(INTEREST_BASES, 'Choose whether the rate is per month or per year'),
    rateBps: bps.refine((v) => v > 0, 'Interest rate must be more than 0'),
    /** Required, no default: which days are charged (see DAY_COUNT_RULES). */
    dayCount: z.enum(DAY_COUNT_RULES, 'Choose which days are charged'),
    /** Required (no default) when interestBasis is MONTHLY_RATE; null otherwise. */
    monthlyToDaily: z.enum(MONTHLY_TO_DAILY, 'Choose how a monthly rate is turned into a daily rate').nullable(),
    /** Required when interestBasis is ANNUAL_RATE; null otherwise. */
    annualToDaily: z.enum(ANNUAL_TO_DAILY, 'Choose how a yearly rate is turned into a daily rate').nullable(),
    /** Minimum days of interest charged on an early closure. 0 = none. */
    minimumDays: days,
    /** Days after a due date before penal starts. */
    graceDays: days,
    /** Same period as rateBps (per month or per year). 0 = no penal. */
    penalRateBps: bps,
    penalBasis: z.enum(PENAL_BASES, 'Choose what penal is charged on').nullable(),
    penalStart: z.enum(PENAL_START_RULES, 'Choose when penal starts').nullable(),
    /** Required when penalRateBps > 0; null otherwise. */
    penalFrom: z.enum(PENAL_FROM, 'Choose which day penal is charged from').nullable(),
    /** Optional, off by default: a part month counts as a full month when it is at least thresholdDays long. */
    partMonthAsFull: z.object({ thresholdDays: z.number().int().min(1).max(31) }).strict().nullable().default(null),
    /** Required when partMonthAsFull is on with a day-based conversion (DIV_30 / ANNUAL_365); null otherwise. */
    partMonthCharge: z.enum(PART_MONTH_CHARGES, 'Choose how a part month counted as full is charged').nullable().default(null),
    /** Required when partMonthAsFull is on; null otherwise. */
    partMonthAppliesOn: z.enum(PART_MONTH_APPLIES_ON, 'Choose when a part month counts as full').nullable().default(null),
    /**
     * Money review I-2 (TBC with MMGC; 2 Dec): required, no default, when needsPartMonthAfterByDays(config) — enforced when
     * an MD saves (schemeConfigV2For); a stored version without it reads but is not bookable (missingSchemeRules). null
     * otherwise.
     */
    partMonthAfterByDays: z.enum(PART_MONTH_AFTER_BY_DAYS_RULES, PART_MONTH_AFTER_BY_DAYS_MESSAGE).nullable().default(null),
    /** Required exactly when monthCountingApplies(config); null otherwise. */
    monthCounting: z.enum(MONTH_COUNTING_RULES, 'Choose what one month of a loan is').nullable(),
    interestDueCycle: interestDueCycleSchema,
    /** Required when interestDueCycle is CALENDAR_MONTH_END; null otherwise. */
    firstStubCycle: z.enum(FIRST_STUB_CYCLES, 'Choose how the first part month falls due').nullable().default(null),
    roundingMode: z.enum(ROUNDING_MODES, 'Choose how amounts are rounded'),
    /** Required for PAISA and RUPEE (nearest); null for RUPEE_UP. */
    roundingTieBreak: z.enum(ROUNDING_TIE_BREAKS, 'Choose what happens to an exact half when rounding').nullable(),
    roundingApplies: z.enum(ROUNDING_SCOPES, 'Choose where rounding applies'),
    allocationOrder: z
      .array(z.enum(ALLOCATION_BUCKETS))
      .length(3, 'Put interest, penal and principal in order')
      .refine((l) => new Set(l).size === 3, 'Use interest, penal and principal once each'),
    /** Loan amount offered per gram of gold, by purity ("916" -> paise). Not the market gold rate. */
    loanPerGramPaise: z.record(z.string().regex(/^\d{3}$/, 'Purity must be 3 digits like 916'), positivePaiseString),
    maxLtvBps: bps.max(10_000).nullable(),
    tenure: z.object({ unit: z.enum(TENURE_UNITS), count: z.number().int().min(1).max(3660) }).strict(),
    /** null = no limit. */
    minAmountPaise: paiseString.nullable(),
    maxAmountPaise: positivePaiseString.nullable(),
    emiMethod: z.enum(EMI_METHODS).nullable(),
  })
  .strict();

/**
 * Where whole months are counted, so `monthCounting` is required (and only there):
 * 1. monthlyToDaily = CALENDAR_MONTH_THEN_DAILY (whole months at the monthly rate);
 * 2. partMonthAsFull is on (what a part month is depends on where a month ends);
 * 3. tenure.unit = MONTHS (the tenure end date — penal AFTER_TENURE_END and overdue status use it);
 * 4. interestDueCycle = MONTHLY_ON_LOAN_DAY (must then be CALENDAR_FROM_LOAN_DATE; 30-day blocks are the DAYS 30 cycle).
 * DIV_30 / ANNUAL_365 / annual conversions, a DAYS tenure, DAYS and CALENDAR_MONTH_END due cycles never count months.
 */
export function monthCountingApplies(
  c: Pick<z.output<typeof baseV2>, 'monthlyToDaily' | 'partMonthAsFull' | 'tenure' | 'interestDueCycle'>,
): boolean {
  return c.monthlyToDaily === 'CALENDAR_MONTH_THEN_DAILY' || c.partMonthAsFull !== null || c.tenure.unit === 'MONTHS'
    || c.interestDueCycle.kind === 'MONTHLY_ON_LOAN_DAY';
}

function v2Rules(c: z.output<typeof baseV2>, ctx: z.RefinementCtx): void {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (c.interestBasis === 'MONTHLY_RATE') {
    if (c.monthlyToDaily === null) issue('monthlyToDaily', 'Choose how a monthly rate is turned into a daily rate');
    if (c.annualToDaily !== null) issue('annualToDaily', 'A monthly rate does not use a yearly day count');
  } else {
    if (c.annualToDaily === null) issue('annualToDaily', 'Choose how a yearly rate is turned into a daily rate');
    if (c.monthlyToDaily !== null) issue('monthlyToDaily', 'A yearly rate does not use a monthly conversion');
    if (c.partMonthAsFull !== null) issue('partMonthAsFull', 'Part months apply only to monthly rates');
  }
  if (c.penalRateBps > 0) {
    if (c.penalBasis === null) issue('penalBasis', 'Choose what penal is charged on');
    if (c.penalStart === null) issue('penalStart', 'Choose when penal starts');
    if (c.penalFrom === null) issue('penalFrom', 'Choose which day penal is charged from');
  } else {
    if (c.penalBasis !== null) issue('penalBasis', 'There is no penal rate, so leave this empty');
    if (c.penalStart !== null) issue('penalStart', 'There is no penal rate, so leave this empty');
    if (c.penalFrom !== null) issue('penalFrom', 'There is no penal rate, so leave this empty');
  }
  if (c.partMonthAsFull !== null) {
    if (c.partMonthAppliesOn === null) issue('partMonthAppliesOn', 'Choose when a part month counts as full');
    const dayBased = c.monthlyToDaily !== 'CALENDAR_MONTH_THEN_DAILY';
    if (dayBased && c.partMonthCharge === null) issue('partMonthCharge', 'Choose how a part month counted as full is charged');
    if (!dayBased && c.partMonthCharge !== null) issue('partMonthCharge', 'Whole calendar months already cost the monthly rate, so leave this empty');
  } else {
    if (c.partMonthAppliesOn !== null) issue('partMonthAppliesOn', 'Part months are not counted as full, so leave this empty');
    if (c.partMonthCharge !== null) issue('partMonthCharge', 'Part months are not counted as full, so leave this empty');
  }
  // I-2: required only where it applies — that check is at save time (schemeConfigV2For), so versions saved before
  // 2 Dec still read; here only "leave it empty" where it never applies.
  if (!needsPartMonthAfterByDays(c) && c.partMonthAfterByDays !== null) {
    issue('partMonthAfterByDays', 'This scheme does not charge a part month as exactly one month at the monthly rate, so leave this empty');
  }
  if (c.interestDueCycle.kind === 'CALENDAR_MONTH_END') {
    if (c.firstStubCycle === null) issue('firstStubCycle', 'Choose how the first part month falls due');
  } else if (c.firstStubCycle !== null) {
    issue('firstStubCycle', 'Only dues at each month end have a first part month, so leave this empty');
  }
  if (monthCountingApplies(c)) {
    if (c.monthCounting === null) issue('monthCounting', 'Choose what one month of a loan is');
    else if (c.interestDueCycle.kind === 'MONTHLY_ON_LOAN_DAY' && c.monthCounting !== 'CALENDAR_FROM_LOAN_DATE') {
      issue('interestDueCycle', 'Interest due on the loan day each month counts calendar months; for every 30 days choose a cycle of 30 days');
    }
  } else if (c.monthCounting !== null) {
    issue('monthCounting', 'This scheme never counts whole months, so leave this empty');
  }
  if (c.roundingMode === 'RUPEE_UP') {
    if (c.roundingTieBreak !== null) issue('roundingTieBreak', 'Rounding up has no halves to break, so leave this empty');
  } else if (c.roundingTieBreak === null) {
    issue('roundingTieBreak', 'Choose what happens to an exact half when rounding');
  }
  if (c.minAmountPaise !== null && c.maxAmountPaise !== null && BigInt(c.minAmountPaise) > BigInt(c.maxAmountPaise)) {
    issue('maxAmountPaise', 'The maximum amount must be at least the minimum');
  }
}

export const schemeConfigV2Schema = baseV2.superRefine(v2Rules);
export type SchemeConfigV2 = z.output<typeof schemeConfigV2Schema>;
/** The editor's input shape (partMonthAsFull may be left out). */
export type SchemeConfigV2Input = z.input<typeof schemeConfigV2Schema>;

/** v2 plus the rules that depend on the loan type (same as v1's schemeConfigFor). */
export function schemeConfigV2For(loanType: LoanType) {
  return schemeConfigV2Schema.superRefine((c, ctx) => {
    for (const field of missingSchemeRules(c)) ctx.addIssue({ code: 'custom', path: [field], message: PART_MONTH_AFTER_BY_DAYS_MESSAGE });
    if (loanType === 'GOLD') {
      if (Object.keys(c.loanPerGramPaise).length === 0) {
        ctx.addIssue({ code: 'custom', path: ['loanPerGramPaise'], message: 'Add a loan amount per gram for at least one purity' });
      }
      if (c.maxLtvBps === null || c.maxLtvBps === 0) {
        ctx.addIssue({ code: 'custom', path: ['maxLtvBps'], message: 'Set the maximum loan-to-value for gold' });
      }
    } else if (c.emiMethod === null) {
      ctx.addIssue({ code: 'custom', path: ['emiMethod'], message: 'Choose how the EMI is calculated' });
    }
  });
}

/** A v2 field name (for the `assumed` list). */
export type SchemeConfigV2Field = keyof SchemeConfigV2;

export interface UpgradedSchemeConfig {
  config: SchemeConfigV2;
  /**
   * v2 fields the v1 config never captured (or captured ambiguously), filled with the closest reading of v1.
   * Non-empty = the scheme version must be re-saved by an MD before a loan is booked under it (isBookableSchemeConfig).
   */
  assumed: SchemeConfigV2Field[];
}

/** Upgrades a valid v1 config to v2 (pure; does not touch the stored row). */
export function upgradeSchemeConfigV1(v1: SchemeConfig): UpgradedSchemeConfig {
  const assumed: SchemeConfigV2Field[] = [];
  const monthly = v1.interestMethod === 'MONTHLY';
  let monthlyToDaily: MonthlyToDaily | null = null;
  let annualToDaily: AnnualToDaily | null = null;
  if (monthly) {
    // DAYS_30 month counting is exactly "monthly ÷ 30 per day"; CALENDAR months are read as whole calendar months
    // then the remaining days — an interpretation, so it is listed.
    monthlyToDaily = v1.monthCounting === 'DAYS_30' ? 'DIV_30' : 'CALENDAR_MONTH_THEN_DAILY';
    if (v1.monthCounting === 'CALENDAR') assumed.push('monthlyToDaily');
  } else {
    annualToDaily = 'DIV_365';
    assumed.push('annualToDaily');
  }
  const hasPenal = v1.penalRateBps > 0;
  if (hasPenal) assumed.push('penalStart', 'penalFrom');
  // v1 always has a tenure in months, so v2 always needs month counting. v1's DAYS_30 / CALENDAR said how interest
  // months are counted, not the tenure end or the month-end rule, so the reading is listed either way.
  const thirtyDay = v1.monthCounting === 'DAYS_30';
  assumed.push('monthCounting', 'interestDueCycle');
  // v1 never said which days count; v1's engine charged the loan day and not the as-of day.
  assumed.push('dayCount');
  const partMonth = monthly && v1.partMonth === 'ROUND_UP';
  // A v1 round-up part month: when it applies was never said; under ÷ 30 how the month is charged neither.
  if (partMonth) {
    assumed.push('partMonthAppliesOn');
    if (monthlyToDaily !== 'CALENDAR_MONTH_THEN_DAILY') assumed.push('partMonthCharge');
  }
  const nearest = v1.rounding !== 'RUPEE_UP';
  // v1 rounded half-up (divRound); MMGC never chose that, so it is listed.
  if (nearest) assumed.push('roundingTieBreak');
  assumed.push('roundingApplies', 'allocationOrder');
  const config: SchemeConfigV2 = {
    schemaVersion: 2,
    interestBasis: monthly ? 'MONTHLY_RATE' : 'ANNUAL_RATE',
    rateBps: v1.rateBps,
    dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT',
    monthlyToDaily,
    annualToDaily,
    minimumDays: v1.minimumDays,
    graceDays: v1.graceDays,
    penalRateBps: v1.penalRateBps,
    penalBasis: hasPenal ? (v1.penalBasis === 'OUTSTANDING_PRINCIPAL' ? 'PRINCIPAL' : 'OVERDUE_INTEREST') : null,
    penalStart: hasPenal ? 'AFTER_INTEREST_DUE' : null,
    penalFrom: hasPenal ? 'GRACE_END' : null,
    // v1 ROUND_UP = any part month is charged as a full month.
    partMonthAsFull: partMonth ? { thresholdDays: 1 } : null,
    partMonthCharge: partMonth && monthlyToDaily !== 'CALENDAR_MONTH_THEN_DAILY' ? 'EXTEND_TO_MONTH_END_DAYS' : null,
    partMonthAppliesOn: partMonth ? 'ANY_SETTLEMENT' : null,
    // v1 never charged a part month as ONE month at the monthly rate, so I-2 never applies to an upgraded row.
    partMonthAfterByDays: null,
    monthCounting: thirtyDay ? 'BLOCKS_OF_30_DAYS' : 'CALENDAR_FROM_LOAN_DATE',
    interestDueCycle: thirtyDay ? { kind: 'DAYS', days: 30 } : { kind: 'MONTHLY_ON_LOAN_DAY' },
    firstStubCycle: null,
    roundingMode: v1.rounding,
    roundingTieBreak: nearest ? 'HALF_UP' : null,
    roundingApplies: 'PER_BREAKDOWN_LINE',
    allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
    loanPerGramPaise: { ...v1.loanPerGramPaise },
    maxLtvBps: v1.maxLtvBps,
    tenure: { unit: 'MONTHS', count: v1.tenureMonths },
    minAmountPaise: null,
    maxAmountPaise: null,
    emiMethod: v1.emiMethod,
  };
  // Order the list like the v2 fields, so it reads predictably.
  const order = Object.keys(config) as SchemeConfigV2Field[];
  assumed.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return { config, assumed };
}

export class SchemeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchemeConfigError';
  }
}

export interface StoredSchemeConfig extends UpgradedSchemeConfig {
  /** 1 when the stored row is a v1 config upgraded on read; null when it is already v2. */
  upgradedFrom: 1 | null;
}

/** Parse-on-read for scheme_versions.config: v2 as is, v1 (no schemaVersion) upgraded. Throws SchemeConfigError otherwise. */
export function parseStoredSchemeConfig(raw: unknown): StoredSchemeConfig {
  if (typeof raw !== 'object' || raw === null) throw new SchemeConfigError('This scheme version has no readable settings.');
  const version = (raw as { schemaVersion?: unknown }).schemaVersion;
  if (version === 2) {
    const r = schemeConfigV2Schema.safeParse(raw);
    if (r.success) return { config: r.data, upgradedFrom: null, assumed: [] };
    const early = readEarlyV2(raw as Record<string, unknown>);
    if (early) return early;
    throw new SchemeConfigError('This scheme version’s settings could not be read. Ask an MD to save the scheme again.');
  }
  if (version === undefined) {
    const r = schemeConfigSchema.safeParse(raw);
    if (!r.success) throw new SchemeConfigError('This scheme version’s settings could not be read. Ask an MD to save the scheme again.');
    return { ...upgradeSchemeConfigV1(r.data), upgradedFrom: 1 };
  }
  throw new SchemeConfigError(`Scheme settings version ${String(version)} is not supported.`);
}

/**
 * A v2 row saved before dayCount / partMonthCharge / partMonthAppliesOn / firstStubCycle existed (3a review fixes): filled
 * with the reading the engine used then and listed as assumed, so it reads but is not bookable until an MD saves it again.
 */
function readEarlyV2(raw: Record<string, unknown>): StoredSchemeConfig | null {
  const filled: Record<string, unknown> = { ...raw };
  const assumed: SchemeConfigV2Field[] = [];
  if (!('dayCount' in raw)) { filled.dayCount = 'LOAN_DAY_CHARGED_ASOF_NOT'; assumed.push('dayCount'); }
  const pm = raw.partMonthAsFull !== null && raw.partMonthAsFull !== undefined;
  if (pm && !('partMonthCharge' in raw) && raw.monthlyToDaily !== 'CALENDAR_MONTH_THEN_DAILY') {
    filled.partMonthCharge = 'EXTEND_TO_MONTH_END_DAYS'; assumed.push('partMonthCharge');
  }
  if (pm && !('partMonthAppliesOn' in raw)) { filled.partMonthAppliesOn = 'ANY_SETTLEMENT'; assumed.push('partMonthAppliesOn'); }
  const due = raw.interestDueCycle as { kind?: unknown } | undefined;
  if (due?.kind === 'CALENDAR_MONTH_END' && !('firstStubCycle' in raw)) { filled.firstStubCycle = 'OWN_CYCLE'; assumed.push('firstStubCycle'); }
  if (assumed.length === 0) return null;
  const r = schemeConfigV2Schema.safeParse(filled);
  return r.success ? { config: r.data, upgradedFrom: null, assumed } : null;
}

/**
 * Rules this version must hold and does not (money review, 2 Dec: rules added after it was saved, required with no
 * default where they apply): today only `partMonthAfterByDays` (I-2). Nothing is filled in for them — the version reads,
 * loans under it keep their figures until they need the rule (the engine then refuses: EngineRuleRequiredError), and no
 * new loan is booked or imported loan assigned under it until an MD saves the scheme again.
 */
export function missingSchemeRules(c: SchemeConfigV2): SchemeConfigV2Field[] {
  return needsPartMonthAfterByDays(c) && c.partMonthAfterByDays === null ? ['partMonthAfterByDays'] : [];
}

/**
 * A loan may be booked (or an imported loan assigned) under this version only when no v2 rule had to be assumed during
 * the upgrade and no required rule is missing.
 */
export const isBookableSchemeConfig = (s: Pick<StoredSchemeConfig, 'assumed' | 'config'>): boolean =>
  s.assumed.length === 0 && missingSchemeRules(s.config).length === 0;

/** A scheme version whose rules were partly assumed (v1 upgraded on read and not yet re-saved by an MD) or are missing. */
export class SchemeNotBookableError extends SchemeConfigError {
  constructor(public readonly assumed: readonly SchemeConfigV2Field[], public readonly missing: readonly SchemeConfigV2Field[] = []) {
    super(assumed.length > 0
      ? 'This scheme version was set up before the full interest rules existed. Ask an MD to open the scheme and save it again before loans use it.'
      : 'This scheme version is missing a rule MMGC still has to confirm (how the rest of a part month is charged after some of its days were charged by days). Ask an MD to open the scheme, choose it and save it again before new loans use it.');
    this.name = 'SchemeNotBookableError';
  }
}

/**
 * The config of a bookable version, or SchemeNotBookableError. Booking, the loan agreement and the imported-scheme
 * assignment go through this — never a raw `config` of an upgraded v1 row.
 */
export function assertBookableSchemeConfig(s: Pick<StoredSchemeConfig, 'assumed' | 'config'>): SchemeConfigV2 {
  const missing = missingSchemeRules(s.config);
  if (s.assumed.length > 0 || missing.length > 0) throw new SchemeNotBookableError(s.assumed, missing);
  return s.config;
}

/**
 * The config the engine charges an existing loan under: refused (SchemeNotBookableError) when a rule had to be assumed
 * (3a). A rule missing since 2 Dec (missingSchemeRules) does not stop a loan that never needs it: the engine refuses
 * exactly the loans that do (EngineRuleRequiredError), instead of every loan under the version.
 */
export function schemeConfigForAccrual(s: Pick<StoredSchemeConfig, 'assumed' | 'config'>): SchemeConfigV2 {
  if (!isChargeableSchemeConfig(s)) throw new SchemeNotBookableError(s.assumed);
  return s.config;
}

/** Whether loans already under this version can be charged (schemeConfigForAccrual would not refuse it). */
export const isChargeableSchemeConfig = (s: Pick<StoredSchemeConfig, 'assumed'>): boolean => s.assumed.length === 0;
