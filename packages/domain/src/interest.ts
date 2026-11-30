// Owner: 3a track A (Interest engine). Pure, property-tested; replace the body, keep the signature.
import { isIsoDate } from './dates';
import { computeAccrual, type AccrualTimeline } from './interest-engine';
export { tenureEndDate } from './interest-math';
import { LoanEventError, openingBalancePayloadSchema, type LoanEventLike } from './loan-balance';
import { assertBookableSchemeConfig, type AnnualToDaily, type InterestBasis, type MonthlyToDaily, type StoredSchemeConfig } from './scheme-v2';

export { allocatePayment, type AllocationDues, type PaymentAllocation } from './interest-allocation';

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
   * The ROUNDING line's amount (0 when there is none, i.e. PER_DAY / PER_BREAKDOWN_LINE). Already counted in
   * interestPaise (controller decision, 3a review): shown for explanation only, never added again.
   */
  roundingAdjustmentPaise: bigint;
  /**
   * principal + interest + penal, exactly. Invariant (property-tested by A):
   * Σ breakdown.amountPaise = interestPaise + penalPaise = totalPaise − principalPaise (the ROUNDING line is in the sum
   * and in interestPaise; on a tiny loan rounded below its interest, the rest comes off penalPaise).
   */
  totalPaise: bigint;
  breakdown: AccrualLine[];
}

/**
 * Where an imported (OPENING_BALANCE) loan counts its loan months, due dates and tenure from — chosen with the scheme
 * assigned to it (no default): AS_OF_DATE = the import's as-of date (the minimum-days floor is then not applied, as the
 * real start is unknown); ORIGINAL_LOAN_DATE = loans.loan_date (when the import captured it; minimum days count from it).
 * Interest always accrues from the as-of date; earlier interest is the imported pending interest.
 */
export const OPENING_ANCHORS = ['AS_OF_DATE', 'ORIGINAL_LOAN_DATE'] as const;
export type OpeningAnchorKind = (typeof OPENING_ANCHORS)[number];
export type OpeningAnchor = { kind: 'AS_OF_DATE' } | { kind: 'ORIGINAL_LOAN_DATE'; loanDate: string };

export interface AccrueOptions {
  /** True when computing a closure amount: applies the minimum-days floor (and CLOSING_ONLY part months). */
  closing?: boolean;
  /** Required for an imported (OPENING_BALANCE) loan, from its scheme assignment; ignored for native loans. */
  openingAnchor?: OpeningAnchor;
}

/**
 * Interest, penal and principal of a loan as of `asOf`, from its events and the pinned scheme version (spec §2.5).
 * Simple interest on outstanding principal; daily accrual per the chosen conversion; months per monthCounting; minimum
 * days on closure; grace before penal, penal from penalFrom, per basis; rounding per roundingMode + roundingTieBreak at
 * the roundingApplies granularity; days per dayCount; part months per partMonthAsFull / partMonthCharge /
 * partMonthAppliesOn; dues per interestDueCycle / firstStubCycle. OPENING_BALANCE loans accrue from the as-of date, with
 * months / dues / tenure counted per opts.openingAnchor (required for them).
 * Takes the parsed StoredSchemeConfig (parseStoredSchemeConfig) and refuses a non-bookable version first
 * (SchemeNotBookableError — an upgraded v1 version whose rules were assumed). Throws LoanEventError for events it cannot
 * apply (e.g. 3b kinds before 3b).
 */
export function accrue(events: readonly LoanEventLike[], scheme: StoredSchemeConfig, asOf: string, opts?: AccrueOptions): Accrual {
  const config = assertBookableSchemeConfig(scheme);
  if (!isIsoDate(asOf)) throw new RangeError(`Not a date: ${asOf}`);
  const timeline = timelineFromEvents(events, opts?.openingAnchor);
  if (!timeline) {
    return {
      asOf, principalPaise: 0n, interestPaise: 0n, penalPaise: 0n, unroundedPaise: '0', roundingAdjustmentPaise: 0n, totalPaise: 0n,
      breakdown: [],
    };
  }
  return computeAccrual(timeline, config, asOf, opts?.closing ?? false);
}

/**
 * The principal timeline of a loan's events. 3a knows how a loan starts: a DISBURSAL (native) or an OPENING_BALANCE
 * (imported; accrues from its as-of date, its pending interest carried as already charged). Servicing events (3b)
 * add principal changes here (TOP_UP +, principal repaid −) — until then they are refused.
 */
function timelineFromEvents(events: readonly LoanEventLike[], anchor: OpeningAnchor | undefined): AccrualTimeline | null {
  let timeline: AccrualTimeline | null = null;
  for (const e of [...events].sort((x, y) => x.seq - y.seq)) {
    if (!isIsoDate(e.eventDate)) throw new LoanEventError('A loan event has no valid date.');
    switch (e.kind) {
      case 'DISBURSAL': {
        if (timeline) throw new LoanEventError('A loan starts with one disbursal or one opening balance, not both or two.');
        if (e.principalPaise <= 0n) throw new LoanEventError('A disbursal must pay out more than zero.');
        if (e.interestPaise !== 0n) throw new LoanEventError('A disbursal cannot carry interest.');
        timeline = {
          start: e.eventDate, anchor: e.eventDate, openingInterestPaise: 0n, minimumDaysFrom: e.eventDate,
          changes: [{ date: e.eventDate, deltaPaise: e.principalPaise }],
        };
        break;
      }
      case 'OPENING_BALANCE': {
        if (timeline) throw new LoanEventError('A loan starts with one disbursal or one opening balance, not both or two.');
        if (e.principalPaise < 0n || e.interestPaise < 0n) throw new LoanEventError('An opening balance cannot be negative.');
        if (!openingBalancePayloadSchema.safeParse(e.payload).success) throw new LoanEventError('The opening balance details could not be read.');
        if (!anchor) {
          throw new LoanEventError('Choose whether this imported loan counts its months and due dates from the import date or from the original loan date.');
        }
        let from = e.eventDate;
        if (anchor.kind === 'ORIGINAL_LOAN_DATE') {
          if (!isIsoDate(anchor.loanDate)) throw new LoanEventError('This imported loan has no original loan date; count from the import date instead.');
          if (anchor.loanDate > e.eventDate) throw new LoanEventError('The original loan date cannot be after the opening balance date.');
          from = anchor.loanDate;
        }
        timeline = {
          start: e.eventDate, anchor: from, openingInterestPaise: e.interestPaise,
          minimumDaysFrom: anchor.kind === 'ORIGINAL_LOAN_DATE' ? from : null,
          changes: e.principalPaise > 0n ? [{ date: e.eventDate, deltaPaise: e.principalPaise }] : [],
        };
        break;
      }
      default:
        throw new LoanEventError(`Loan event ${e.kind} is not supported yet (Stage 3b).`);
    }
  }
  return timeline;
}
