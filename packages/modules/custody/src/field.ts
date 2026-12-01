// Owner: Stage 4 track C (runner field app). Replace the body, keep the signature.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { CarriedLot } from './types';

/** custody.view (FIELD_RUNNER) — the lots the runner holds now (no customer data: lot numbers and weights only). */
export async function listMyCarriedLots(_db: DbOrTx, _actor: Actor): Promise<CarriedLot[]> {
  return notImplemented4('c', 'listMyCarriedLots');
}
