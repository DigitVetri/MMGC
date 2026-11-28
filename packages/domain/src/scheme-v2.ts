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
 * CALENDAR_MONTH_THEN_DAILY = whole calendar months at the monthly rate + the remaining days at monthly ÷ days in that month.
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

/** Rounding is applied to each charge, or once to each statement / payment total. */
export const ROUNDING_SCOPES = ['PER_CHARGE', 'PER_STATEMENT'] as const;
export type RoundingScope = (typeof ROUNDING_SCOPES)[number];

/** Buckets a payment is allocated to, in the scheme's order (3b uses it). */
export const ALLOCATION_BUCKETS = ['INTEREST', 'PENAL', 'PRINCIPAL'] as const;
export type AllocationBucket = (typeof ALLOCATION_BUCKETS)[number];

export const TENURE_UNITS = ['DAYS', 'MONTHS'] as const;
export type TenureUnit = (typeof TENURE_UNITS)[number];

const bps = z.number().int().min(0).max(100_000);
const days = z.number().int().min(0).max(366);

export const interestDueCycleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('DAYS'), days: z.number().int().min(1).max(366) }).strict(),
  z.object({ kind: z.literal('CALENDAR_MONTH') }).strict(),
]);
export type InterestDueCycle = z.infer<typeof interestDueCycleSchema>;

const baseV2 = z
  .object({
    schemaVersion: z.literal(2),
    interestBasis: z.enum(INTEREST_BASES, 'Choose whether the rate is per month or per year'),
    rateBps: bps.refine((v) => v > 0, 'Interest rate must be more than 0'),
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
    /** Optional, off by default: a part month counts as a full month when it is at least thresholdDays long. */
    partMonthAsFull: z.object({ thresholdDays: z.number().int().min(1).max(31) }).strict().nullable().default(null),
    interestDueCycle: interestDueCycleSchema,
    roundingMode: z.enum(ROUNDING_MODES, 'Choose how amounts are rounded'),
    roundingAppliesTo: z.enum(ROUNDING_SCOPES, 'Choose where rounding applies'),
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
  } else {
    if (c.penalBasis !== null) issue('penalBasis', 'There is no penal rate, so leave this empty');
    if (c.penalStart !== null) issue('penalStart', 'There is no penal rate, so leave this empty');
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
  if (hasPenal) assumed.push('penalStart');
  assumed.push('interestDueCycle', 'roundingAppliesTo', 'allocationOrder');
  const config: SchemeConfigV2 = {
    schemaVersion: 2,
    interestBasis: monthly ? 'MONTHLY_RATE' : 'ANNUAL_RATE',
    rateBps: v1.rateBps,
    monthlyToDaily,
    annualToDaily,
    minimumDays: v1.minimumDays,
    graceDays: v1.graceDays,
    penalRateBps: v1.penalRateBps,
    penalBasis: hasPenal ? (v1.penalBasis === 'OUTSTANDING_PRINCIPAL' ? 'PRINCIPAL' : 'OVERDUE_INTEREST') : null,
    penalStart: hasPenal ? 'AFTER_INTEREST_DUE' : null,
    // v1 ROUND_UP = any part month is charged as a full month.
    partMonthAsFull: monthly && v1.partMonth === 'ROUND_UP' ? { thresholdDays: 1 } : null,
    interestDueCycle: { kind: 'CALENDAR_MONTH' },
    roundingMode: v1.rounding,
    roundingAppliesTo: 'PER_CHARGE',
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
    if (!r.success) throw new SchemeConfigError('This scheme version’s settings could not be read. Ask an MD to save the scheme again.');
    return { config: r.data, upgradedFrom: null, assumed: [] };
  }
  if (version === undefined) {
    const r = schemeConfigSchema.safeParse(raw);
    if (!r.success) throw new SchemeConfigError('This scheme version’s settings could not be read. Ask an MD to save the scheme again.');
    return { ...upgradeSchemeConfigV1(r.data), upgradedFrom: 1 };
  }
  throw new SchemeConfigError(`Scheme settings version ${String(version)} is not supported.`);
}

/** A loan may be booked under this version only when no v2 rule had to be assumed during the upgrade. */
export const isBookableSchemeConfig = (s: Pick<StoredSchemeConfig, 'assumed'>): boolean => s.assumed.length === 0;
