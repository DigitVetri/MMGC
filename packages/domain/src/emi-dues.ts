// Owner: 3b track E (EMI loans). Pure, deterministic, bigint paise, property-tested — replace the bodies, keep the
// signatures (s3b-contracts-report.md appendix). The schedule itself (buildEmiSchedule) and the config are the engine's
// (emi.ts); E builds dues, allocation and foreclosure on them.
import type { EmiAllocationBucket, EmiInstalment, EmiSchemeConfig } from './emi';
import { notImplemented3b } from './stage3b-stub';

/** A payment as the EMI engine sees it (the split of its PAYMENT event — emiPaymentPayloadSchema). */
export interface EmiPaymentLike {
  date: string;
  feesPaise: bigint;
  interestPaise: bigint;
  principalPaise: bigint;
}

/** A FEE_CHARGE event (bounce; a foreclosure charge) — late charges are derived from the schedule, never stored. */
export interface EmiFeeChargeLike {
  date: string;
  /** feeChargePayloadSchema.feeKind */
  feeKind: 'LATE' | 'BOUNCE' | 'FORECLOSURE';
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
  /** Paid above every due (MMGC 1.2: the customer chooses credit or a refund — track A asks). */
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
