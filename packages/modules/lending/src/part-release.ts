// Owner: 3b track C. Part release (spec §2.3; answer 1.4): the engine's partReleaseRequirement (principal left within 3a eligibility of the kept jewels at today's approved rate; the payment clears the dues ahead of principal, 1.1); LOAN_PART_RELEASE → chain → payment (A) → completePartRelease (PART_RELEASE event, Stage 4 PART_RELEASE lot change, jewels released) → hand-back (RETURN_TO_CUSTOMER hand-over of those jewels, Stage 4).
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { PartReleaseQuote } from './types-3b';

/** partRelease.request: the required payment for releasing `{ loanId, jewelIds }` today (read-only). */
export async function quotePartRelease(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<PartReleaseQuote> {
  return notImplemented3b('c', 'quotePartRelease');
}

/** partRelease.request: raises LOAN_PART_RELEASE (partReleaseRequestDataSchema) after re-quoting. */
export async function requestPartRelease(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3b('c', 'requestPartRelease');
}

/**
 * The approved LOAN_PART_RELEASE `{ requestId, payment }` at the counter, one transaction: A's postPaymentInTx for the
 * required payment → PART_RELEASE event → Stage 4 lot change (kind PART_RELEASE: jewels out, new reference) → jewels
 * released_at → part-release slip outbox; the jewels leave only by the RETURN_TO_CUSTOMER hand-over (refused while the
 * lot is frozen or pledged out).
 */
export async function completePartRelease(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ partReleaseEventId: string; lotChangeId: string; paymentId: string | null }> {
  return notImplemented3b('c', 'completePartRelease');
}
