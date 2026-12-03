// Stage 5 contracts → owner: track C. Loss (spec §4.9): TAKEOVER_LOSS request per takeover.lossApproval; IN_RECOVERY + openRecoveryCaseFromTakeover.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/** takeover.loss.request. */
export async function requestTakeoverLoss(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented5('c', 'requestTakeoverLoss');
}

/** takeover.loss.request — on the COMPLETED request. */
export async function completeTakeoverLoss(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ moneyAtRiskId: string }> {
  return notImplemented5('c', 'completeTakeoverLoss');
}
