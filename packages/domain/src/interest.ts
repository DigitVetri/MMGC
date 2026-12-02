// Owner: 3a track A (Interest engine); extended by the 3b engine (servicing events). Pure, property-tested.
import { isIsoDate } from './dates';
export { tenureEndDate } from './interest-math';
import type { LoanEventLike } from './loan-balance';
import type { PartMonthAfterByDaysRule } from './servicing-events';
import { schemeConfigForAccrual, type AnnualToDaily, type InterestBasis, type MonthlyToDaily, type StoredSchemeConfig } from './scheme-v2';
import { servicingComputation } from './servicing-timeline';

export { allocatePayment, type AllocationDues, type PaymentAllocation } from './interest-allocation';

/**
 * What a breakdown line charges. MINIMUM_DAYS = the top-up to the minimum-days floor on an early closure.
 * ROUNDING = the difference between the rounded total and the sum of the other lines (PER_STATEMENT rounding), so the
 * lines always add up to the total; it is the only kind whose amount may be negative.
 */
export const ACCRUAL_LINE_KINDS = ['INTEREST', 'PENAL', 'MINIMUM_DAYS', 'ROUNDING'] as const;
/**
 * 3b lines (amount < 0 = settled; ADJUSTMENT may be > 0 = interest added by a correction): PAYMENT = a counter payment's
 * interest + penal; ADJUSTMENT = a credit applied / a correction; TOP_UP_DEDUCTION = interest and penal taken from a
 * top-up (MMGC 1.3). Kept apart from ACCRUAL_LINE_KINDS until the web adds their `interest.kinds.*` messages (the
 * messages test iterates ACCRUAL_LINE_KINDS); ALL_ACCRUAL_LINE_KINDS lists both.
 */
export const SERVICING_LINE_KINDS = ['PAYMENT', 'ADJUSTMENT', 'TOP_UP_DEDUCTION'] as const;
export const ALL_ACCRUAL_LINE_KINDS = [...ACCRUAL_LINE_KINDS, ...SERVICING_LINE_KINDS] as const;
export type AccrualLineKind = (typeof ALL_ACCRUAL_LINE_KINDS)[number];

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
   * The ROUNDING line's amount (0 when there is none, i.e. PER_DAY / PER_BREAKDOWN_LINE). Already counted in
   * interestPaise (controller decision, 3a review): shown for explanation only, never added again.
   */
  roundingAdjustmentPaise: bigint;
  /**
   * principal + interest + penal, exactly. Invariant (property-tested):
   * Σ breakdown.amountPaise = interestPaise + penalPaise = totalPaise − principalPaise (the ROUNDING line is in the sum
   * and in interestPaise; on a tiny loan rounded below its interest, the rest comes off penalPaise; 3b settlement lines
   * are negative, so the sum is what is still due).
   */
  totalPaise: bigint;
  breakdown: AccrualLine[];
}

/**
 * Where an imported (OPENING_BALANCE) loan counts its loan months, due dates and tenure from — chosen with the scheme
 * assigned to it (no default): AS_OF_DATE = the import's as-of date (the minimum-days floor is then not applied, as the
 * real start is unknown); ORIGINAL_LOAN_DATE = loans.loan_date (when the import captured it; minimum days count from it).
 * Interest accrues from the day after the as-of date: the imported pending interest includes the as-of day (MMGC 5.1,
 * 1 Dec 2026; before that the engine started on the as-of date).
 */
export const OPENING_ANCHORS = ['AS_OF_DATE', 'ORIGINAL_LOAN_DATE'] as const;
export type OpeningAnchorKind = (typeof OPENING_ANCHORS)[number];
export type OpeningAnchor = { kind: 'AS_OF_DATE' } | { kind: 'ORIGINAL_LOAN_DATE'; loanDate: string };

export interface AccrueOptions {
  /** True when computing a closure amount: applies the minimum-days floor (and CLOSING_ONLY part months). */
  closing?: boolean;
  /** Required for an imported (OPENING_BALANCE) loan, from its scheme assignment; ignored for native loans. */
  openingAnchor?: OpeningAnchor;
  /**
   * Money review I-2 (TBC with MMGC): how a part month counted as one month at the monthly rate is priced after an
   * earlier settlement charged some of its days by days. Since 2 Dec the scheme field `partMonthAfterByDays` holds it and
   * wins; this option only stands in for a version saved before the field existed (engine tests) — services never pass
   * it. No default: when a loan needs it and neither gives it, the engine throws EngineRuleRequiredError.
   */
  partMonthAfterByDays?: PartMonthAfterByDaysRule;
}

