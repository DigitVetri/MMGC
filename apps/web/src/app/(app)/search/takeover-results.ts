// Owner: Stage 5 track A (global search slot; result kind "Takeover"; POST only — the text is in the action body).
// The takeovers the person may see (takeover.view, branch-scoped) matching a TKO ref or the customer's name.
import type { DbOrTx } from '@mmgc/db';
import { can, type Actor } from '@mmgc/platform';
import { searchTakeovers } from '@mmgc/takeovers';

export interface GlobalSearchTakeover { id: string; ref: string; customerName: string; status: string }

export async function searchTakeoverResults(db: DbOrTx, actor: Actor, q: string): Promise<GlobalSearchTakeover[]> {
  if (!can(actor, 'takeover.view')) return [];
  return searchTakeovers(db, actor, q);
}
