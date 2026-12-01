// Owner: 3b track A. Customer credit (answer 1.2): balance per concern, adjustment to a loan (approved CREDIT_ADJUSTMENT), refund (CREDIT_REFUND → two-person payout). Lock: pg_advisory_xact_lock per (customer, concern) after the loans.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx, Tx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { CustomerCreditBalance, PayoutCompletion, PayoutCompletionInput, PayoutTerms, RequestRecord } from './types-3b';

/** customers.view: the customer's credit per concern (Customer 360 credit slot). */
export async function customerCredit(_db: DbOrTx, _actor: Actor, _customerId: string): Promise<CustomerCreditBalance[]> {
  return notImplemented3b('a', 'customerCredit');
}

/** adjustment.request: raises CREDIT_ADJUSTMENT (creditAdjustmentRequestDataSchema; same concern only — A-7). */
export async function requestAdjustment(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3b('a', 'requestAdjustment');
}

/** The approved CREDIT_ADJUSTMENT `{ requestId }`: ADJUSTMENT_IN event (split per the loan's order), credit entry −, posting. */
export async function completeAdjustment(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ loanEventId: string; creditEntryId: string; ledgerTransactionId: string }> {
  return notImplemented3b('a', 'completeAdjustment');
}

/** credit.refund.request: raises CREDIT_REFUND (creditRefundRequestDataSchema). */
export async function requestRefund(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3b('a', 'requestRefund');
}

/** preparePayout for a CREDIT_REFUND: the amount (≤ the credit) and concern. */
export async function refundPayoutTerms(_tx: Tx, _actor: Actor, _request: RequestRecord): Promise<PayoutTerms> {
  return notImplemented3b('a', 'refundPayoutTerms');
}

/** checkPayout of a REFUND payout (payout dispatcher): credit entry −, REFUND posting, customer event CREDIT_REFUNDED. */
export async function completeRefund(_tx: Tx, _actor: Actor, _input: PayoutCompletionInput): Promise<PayoutCompletion> {
  return notImplemented3b('a', 'completeRefund');
}
