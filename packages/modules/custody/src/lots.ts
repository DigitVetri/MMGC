// Owner: Stage 4 track A (lot page). Replace the body, keep the signature.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { LotPage } from './types';

/** custody.view, branch-scoped — place, holder, status, reference, frozen banner, the timeline, photos. NotFound outside scope. */
export async function getLotPage(_db: DbOrTx, _actor: Actor, _lotId: string): Promise<LotPage> {
  return notImplemented4('a', 'getLotPage');
}
