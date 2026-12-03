// Stage 5 contracts → owner: track C (body), signature fixed by the contract (s5-contracts-report.md appendix).
// The loan booked from a takeover (spec §4.7; plan §3.3): 3a booking rules (bookable scheme version, approved rates of the
// re-appraisal's date, FINAL agreement in the customer's language, concern active) with source TAKEOVER:
//  - principal = clearedReceivablePaise + feePaise + lenderChargesPaise + extraCashPaise (each from the takeover's
//    settings snapshot — domain takeoverFee / gapDaysInterest; one calculation);
//  - loans.takeover_id = the takeover (DB: set at insert, same customer, takeover collected);
//  - the lot: the last conversion takes the takeover lot (TAKEOVER_CONVERSION lot change owner TAKEOVER → LOAN naming the
//    loan, jewels attached); a part conversion books a new lot by INTAKE and reduces the takeover lot (TAKEOVER_CONVERSION
//    part change) — DB gold_lot_changes_takeover_before_insert / loans_gold_lot_guard;
//  - ledger: TAKEOVER_CONVERSION posting (takeoverId set) Dr LOAN_PRINCIPAL / Cr TAKEOVER_RECEIVABLE (+ Cr FEE_INCOME,
//    GST_PAYABLE; + Cr BANK / CASH for the extra cash, whose payout check books the loan);
//  - DISBURSAL loan event dated `disbursalDate` (the lender payment day when the snapshot's gap rule is
//    LOAN_DATED_FROM_PAYMENT_DAY — no DB guard refuses an earlier event date; see NEEDS_CONTEXT N-1 on the payload).
import type { Tx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { BookedLoan } from './types-3a';

export interface BookTakeoverLoanInput {
  takeoverId: string;
  /** The conversion appraisal (3a, USED by this conversion) and the jewels it books. */
  appraisalId: string;
  jewelIds: string[];
  schemeId: string;
  schemeVersion: number;
  clearedReceivablePaise: bigint;
  feePaise: bigint;
  feeGstPaise: bigint;
  lenderChargesPaise: bigint;
  extraCashPaise: bigint;
  /** The extra-cash payout being checked (null for a no-cash conversion confirmed by a second person). */
  extraCashPayoutId: string | null;
  /** IST date the loan runs from (gapDaysInterest(...).disbursalDate). */
  disbursalDate: string;
  businessDate: string;
  /** True when no other jewel of the takeover lot remains: the loan takes the takeover lot itself. */
  lastConversion: boolean;
  referencePhotoKeys: readonly string[];
}

export async function bookTakeoverLoanInTx(_tx: Tx, _actor: Actor, _input: BookTakeoverLoanInput): Promise<BookedLoan & { lotChangeId: string }> {
  return notImplemented5('c', 'bookTakeoverLoanInTx');
}
