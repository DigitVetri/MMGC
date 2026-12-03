// Stage 5 contracts → owner: track C. Track C's answer to the custody release gate for TAKEOVER_COLLECTION (dispatched by release-gate.ts).
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { Tx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { ReleaseAuthorisation } from '@mmgc/custody';

/** the takeover owning the lot is PAID (every approved line paid; lender confirmations per takeover.operations). */
export async function collectionReleaseAuthorisation(_tx: Tx, _input: { lotId: string }): Promise<ReleaseAuthorisation | null> {
  return notImplemented5('c', 'collectionReleaseAuthorisation');
}
