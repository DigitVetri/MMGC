// Owner: 3b track C. Closing (spec §2.4): amount to the day (settlementQuote, minimum days, credit shown — never netted), counter action without a chain (C-1), CLOSURE event; the lot is NOT released here — the RETURN_TO_CUSTOMER hand-over (Stage 4) releases it.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx, Tx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { CloseLoanInput, ClosedLoan, ClosingQuote } from './types-3b';

/** closing.request: the amount to close `{ loanId, asOf? }` (read-only; same day — C-4 open). */
export async function quoteClosing(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<ClosingQuote> {
  return notImplemented3b('c', 'quoteClosing');
}

/** closing.request: the counter action `{ loanId, payment }` — one transaction: postPaymentInTx (A) → closeLoanInTx (CLOSURE). */
export async function closeLoan(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<ClosedLoan> {
  return notImplemented3b('c', 'closeLoan');
}

/**
 * Closes a loan inside the caller's transaction (CLOSURE / RENEWAL / PURCHASE — B and D call it): refuses unless what
 * is owed on asOf is 0 after the given payments and adjustments (D: an ADJUSTMENT_IN PURCHASE_SETTLEMENT — AM-5); CLOSURE event; loan CLOSED; documents checklist "with customer"
 * (CLOSURE); closure slip outbox; the lot stays UNDER_LOAN where it is (RENEWAL re-points it, PURCHASE moves it to
 * stock — the callers' lot changes). Lock order: loans (ascending id) → gold lot → customer credit → counters → audit.
 */
export async function closeLoanInTx(_tx: Tx, _actor: Actor, _input: CloseLoanInput): Promise<ClosedLoan> {
  return notImplemented3b('c', 'closeLoanInTx');
}
