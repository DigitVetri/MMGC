// Stage 5 contracts (implemented; shared): the takeover answer to Stage 4's custodyReleaseGate, registered by index.ts.
// It answers only the Stage 5 purposes — every other purpose returns null at once, so 3b's servicingReleaseGate and
// later stages are unaffected even while the track bodies are stubs. TAKEOVER_COLLECTION → track C, TAKEOVER_FUNDING_
// DELIVERY → track D. The kernel asks it for a COLLECTION (recordCustodyEventInTx) and when a hand-over starts.
import type { Tx } from '@mmgc/db';
import type { HandoverPurpose } from '@mmgc/domain';
import type { ReleaseAuthorisation } from '@mmgc/custody';
import { fundingDeliveryAuthorisation } from './funding-handover';
import { collectionReleaseAuthorisation } from './release-gate-collection';
import { backOutReturnAuthorisation } from './back-out';

export async function takeoverReleaseGate(
  tx: Tx, input: { lotId: string; purpose: HandoverPurpose; jewelIds: readonly string[] | null },
): Promise<ReleaseAuthorisation | null> {
  if (input.purpose === 'TAKEOVER_COLLECTION') return collectionReleaseAuthorisation(tx, { lotId: input.lotId });
  if (input.purpose === 'TAKEOVER_FUNDING_DELIVERY') return fundingDeliveryAuthorisation(tx, { lotId: input.lotId });
  // A backed-out customer who repaid takes the whole takeover lot back (3b's gate answers only loan lots).
  if (input.purpose === 'RETURN_TO_CUSTOMER' && input.jewelIds === null) return backOutReturnAuthorisation(tx, { lotId: input.lotId });
  return null;
}
