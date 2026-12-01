import { z } from 'zod';
import { ROUNDING_MODES } from './money';
import type { LoanType } from './org';
import { ROUNDING_TIE_BREAKS, SchemeConfigError, parseStoredSchemeConfig, type StoredSchemeConfig } from './scheme-v2';
import { paiseString, positivePaiseString } from './validators';

/**
 * Stage 3b: the scheme config of a non-gold EMI loan (unsecured / bike / car — PDF §7.8; spec §2.7). Stored in
 * scheme_versions.config with `schemaVersion: 3, kind: 'EMI'`. Every field is required with no default (the PDF states
 * none of these rules; MMGC answer 1.8 chose REDUCING, which the editor offers but never preselects; 1.9 / 1.10 are TBC).
 * Contracts writes the schema; track E implements the maths (buildEmiSchedule …, domain emi.ts).
 */

/** How the EMI is worked out. Answer 1.8: REDUCING balance. */
export const EMI_CALC_METHODS = ['FLAT', 'REDUCING'] as const;
export type EmiCalcMethod = (typeof EMI_CALC_METHODS)[number];

/** The period the rate is stated for (E-1: "rate per year · per month"). */
export const EMI_RATE_PERIODS = ['PER_ANNUM', 'PER_MONTH'] as const;
export type EmiRatePeriod = (typeof EMI_RATE_PERIODS)[number];

/** Which instalment takes the rounding residual (plan §5 conflict 8: never assumed to be the last). */
export const EMI_RESIDUAL_ON = ['LAST_INSTALMENT', 'FIRST_INSTALMENT'] as const;
export type EmiResidualOn = (typeof EMI_RESIDUAL_ON)[number];

/** Interest for the days before a fixed first EMI day. */
export const BROKEN_PERIOD_INTEREST_RULES = ['NONE', 'ADD_TO_FIRST_EMI', 'DEDUCT_FROM_DISBURSAL'] as const;
export type BrokenPeriodInterestRule = (typeof BROKEN_PERIOD_INTEREST_RULES)[number];

/** Interest charged on a foreclosure. */
export const FORECLOSURE_INTEREST_RULES = ['TO_FORECLOSURE_DATE', 'TO_NEXT_EMI_DATE', 'ALL_REMAINING_FLAT'] as const;
export type ForeclosureInterestRule = (typeof FORECLOSURE_INTEREST_RULES)[number];

/** Buckets an EMI payment is allocated to, in the scheme's order. */
export const EMI_ALLOCATION_BUCKETS = ['FEES', 'INTEREST', 'PRINCIPAL'] as const;
export type EmiAllocationBucket = (typeof EMI_ALLOCATION_BUCKETS)[number];

const bps = (max: number) => z.number().int('Use a whole number of basis points').min(0, 'Use 0 or more').max(max);
const graceDays = z.number().int('Use whole days').min(0, 'Use 0 or more').max(90, 'At most 90 days');

export const emiDaySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('SAME_DAY_AS_DISBURSAL') }).strict(),
  z.object({ kind: z.literal('FIXED_DAY_OF_MONTH'), day: z.number().int().min(1, 'A day from 1').max(28, 'to 28') }).strict(),
], 'Choose the EMI day');

export const firstEmiSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ONE_MONTH_AFTER') }).strict(),
  z.object({ kind: z.literal('NEXT_EMI_DAY_AFTER_MIN_GAP'), days: z.number().int().min(0).max(60) }).strict(),
], 'Choose when the first EMI falls due');

export const lateChargeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('NONE') }).strict(),
  z.object({ kind: z.literal('FIXED_PER_INSTALMENT'), paise: positivePaiseString, graceDays }).strict(),
  z.object({ kind: z.literal('PERCENT_PER_MONTH_ON_OVERDUE'), bps: bps(10_000).refine((v) => v > 0, 'More than 0'), graceDays }).strict(),
], 'Choose the late payment charge');

export const foreclosureChargeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('NONE') }).strict(),
  z.object({ kind: z.literal('PERCENT_OF_OUTSTANDING'), bps: bps(10_000).refine((v) => v > 0, 'More than 0') }).strict(),
  z.object({ kind: z.literal('FIXED'), paise: positivePaiseString }).strict(),
], 'Choose the foreclosure charge');

