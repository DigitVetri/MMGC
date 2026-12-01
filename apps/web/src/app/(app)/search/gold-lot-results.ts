// Owner: Stage 4 track A (global search result kind "Gold lot"). Server-only: the search text arrives in the POST body
// of globalSearchAction and never reaches a URL. Replace the body (findLots), keep the signature.
import 'server-only';
import type { DbOrTx } from '@mmgc/db';
import { can, type Actor } from '@mmgc/platform';

/** One gold lot in the global search results (lot number and loan sub-head only; no customer data). */
export interface GlobalSearchLot {
  id: string;
  lotNo: string;
  loanSubHead: string | null;
  frozen: boolean;
}

/** Lots matching the text, for staff with custody.view (track A wires findLots; empty until then). */
export async function searchGoldLots(_db: DbOrTx, actor: Actor, _q: string): Promise<GlobalSearchLot[]> {
  if (!can(actor, 'custody.view')) return [];
  return [];
}
