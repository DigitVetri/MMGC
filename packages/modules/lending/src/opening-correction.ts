// Owner: 3b track A. Correct an imported loan's opening balance (spec §2.10, 3a money I-2; money review I-3): Accounts or an
// MD raises OPENING_CORRECTION, a different MD approves (product owner 2 Dec 2026 — placeholder chain until MMGC answers,
// client sheet Stage 3 Q46). Replace the bodies, keep the signatures (s3b-contracts-report.md appendix, AM-18).
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';

/**
 * openingCorrection.request: raises OPENING_CORRECTION (openingCorrectionRequestDataSchema) for an IMPORT loan with its
 * scheme assigned; `correctionInterest` is servicing.openingCorrection at submit (unset → refuse with its notSetMessage).
 */
export async function requestOpeningCorrection(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3b('a', 'requestOpeningCorrection');
}

/**
 * The approved (COMPLETED) OPENING_CORRECTION `{ requestId }`, by its raiser or any holder of openingCorrection.request
 * (AM-9): ONE ADJUSTMENT_OUT (UP) or ADJUSTMENT_IN (DOWN, creditEntryId null) with reason OPENING_CORRECTION and the
 * request's `correctionInterest`, its posting, and — when a correction down credits interest already paid (AM-17 (5))
 * — that excess routed to the customer (credit) in the same transaction.
 */
export async function completeOpeningCorrection(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ loanEventId: string; ledgerTransactionId: string }> {
  return notImplemented3b('a', 'completeOpeningCorrection');
}