const baseEmi = z.object({
  schemaVersion: z.literal(3),
  kind: z.literal('EMI'),
  method: z.enum(EMI_CALC_METHODS, 'Choose flat or reducing balance'),
  ratePeriod: z.enum(EMI_RATE_PERIODS, 'Choose whether the rate is per year or per month'),
  rateBps: bps(100_000).refine((v) => v > 0, 'Interest rate must be more than 0'),
  tenureMonths: z.object({ min: z.number().int().min(1).max(360), max: z.number().int().min(1).max(360) }).strict(),
  emiDay: emiDaySchema,
  firstEmi: firstEmiSchema,
  brokenPeriodInterest: z.enum(BROKEN_PERIOD_INTEREST_RULES, 'Choose how interest before the first EMI is charged'),
  rounding: z.object({
    mode: z.enum(ROUNDING_MODES, 'Choose how amounts are rounded'),
    /** Required for PAISA / RUPEE; null for RUPEE_UP. */
    tieBreak: z.enum(ROUNDING_TIE_BREAKS, 'Choose what happens to an exact half').nullable(),
    residualOn: z.enum(EMI_RESIDUAL_ON, 'Choose which instalment takes the rounding difference'),
  }).strict(),
  lateCharge: lateChargeSchema,
  /** null = no bounce charge (only when cheques / NACH are used — E-4). */
  bounceChargePaise: positivePaiseString.nullable(),
  foreclosure: z.object({
    allowedAfterInstalments: z.number().int().min(0).max(360),
    charge: foreclosureChargeSchema,
    interest: z.enum(FORECLOSURE_INTEREST_RULES, 'Choose the interest charged on foreclosure'),
  }).strict(),
  allocationOrder: z.array(z.enum(EMI_ALLOCATION_BUCKETS)).length(3, 'Put fees, interest and principal in order')
    .refine((l) => new Set(l).size === 3, 'Use fees, interest and principal once each'),
  /** null = no limit. */
  minAmountPaise: paiseString.nullable(),
  maxAmountPaise: positivePaiseString,
}).strict();

export const emiSchemeConfigSchema = baseEmi.superRefine((c, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  if (c.tenureMonths.min > c.tenureMonths.max) issue(['tenureMonths', 'max'], 'The longest tenure must be at least the shortest');
  if (c.rounding.mode === 'RUPEE_UP') {
    if (c.rounding.tieBreak !== null) issue(['rounding', 'tieBreak'], 'Rounding up has no halves to break, so leave this empty');
  } else if (c.rounding.tieBreak === null) {
    issue(['rounding', 'tieBreak'], 'Choose what happens to an exact half when rounding');
  }
  if (c.emiDay.kind === 'SAME_DAY_AS_DISBURSAL' && c.brokenPeriodInterest !== 'NONE') {
    issue(['brokenPeriodInterest'], 'With the EMI on the disbursal day there is no broken period, so choose None');
  }
  if (c.emiDay.kind === 'SAME_DAY_AS_DISBURSAL' && c.firstEmi.kind !== 'ONE_MONTH_AFTER') {
    issue(['firstEmi'], 'With the EMI on the disbursal day the first EMI is one month after');
  }
  if (c.minAmountPaise !== null && BigInt(c.minAmountPaise) > BigInt(c.maxAmountPaise)) {
    issue(['maxAmountPaise'], 'The maximum amount must be at least the minimum');
  }
});
export type EmiSchemeConfig = z.output<typeof emiSchemeConfigSchema>;
export type EmiSchemeConfigInput = z.input<typeof emiSchemeConfigSchema>;

/** True for a stored config that claims to be an EMI config (schemaVersion 3, kind EMI). */
export const isEmiConfigShape = (raw: unknown): boolean =>
  typeof raw === 'object' && raw !== null && (raw as { schemaVersion?: unknown }).schemaVersion === 3 && (raw as { kind?: unknown }).kind === 'EMI';

/**
 * Parse-on-read of scheme_versions.config by the loan type it lends (next to parseStoredSchemeConfig):
 * - GOLD: v1 / v2 interest configs (parseStoredSchemeConfig); an EMI config is refused (gold accrues interest).
 * - UNSECURED / BIKE / CAR: an EMI config (v3); a v1 / v2 row (only `emiMethod`) reads as NOT_BOOKABLE until an MD
 *   saves the scheme again as an EMI config (DB trigger loans_native_scheme repeats it).
 */
export type StoredLoanSchemeConfig =
  | { kind: 'INTEREST'; stored: StoredSchemeConfig }
  | { kind: 'EMI'; config: EmiSchemeConfig }
  | { kind: 'NOT_BOOKABLE'; reason: 'NON_GOLD_NEEDS_EMI_CONFIG' };

export function parseStoredLoanSchemeConfig(raw: unknown, loanType: LoanType): StoredLoanSchemeConfig {
  if (loanType === 'GOLD') {
    if (isEmiConfigShape(raw)) throw new SchemeConfigError('A gold scheme cannot use EMI settings. Ask an MD to save the scheme with interest settings.');
    return { kind: 'INTEREST', stored: parseStoredSchemeConfig(raw) };
  }
  if (!isEmiConfigShape(raw)) return { kind: 'NOT_BOOKABLE', reason: 'NON_GOLD_NEEDS_EMI_CONFIG' };
  const r = emiSchemeConfigSchema.safeParse(raw);
  if (!r.success) throw new SchemeConfigError('This scheme version’s EMI settings could not be read. Ask an MD to save the scheme again.');
  return { kind: 'EMI', config: r.data };
}

/** Plain-English refusal for a non-gold scheme version saved before EMI settings existed. */
export const EMI_CONFIG_NEEDED_MESSAGE = 'This scheme was set up before EMI settings existed. Ask an MD to open the scheme and save its EMI settings before loans use it.';
