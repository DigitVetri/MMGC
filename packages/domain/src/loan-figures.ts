// I3 (Stage 2 final review, wired at the Stage 3a integration): the ONE derivation of a loan's balance. The customers
// list, the Customer 360, the loans export, the loan page and the opening-balance posting all read it.
import type { EmiDues } from './emi-dues';
import { accrue, type Accrual, type OpeningAnchorKind } from './interest';
import { LoanEventError, openingBalancePayloadSchema, type LoanBalance, type LoanEventLike, type LoanSource } from './loan-balance';
import { SchemeConfigError, isChargeableSchemeConfig, type StoredSchemeConfig } from './scheme-v2';
import type { PartMonthAfterByDaysRule } from './servicing-events';

export interface LoanBalanceInput {
  source: LoanSource;
  /** loans.loan_date (an imported loan anchored at ORIGINAL_LOAN_DATE counts its months from it). */
  loanDate: string | null;
  /** loans.opening_anchor: the MD's choice for an imported loan (null until a scheme is assigned). */
  openingAnchor: OpeningAnchorKind | null;
  /** The pinned scheme version, parsed (parseStoredSchemeConfig); null when the loan has none. */
  scheme: StoredSchemeConfig | null;
  /** The pinned version's stored config could not be read at all. */
  schemeUnreadable?: boolean;
  events: readonly LoanEventLike[];
  /** Money review I-2: the scheme field wins; see AccrueOptions.partMonthAfterByDays (services never pass it). No default. */
  partMonthAfterByDays?: PartMonthAfterByDaysRule;
}

/** Why an imported loan shows its sheet balance (as of the import) instead of an accrued one. */
export type ImportedPending = 'SCHEME_NOT_ASSIGNED' | 'IMPORT_ANCHOR' | 'NOT_BOOKABLE';
/** Why a balance cannot be worked out: the scheme's rules (NOT_BOOKABLE), the events (EVENTS), or anything else. */
export type LoanBalanceProblem = 'NOT_BOOKABLE' | 'EVENTS' | 'UNAVAILABLE';

export type LoanBalanceResult =
  /** Worked out by the interest engine as of the day asked. */
  | { kind: 'ACCRUED'; balance: LoanBalance; accrual: Accrual }
  /** An imported loan's figures from the sheet, valid at their as-of date (no interest after it is made up). */
  | { kind: 'IMPORTED'; balance: LoanBalance; pending: ImportedPending }
  /** No events at all (e.g. a closed loan imported without figures): zero. */
  | { kind: 'NONE'; balance: LoanBalance }
  /** M2 I-2: an EMI (non-gold) loan — its schedule and payments (emiLoanBalance), never the gold engine. */
  | { kind: 'EMI'; balance: LoanBalance; dues: EmiDues }
  /** Cannot be worked out: shown flagged, never as ₹0 in a total. `error` is for the caller's log (name only). */
  | { kind: 'UNREADABLE'; problem: LoanBalanceProblem; error?: unknown };

const ZERO: LoanBalance = {
  principalPaise: 0n, interestPaise: 0n, penalPaise: 0n, totalPaise: 0n, asOf: null, monthsDue: null, lastPaidDate: null, lastPaidPaise: null,
};

/** The sheet's figures: exactly one OPENING_BALANCE event (LoanEventError otherwise). */
export function openingBalanceOf(events: readonly LoanEventLike[]): LoanBalance {
  if (events.length !== 1 || events[0]!.kind !== 'OPENING_BALANCE') {
    throw new LoanEventError('An imported loan has exactly one opening balance and no other event yet.');
  }
  const e = events[0]!;
  if (e.principalPaise < 0n || e.interestPaise < 0n) throw new LoanEventError('An opening balance cannot be negative.');
  const p = openingBalancePayloadSchema.safeParse(e.payload);
  if (!p.success) throw new LoanEventError('The opening balance details could not be read.');
  return {
    principalPaise: e.principalPaise, interestPaise: e.interestPaise, penalPaise: 0n, totalPaise: e.principalPaise + e.interestPaise,
    asOf: e.eventDate, monthsDue: p.data.monthsDue, lastPaidDate: p.data.lastPaidDate,
    lastPaidPaise: p.data.lastPaidPaise === null ? null : BigInt(p.data.lastPaidPaise),
  };
}

