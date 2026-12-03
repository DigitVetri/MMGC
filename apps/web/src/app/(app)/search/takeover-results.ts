// Owner: Stage 5 track A (global search slot; result kind "Takeover"; POST only — the text is in the action body).
// Returns the takeovers the person may see (takeover.view, branch-scoped) matching a TKO ref or the customer; [] until A
// wires searchTakeovers (@mmgc/takeovers).
import type { DbOrTx } from '@mmgc/db';
import { can, type Actor } from '@mmgc/platform';

export interface GlobalSearchTakeover { id: string; ref: string; customerName: string; status: string }

export async function searchTakeoverResults(_db: DbOrTx, actor: Actor, _q: string): Promise<GlobalSearchTakeover[]> {
  if (!can(actor, 'takeover.view')) return [];
  return [];
}
