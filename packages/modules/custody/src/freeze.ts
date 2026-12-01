// Owner: Stage 4 track A (freeze, verification, unfreeze). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { FreezeResult, RecordedCustodyEvent, UnfreezeDecisionResult, UnfreezeProposal } from './types';

/** custody.freeze.flag — STAFF_FLAG freeze with a note (flagLotInputSchema), through freezeLotInTx. */
export async function flagLot(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<FreezeResult> {
  return notImplemented4('a', 'flagLot');
}

/**
 * custody.verify — an OH designates themselves to verify a frozen lot (designateVerificationInputSchema): sets
 * gold_lot_freezes.verification_designated_by once; the holder then starts a VERIFICATION hand-over to that OH. When the
 * OH already holds the lot, they use weighForVerification instead.
 */
export async function designateVerification(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ freezeId: string }> {
  return notImplemented4('a', 'designateVerification');
}

/** custody.verify — the OH holding a frozen lot re-weighs it (VERIFICATION_WEIGH, no move; weighForVerificationInputSchema). */
export async function weighForVerification(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<RecordedCustodyEvent> {
  return notImplemented4('a', 'weighForVerification');
}

/**
 * custody.unfreeze.propose — the OH proposes (proposeUnfreezeInputSchema): investigation note, a VERIFICATION_WEIGH after
 * the freeze, an optional reference correction only if custody.unfreeze.allowReferenceCorrection; refused while
 * custody.unfreeze is unset; excluded people per custody.unfreeze.excludeInvolvedStaff. Raises custody.unfreezeToDecide (MD).
 */
export async function proposeUnfreeze(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<UnfreezeProposal> {
  return notImplemented4('a', 'proposeUnfreeze');
}

/**
 * custody.unfreeze.confirm — a different person, an MD, decides once (decideUnfreezeInputSchema). APPROVE → the freeze is
 * lifted, gold_lots unfrozen and (if proposed) the REFERENCE_CORRECTION lot change written, in one transaction.
 */
export async function decideUnfreeze(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<UnfreezeDecisionResult> {
  return notImplemented4('a', 'decideUnfreeze');
}
