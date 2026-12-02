// Owner: Stage 4 track A (global search result kind "Gold lot"). Server-only: the search text arrives in the POST body
// of globalSearchAction and never reaches a URL. findLots does the matching and the branch scope (custody.view).
import 'server-only';
import { findLots } from '@mmgc/custody';
import type { DbOrTx } from '@mmgc/db';
import { can, type Actor } from '@mmgc/platform';

/** One gold lot in the global search results (lot number and loan sub-head only; no customer data). */
export interface GlobalSearchLot {
  id: string;
  lotNo: string;
  loanSubHead: string | null;
  frozen: boolean;
}

/** Lots matching the text, for staff with custody.view (at most 50; fewer than 2 characters → none). */
export async function searchGoldLots(db: DbOrTx, actor: Actor, q: string): Promise<GlobalSearchLot[]> {
  if (!can(actor, 'custody.view') || q.trim().length < 2) return [];
  const lots = await findLots(db, actor, { query: q.trim().slice(0, 80) });
  return lots.map((l) => ({ id: l.id, lotNo: l.lotNo, loanSubHead: l.loanSubHead, frozen: l.frozen }));
}
