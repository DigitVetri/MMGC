// Owner: 3b track B. Renewal (spec §2.5; answers 1.5 MUST_PAY, 1.6 new number linked): re-value the lot today, new loan under a chosen scheme, unpaid interest per setting (MUST_PAY → A's postPaymentInTx first), C's closeLoanInTx(reason RENEWAL) then the new loan on the same lot (RENEWAL_REPOINT), RENEWAL events on both — the old loan's RENEWAL event before its CLOSURE (DB: nothing follows a closure).
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { CompletedRenewal, RenewalDueRow, RenewalQuote } from './types-3b';

/** renewal.request: loans at or within servicing.renewalOfferDaysBeforeMaturity of maturity. */
export async function listRenewalsDue(_db: DbOrTx, _actor: Actor, _query: { page?: number; pageSize?: number }): Promise<RenewalDueRow[]> {
  return notImplemented3b('b', 'listRenewalsDue');
}

/** renewal.request: schemes and amounts available for `{ loanId }` today (read-only). */
export async function quoteRenewal(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<RenewalQuote> {
  return notImplemented3b('b', 'quoteRenewal');
}

/** renewal.request: raises LOAN_RENEWAL (renewalRequestDataSchema). */
export async function requestRenewal(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3b('b', 'requestRenewal');
}

/** The approved LOAN_RENEWAL `{ requestId, payment? }` at the counter: one transaction (see the file header). */
export async function completeRenewal(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<CompletedRenewal> {
  return notImplemented3b('b', 'completeRenewal');
}

/** Worker job renewals-due: renewal.due items for loans entering the window (idempotent per loan). */
export async function runRenewalsDue(_db: DbOrTx, _now?: Date): Promise<{ raised: number }> {
  return notImplemented3b('b', 'runRenewalsDue');
}
