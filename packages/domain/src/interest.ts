// Owner: 3a track A (Interest engine). Pure, property-tested; replace the body, keep the signature.
import type { LoanEventLike } from './loan-balance';
import { notImplemented3a } from './not-implemented';
import type { AnnualToDaily, InterestBasis, MonthlyToDaily, SchemeConfigV2 } from './scheme-v2';

/** What a breakdown line charges. MINIMUM_DAYS = the top-up to the minimum-days floor on an early closure. */
export const ACCRUAL_LINE_KINDS = ['INTEREST', 'PENAL', 'MINIMUM_DAYS'] as const;
export type AccrualLineKind = (typeof ACCRUAL_LINE_KINDS)[number];

/** One period of the breakdown ("explain every number"). Dates are YYYY-MM-DD; `to` is exclusive. */
export interface AccrualLine {
  kind: AccrualLineKind;
  from: string;
  to: string;
  days: number;
  /** The base the rate was applied to (outstanding principal, or overdue interest for penal on OVERDUE_INTEREST). */
  basePaise: bigint;
  rateBps: number;
  basis: InterestBasis;
  conversion: MonthlyToDaily | AnnualToDaily;
  /** Whole calendar months in this line (CALENDAR_MONTH_THEN_DAILY / partMonthAsFull), else 0. */
  months: number;
  /** After rounding per the scheme (roundingMode × roundingAppliesTo). */
  amountPaise: bigint;
  /** Plain-English formula with the numbers, e.g. "₹2,81,000 × 3% × 7 months = ₹59,010". */
  formula: string;
}

export interface Accrual {
  /** As of `asOf` (YYYY-MM-DD). */
  asOf: string;
  principalPaise: bigint;
  /** Interest accrued and not yet paid. */
  interestPaise: bigint;
  penalPaise: bigint;
  totalPaise: bigint;
  breakdown: AccrualLine[];
}

export interface AccrueOptions {
  /** True when computing a closure amount: applies the scheme's minimum-days floor. */
  closing?: boolean;
}

/**
 * Interest, penal and principal of a loan as of `asOf`, from its events and the pinned scheme version (spec §2.5).
 * Simple interest on outstanding principal; daily accrual per the chosen conversion; minimum days on closure; grace
 * before penal; penal per basis; rounding per mode and scope. OPENING_BALANCE loans accrue from the as-of date.
 * Throws LoanEventError for events it cannot apply (e.g. 3b kinds before 3b).
 */
export function accrue(_events: readonly LoanEventLike[], _config: SchemeConfigV2, _asOf: string, _opts?: AccrueOptions): Accrual {
  return notImplemented3a('A', 'accrue');
}