const fromAccrual = (a: Accrual): LoanBalance => ({
  principalPaise: a.principalPaise, interestPaise: a.interestPaise, penalPaise: a.penalPaise, totalPaise: a.totalPaise, asOf: a.asOf,
  monthsDue: null, lastPaidDate: null, lastPaidPaise: null,
});

function accrued(input: LoanBalanceInput, scheme: StoredSchemeConfig, asOf: string): LoanBalanceResult {
  try {
    const openingAnchor = input.source !== 'IMPORT' || input.openingAnchor === null ? undefined
      : input.openingAnchor === 'AS_OF_DATE' ? { kind: 'AS_OF_DATE' as const }
        : { kind: 'ORIGINAL_LOAN_DATE' as const, loanDate: input.loanDate ?? '' };
    const accrual = accrue(input.events, scheme, asOf, { ...(openingAnchor ? { openingAnchor } : {}), partMonthAfterByDays: input.partMonthAfterByDays });
    return { kind: 'ACCRUED', balance: fromAccrual(accrual), accrual };
  } catch (e) {
    if (e instanceof SchemeConfigError) return { kind: 'UNREADABLE', problem: 'NOT_BOOKABLE' };
    if (e instanceof LoanEventError) return { kind: 'UNREADABLE', problem: 'EVENTS' };
    return { kind: 'UNREADABLE', problem: 'UNAVAILABLE', error: e };
  }
}

/**
 * A loan's balance as of `asOf`. Native loans: accrue() with the pinned scheme (a missing or non-bookable scheme is
 * UNREADABLE NOT_BOOKABLE). Imported loans: the sheet's balance at its as-of date until a bookable scheme AND the
 * MD's opening anchor are set, then accrue() (interest from the day after the as-of date, MMGC 5.1) with that anchor;
 * an imported loan with servicing events but no scheme / anchor is UNREADABLE EVENTS (3b services it only after the
 * scheme is assigned). Servicing events (3b) flow through accrue(), so every screen shows the same figures (3a I3).
 * Never throws for a loan's data.
 */
export function loanBalance(input: LoanBalanceInput, asOf: string): LoanBalanceResult {
  if (input.events.length === 0) return { kind: 'NONE', balance: { ...ZERO } };
  if (input.source === 'IMPORT') {
    const first = [...input.events].sort((x, y) => x.seq - y.seq)[0]!;
    let sheet: LoanBalance;
    try {
      sheet = openingBalanceOf([first]);
    } catch (e) {
      if (e instanceof LoanEventError) return { kind: 'UNREADABLE', problem: 'EVENTS' };
      throw e;
    }
    // Chargeable, not bookable: a rule added after the version was assigned (I-2, 2 Dec) stops new assignments, not the
    // loans already under it — the engine refuses exactly those that need the missing rule (EngineRuleRequiredError).
    const ready = input.scheme !== null && isChargeableSchemeConfig(input.scheme) && input.openingAnchor !== null;
    // Servicing events (3b) on an imported loan need its scheme and anchor: the sheet alone cannot show them.
    if (!ready && input.events.length > 1) return { kind: 'UNREADABLE', problem: 'EVENTS' };
    if (!input.scheme && !input.schemeUnreadable) return { kind: 'IMPORTED', balance: sheet, pending: 'SCHEME_NOT_ASSIGNED' };
    if (!input.scheme || !isChargeableSchemeConfig(input.scheme)) return { kind: 'IMPORTED', balance: sheet, pending: 'NOT_BOOKABLE' };
    if (input.openingAnchor === null) return { kind: 'IMPORTED', balance: sheet, pending: 'IMPORT_ANCHOR' };
    return accrued(input, input.scheme, asOf);
  }
  if (!input.scheme) return { kind: 'UNREADABLE', problem: 'NOT_BOOKABLE' };
  return accrued(input, input.scheme, asOf);
}
