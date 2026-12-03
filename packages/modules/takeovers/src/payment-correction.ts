// Stage 5 contracts → owner: track B. Correcting a recorded lender payment (spec §4.9): TAKEOVER_PAYMENT_CORRECTION request; a reversing posting, never an edit.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/** takeover.pay.prepare. */
export async function requestPaymentCorrection(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented5('b', 'requestPaymentCorrection');
}

/** takeover.pay.prepare — on the COMPLETED request. */
export async function completePaymentCorrection(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ reversalTransactionId: string; correctedTransactionId: string | null }> {
  return notImplemented5('b', 'completePaymentCorrection');
}