/**
 * Interest, penal and principal of a loan as of `asOf`, from its events and the pinned scheme version (spec §2.5), less
 * what servicing events settled (3b). Simple interest on outstanding principal; daily accrual per the chosen conversion;
 * months per monthCounting; minimum days on closure; grace before penal, penal from penalFrom, per basis; rounding per
 * roundingMode + roundingTieBreak at the roundingApplies granularity; days per dayCount; part months per
 * partMonthAsFull / partMonthCharge / partMonthAppliesOn; dues per interestDueCycle / firstStubCycle.
 * OPENING_BALANCE loans: their pending interest includes the import day, so interest starts the next day (MMGC 5.1);
 * months / dues / tenure count per opts.openingAnchor (required for them).
 * Servicing (3b): PAYMENT / ADJUSTMENT_IN settle per their recorded split (interest dues oldest first); TOP_UP adds
 * principal from its date after settling the dues taken from it; ADJUSTMENT_OUT adds principal / interest; RENEWAL OUT
 * carries the principal out, RENEWAL IN starts a renewed loan; CLOSURE ends accrual (closing rules per its payload);
 * REVERSAL leaves the reversed event out entirely (re-derived, never patched); PART_RELEASE moves no money.
 * Takes the parsed StoredSchemeConfig (parseStoredSchemeConfig) and refuses a non-bookable version first
 * (SchemeNotBookableError). Throws LoanEventError for events it cannot apply (FEE_CHARGE on a gold loan, a bad payload,
 * an event after the closure, more settled than owed …).
 */
export function accrue(events: readonly LoanEventLike[], scheme: StoredSchemeConfig, asOf: string, opts?: AccrueOptions): Accrual {
  const config = schemeConfigForAccrual(scheme);
  if (!isIsoDate(asOf)) throw new RangeError(`Not a date: ${asOf}`);
  const r = servicingComputation(events, config, asOf, opts);
  if (!r) {
    return {
      asOf, principalPaise: 0n, interestPaise: 0n, penalPaise: 0n, unroundedPaise: '0', roundingAdjustmentPaise: 0n, totalPaise: 0n,
      breakdown: [],
    };
  }
  return r.accrual;
}

// ---------- servicing detail (3b) ----------

/** OPENING_INTEREST: an imported loan's pending interest · ADDED_INTEREST: added by a correction · INTEREST: one due cycle · MINIMUM_DAYS: the closing floor. */
export const DUE_ITEM_KINDS = ['OPENING_INTEREST', 'ADDED_INTEREST', 'INTEREST', 'MINIMUM_DAYS'] as const;
export type DueItemKind = (typeof DUE_ITEM_KINDS)[number];
/** OVERDUE = an interest cycle still unpaid after its grace days. */
export const DUE_ITEM_STATUSES = ['PAID', 'NOT_YET_DUE', 'DUE', 'OVERDUE'] as const;
export type DueItemStatus = (typeof DUE_ITEM_STATUSES)[number];

/**
 * One interest due, settled oldest first. A schedule view: under PER_STATEMENT the amounts are the exact interest
 * rounded cumulatively, so they need not add up to the statement's interest (which also carries the rounding of penal).
 */
export interface DueItem {
  kind: DueItemKind;
  /** The period charged [from, to). */
  from: string;
  to: string;
  /** null: the open cycle, due beyond the horizon. */
  dueDate: string | null;
  amountPaise: bigint;
  paidPaise: bigint;
  unpaidPaise: bigint;
  status: DueItemStatus;
  /** The date of the settlement that completed it. */
  paidOn: string | null;
}

/** A time an interest due (or the loan at its tenure end) stayed unpaid after its grace days. */
export interface OverdueEpisode {
  kind: 'INTEREST' | 'MATURITY';
  dueDate: string;
  /** The first day it counted as overdue (the day after the grace days). */
  overdueFrom: string;
  /** The date it was settled (paid; for MATURITY: repaid in full, or the tenure restarted by a top-up); null while unpaid. */
  settledOn: string | null;
}

export interface ServicingDetail {
  /** The first day the loan exists: the disbursal / renewal date, or an imported loan's import date. */
  openedOn: string;
  /** The date the figures are worked out at: the as-of date, or the closure date when the loan closed on or before it. */
  computedAt: string;
  closedOn: string | null;
  /** Closing rules applied (a closing quote, or a closure that follows them). */
  closing: boolean;
  interestChargedPaise: bigint;
  penalChargedPaise: bigint;
  interestPaidPaise: bigint;
  penalPaidPaise: bigint;
  principalRepaidPaise: bigint;
  items: DueItem[];
  overdue: OverdueEpisode[];
  /** The tenure end now in effect (a top-up may restart it). */
  maturity: string;
}

export interface ServicingComputation {
  accrual: Accrual;
  detail: ServicingDetail;
}
