// Owner: 3b engine (contracts part 2, branch s3b-engine) — the EMI scheme config and the REDUCING-balance schedule
// (MMGC 1.8). Contracts part 1 carries the engine's config schema and types verbatim, with buildEmiSchedule as a stub,
// so E and the DB guards build on the one shape; merging s3b-engine replaces this file with the engine's (which
// implements buildEmiSchedule). Every money rule MMGC has not decided (EMI day, late / bounce charge, foreclosure —
// answers 1.9, 1.10 TBC; broken-period interest; which instalment carries the rounding) is a required field with no
// default. Parse-on-read by loan type: emi-config.ts (parseStoredLoanSchemeConfig).
import { z } from 'zod';
import { ROUNDING_MODES } from './money';
import { ROUNDING_TIE_BREAKS } from './scheme-v2';
import { notImplemented3b } from './stage3b-stub';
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
  /** When the first EMI falls due: one month after the loan date, or the first EMI day at least `days` after it. */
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

export class EmiScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmiScheduleError';
  }
}

/**
 * The REDUCING-balance EMI schedule (MMGC 1.8). Implemented by the engine (s3b-engine `emi.ts`, property-tested:
 * Σ principal = the loan; Σ EMIs = principal + interest; the residual on config.rounding.residualOn).
 */
export function buildEmiSchedule(_terms: EmiTerms): EmiSchedule {
  return notImplemented3b('engine', 'buildEmiSchedule');
}
