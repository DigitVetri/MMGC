// Stage 5 contracts → owner: track D. The gold to the new lender (TAKEOVER_FUNDING_DELIVERY hand-over → RELEASE_TO_LENDER, lot RELEASED) per takeoverFunding.commitment.handOver.
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx, Tx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { ReleaseAuthorisation } from '@mmgc/custody';

/** takeoverFunding.manage — two staff, two phones. */
export async function handOverToNewLender(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ handoverId: string }> {
  return notImplemented5('d', 'handOverToNewLender');
}

/** release gate answer for TAKEOVER_FUNDING_DELIVERY. */
export async function fundingDeliveryAuthorisation(_tx: Tx, _input: { lotId: string }): Promise<ReleaseAuthorisation | null> {
  return notImplemented5('d', 'fundingDeliveryAuthorisation');
}
