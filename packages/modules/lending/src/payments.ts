// Owner: 3b track A. Counter payments (spec §2.1): quote, post (one transaction: lock order loan → credit → counters → audit; cash block; interest recognition posting first, then the PAYMENT posting; event; receipt outbox), back-dated payments, reversal, receipts.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx, Tx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { PaymentQuote, PostedPayment, ReceiptRow } from './types-3b';

/** payments.post: dues + the split plan + explain for `{ loanId, amountPaise, businessDate? }` (read-only). */
export async function quotePayment(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<PaymentQuote> {
  return notImplemented3b('a', 'quotePayment');
}

/** payments.post: the counter action — one transaction around postPaymentInTx (PostPaymentInput). */
export async function takePayment(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<PostedPayment> {
  return notImplemented3b('a', 'takePayment');
}

/**
 * Posts a payment inside the caller's transaction (B renewal, C part release / closing, E EMI payments call it):
 * PostPaymentInput, validated; refuses cash ≥ cash.limits.receiptBlockAtPaise, a reference already used, a split that
 * moved since the quote, an excess without the customer's choice (MMGC 1.2: credit or refund, asked every time); writes the payment, PAYMENT event, postings, credit entry,
 * customer event PAYMENT_RECEIVED, receipt outbox row; audit last.
 */
export async function postPaymentInTx(_tx: Tx, _actor: Actor, _input: unknown): Promise<PostedPayment> {
  return notImplemented3b('a', 'postPaymentInTx');
}

/** payments.backdate.request: raises PAYMENT_BACKDATE (paymentBackdateRequestDataSchema; ≤ payments.backdate.maxDaysBack). */
export async function requestBackdatedPayment(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3b('a', 'requestBackdatedPayment');
}

/** payments.reverse.request: raises PAYMENT_REVERSAL for `{ paymentId, reason }` (an MD approves). */
export async function requestPaymentReversal(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3b('a', 'requestPaymentReversal');
}

/**
 * The approved (COMPLETED) PAYMENT_REVERSAL `{ requestId }`: REVERSAL event + ledger reverse of the payment's postings +
 * credit entries reversed + payments.reversed_by set once, in one transaction. The ledger screen refuses reversing a
 * PAYMENT posting directly.
 */
export async function reversePayment(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ reversalEventId: string; ledgerTransactionIds: string[] }> {
  return notImplemented3b('a', 'reversePayment');
}

/** loans.view: one payment (receipt), branch-scoped. */
export async function getPayment(_db: DbOrTx, _actor: Actor, _paymentId: string): Promise<ReceiptRow | null> {
  return notImplemented3b('a', 'getPayment');
}

/** payments.post: today's receipts (my branch; all-branch roles see every branch). */
export async function listReceipts(_db: DbOrTx, _actor: Actor, _query: { businessDate?: string }): Promise<ReceiptRow[]> {
  return notImplemented3b('a', 'listReceipts');
}

/** Worker job interest-month-end: recognises interest at month end when ledger.interestRecognition says so (no-op otherwise). */
export async function runInterestMonthEnd(_db: DbOrTx, _now?: Date): Promise<{ loans: number; posted: number }> {
  return notImplemented3b('a', 'runInterestMonthEnd');
}
