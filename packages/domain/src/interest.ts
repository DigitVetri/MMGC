// Owner: 3a track A (Interest engine). Pure, property-tested; replace the body, keep the signature.
import type { LoanEventLike } from './loan-balance';
import { notImplemented3a } from './not-implemented';
import { assertBookableSchemeConfig, type AnnualToDaily, type InterestBasis, type MonthlyToDaily, type StoredSchemeConfig } from './scheme-v2';

/**
 * What a breakdown line charges. MINIMUM_DAYS = the top-up to the minimum-days floor on an early closure.
 * ROUNDING = the difference between the rounded total and the sum of the other lines (PER_STATEMENT rounding), so the
 * lines always add up to the total; it is the only kind whose amount may be negative.
 */
export const ACCRUAL_LINE_KINDS = ['INTEREST', 'PENAL', 'MINIMUM_DAYS', 'ROUNDING'] as const;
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
  /** Whole months in this line (counted per monthCounting: CALENDAR_MONTH_THEN_DAILY / partMonthAsFull), else 0. */
  months: number;
  /**
   * The exact amount before any rounding, as a reduced rational in paise: "5901000" or "177030001/3".
   * ROUNDING lines: the exact sum of the other lines.
   */
  unroundedPaise: string;
  /**
   * PER_DAY / PER_BREAKDOWN_LINE: rounded per roundingMode + roundingTieBreak. PER_STATEMENT: the exact amount floored
   * to the paisa (display only — the ROUNDING line carries the rest). ROUNDING lines: the adjustment (may be < 0).
   */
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
  /** Exact interest + penal before any rounding (reduced rational in paise, as on the lines). */
  unroundedPaise: string;
  /**
   * The ROUNDING line's amount (0 when there is none, i.e. PER_DAY / PER_BREAKDOWN_LINE). Kept apart from interest and
   * penal so their buckets stay exact for allocation (3b).
   */
  roundingAdjustmentPaise: bigint;
  /**
   * principal + interest + penal + roundingAdjustment. Invariant (property-tested by A):
   * Σ breakdown.amountPaise = interestPaise + penalPaise + roundingAdjustmentPaise = totalPaise − principalPaise.
   */
  totalPaise: bigint;
  breakdown: AccrualLine[];
}

export interface AccrueOptions {
  /** True when computing a closure amount: applies the scheme's minimum-days floor. */
  closing?: boolean;
}

/**
 * Interest, penal and principal of a loan as of `asOf`, from its events and the pinned scheme version (spec §2.5).
 * Simple interest on outstanding principal; daily accrual per the chosen conversion; months per monthCounting; minimum
 * days on closure; grace before penal, penal from penalFrom, per basis; rounding per roundingMode + roundingTieBreak at
 * the roundingApplies granularity. OPENING_BALANCE loans accrue from the as-of date.
 * Takes the parsed StoredSchemeConfig (parseStoredSchemeConfig) and refuses a non-bookable version first
 * (SchemeNotBookableError — an upgraded v1 version whose rules were assumed). Throws LoanEventError for events it cannot
 * apply (e.g. 3b kinds before 3b).
 */
export function accrue(_events: readonly LoanEventLike[], scheme: StoredSchemeConfig, _asOf: string, _opts?: AccrueOptions): Accrual {
  assertBookableSchemeConfig(scheme);
  return notImplemented3a('A', 'accrue');
}
