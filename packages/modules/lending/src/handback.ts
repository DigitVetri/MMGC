// Owner: 3b track C. Hand-back (Stage 4 custody model, s4-plan §10.3): a thin wrapper over Stage 4's startHandover (purpose RETURN_TO_CUSTOMER, jewel_ids for a part release) — the giver re-weighs and photographs in front of the customer, a witness confirms on their own phone (receiveHandover); the lot becomes RELEASED only then. 3b's release gate tells Stage 4 which lot / jewels may leave.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx, Tx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { HandoverPurpose } from '@mmgc/domain';
import type { ReleaseAuthorisation } from '@mmgc/custody/kernel';

/** custody.handover.give: starts the RETURN_TO_CUSTOMER hand-over of a closed loan's lot or a part release's jewels `{ loanId, requestId? }`. */
export async function startHandback(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ handoverId: string; ref: string }> {
  return notImplemented3b('c', 'startHandback');
}

/**
 * 3b's release gate for the Stage 4 kernel (custodyReleaseGate — H registers it): a CLOSED loan's whole lot, or the
 * jewels of a COMPLETED part release not yet handed back, may leave to the customer (RETURN_TO_CUSTOMER); null
 * otherwise (pledged out → closing.pledgeReleaseNeeded item for the Banker; frozen → Stage 4 refuses first).
 */
export async function servicingReleaseGate(
  _tx: Tx, _input: { lotId: string; purpose: HandoverPurpose; jewelIds: readonly string[] | null },
): Promise<ReleaseAuthorisation | null> {
  return notImplemented3b('c', 'servicingReleaseGate');
}
