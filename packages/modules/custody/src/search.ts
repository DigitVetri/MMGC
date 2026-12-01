// Owner: Stage 4 track A (lot search; global search result kind "Gold lot"). Replace the body, keep the signature.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { FoundLot } from './types';

/** custody.view — lot no. / loan sub-head / CID / customer name (findLotsInputSchema, always POSTed), branch-scoped, at most 50. */
export async function findLots(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<FoundLot[]> {
  return notImplemented4('a', 'findLots');
}
