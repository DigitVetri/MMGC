// Owner: 3b track E (EMI engine). Pure, deterministic, bigint paise, property-tested — replace the bodies, keep the
// signatures (s3b-contracts-report.md appendix).
import type { EmiAllocationBucket, EmiSchemeConfig } from './emi-config';
import { notImplemented3b } from './stage3b-stub';

/** What a schedule is built from (the booked loan's terms; the schedule is rebuildable from them). */
export interface EmiTerms {
  principalPaise: bigint;
  tenureMonths: number;
  /** YYYY-MM-DD (IST). */
  disbursalDate: string;
  config: EmiSchemeConfig;
}

/** One instalment (emi_instalments row). Σ principal = the loan principal per schedule version (DB deferred trigger). */
export interface EmiInstalment {
  no: number;
  dueDate: string;
  principalPaise: bigint;
  interestPaise: bigint;
  /** principal + interest (+ broken-period interest on the first, when ADD_TO_FIRST_EMI). */
  emiPaise: bigint;
}

export interface EmiSchedule {
  instalments: EmiInstalment[];
  /** Interest for the days before a fixed first EMI day (0 when brokenPeriodInterest = NONE). */
  brokenPeriodInterestPaise: bigint;
  /** Deducted from the payout (DEDUCT_FROM_DISBURSAL), else 0. */
  deductedFromDisbursalPaise: bigint;
  totalInterestPaise: bigint;
  /** Plain-English lines with the arithmetic ("explain every number"). */
  explain: string[];
}

/** A payment as the EMI engine sees it (already allocated when posted). */
export interface EmiPaymentLike {
  date: string;
  feesPaise: bigint;
  interestPaise: bigint;
  principalPaise: bigint;
}

/** A FEE_CHARGE event (bounce; a foreclosure charge) — late charges are derived from the schedule, never stored. */
export interface EmiFeeChargeLike {
  date: string;
  fee: 'LATE' | 'BOUNCE' | 'FORECLOSURE';
  amountPaise: bigint;
}

export interface EmiOverdueInstalment {
  no: number;
  dueDate: string;
  principalPaise: bigint;
  interestPaise: bigint;
  /** Days past due as of asOf. */
  daysPastDue: number;
}

export interface EmiDues {
  asOf: string;
  overdue: EmiOverdueInstalment[];
  /** Late charges (derived per config.lateCharge) + unpaid bounce / foreclosure charges. */
  feesPaise: bigint;
  interestDuePaise: bigint;
  principalDuePaise: bigint;
  principalOutstandingPaise: bigint;
  totalDuePaise: bigint;
  /** The next instalment not yet due (null after the last). */
  next: { no: number; dueDate: string; emiPaise: bigint } | null;
  explain: string[];
}

export interface EmiAllocation {
  feesPaise: bigint;
  interestPaise: bigint;
  principalPaise: bigint;
  /** Paid above every due (handled per payments.overpayment by track A). */
  excessPaise: bigint;
  /** In allocation order. */
  lines: { bucket: EmiAllocationBucket; paise: bigint }[];
}

export interface EmiForeclosureQuote {
  asOf: string;
  allowed: boolean;
  /** Why not (e.g. fewer than allowedAfterInstalments paid), plain English; null when allowed. */
  refusal: string | null;
  principalPaise: bigint;
  interestPaise: bigint;
  feesPaise: bigint;
  chargePaise: bigint;
  totalPaise: bigint;
  explain: string[];
}

/** FLAT and REDUCING schedules: Σ principal = principal; Σ EMIs = principal + interest; the residual on config.rounding.residualOn. */
export function buildEmiSchedule(_terms: EmiTerms): EmiSchedule {
  return notImplemented3b('e', 'buildEmiSchedule');
}

/** Overdue instalments, derived late charges, bounce charges and what is due as of `asOf`. */
export function emiDues(
  _schedule: readonly EmiInstalment[], _payments: readonly EmiPaymentLike[], _fees: readonly EmiFeeChargeLike[], _asOf: string, _config: EmiSchemeConfig,
): EmiDues {
  return notImplemented3b('e', 'emiDues');
}

/** Splits a counter payment over the dues in config.allocationOrder (used by A's payment screen through the dues provider). */
export function allocateEmiPayment(_amountPaise: bigint, _dues: EmiDues, _order: readonly EmiAllocationBucket[]): EmiAllocation {
  return notImplemented3b('e', 'allocateEmiPayment');
}

/** The amount to close an EMI loan early on `asOf` per config.foreclosure. */
export function foreclosureQuote(
  _schedule: readonly EmiInstalment[], _payments: readonly EmiPaymentLike[], _fees: readonly EmiFeeChargeLike[], _asOf: string, _config: EmiSchemeConfig,
): EmiForeclosureQuote {
  return notImplemented3b('e', 'foreclosureQuote');
}
