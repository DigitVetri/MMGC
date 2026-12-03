// Stage 5 contracts → owner: track C. The runner collects the gold (PDF §7.2 step 4): COLLECTION through the kernel (toleranceOverrideMg = collectionToleranceMg of takeover.collectionTolerance) — the lot is created owner TAKEOVER and freezes beyond tolerance in the same transaction; offline through the Stage 4 sync (offline_action_kind COLLECTION).
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/** takeover.collect / takeover.convert — assign the runner (takeover.collection, takeover.transitSafety); item takeover.collectionDue. */
export async function startCollection(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ takeoverId: string }> {
  return notImplemented5('c', 'startCollection');
}

/** takeover.collect — the runner, on their phone. */
export async function recordCollection(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ lotId: string; eventId: string; frozen: boolean }> {
  return notImplemented5('c', 'recordCollection');
}

/** takeover.convert — raises TAKEOVER_EXCEPTION (OH up to ohMayAcceptUpToPaise, MD above); unfreezing stays Stage 4's. */
export async function acceptCollectionDifference(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented5('c', 'acceptCollectionDifference');
}
