// Stage 5 contracts → owner: track A. Global search result kind "Takeover" (POST only).
// Bodies are the track's; the signatures are the contract (s5-contracts-report.md appendix). Mutations validate `input`
// with parseInput and the domain schemas; I6 (gatedAction) at the web layer; audit row last.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented5 } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';

/** takeover.view. */
export async function searchTakeovers(_db: DbOrTx, _actor: Actor, _q: string): Promise<{ id: string; ref: string; customerName: string; status: string }[]> {
  return notImplemented5('a', 'searchTakeovers');
}
