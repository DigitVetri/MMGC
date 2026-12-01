// Owner: 3b track B. Top-up (spec §2.2; PDF §7.4, §9.1): the engine's topUpEligibility (3a eligibility at the latest approved rate − principal outstanding; MMGC 1.3 payout net of interest + penal due; servicing.topUp rules copied into the event); LOAN_TOPUP → chain (+ F policy) → TOPUP payout → completeTopUp.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx, Tx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { PayoutCompletion, PayoutCompletionInput, PayoutTerms, RequestRecord, TopUpEligibleRow, TopUpQuote } from './types-3b';

/** topup.request: what this loan can be topped up by today `{ loanId }` (read-only). */
export async function quoteTopUp(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<TopUpQuote> {
  return notImplemented3b('b', 'quoteTopUp');
}

/** topup.request: loans whose top-up available ≥ servicing.topUpListMinPaise (computed on read from the latest approved rate). */
export async function listTopUpEligible(_db: DbOrTx, _actor: Actor, _query: { page?: number; pageSize?: number }): Promise<TopUpEligibleRow[]> {
  return notImplemented3b('b', 'listTopUpEligible');
}

/** topup.request: raises LOAN_TOPUP (topUpRequestDataSchema) after re-quoting. */
export async function requestTopUp(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3b('b', 'requestTopUp');
}

/** preparePayout for a LOAN_TOPUP: the net payout (top-up − interest deducted) on the loan. */
export async function topUpPayoutTerms(_tx: Tx, _actor: Actor, _request: RequestRecord): Promise<PayoutTerms> {
  return notImplemented3b('b', 'topUpPayoutTerms');
}

/** checkPayout of a TOPUP payout: TOP_UP event (rate ids in the payload) + posting + addendum outbox (FINAL TOPUP_ADDENDUM, Q4). */
export async function completeTopUp(_tx: Tx, _actor: Actor, _input: PayoutCompletionInput): Promise<PayoutCompletion> {
  return notImplemented3b('b', 'completeTopUp');
}
