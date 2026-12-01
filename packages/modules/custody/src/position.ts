// Owner: Stage 4 track D (gold position). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { GoldPosition, PositionLotRow } from './types';

/**
 * goldPosition.view — totals by location / in transit / institutions / concern / purity (lotPurityBreakdown) / status,
 * plus frozen; value at the latest approved rate on or before asOf (approvedGoldRatesOn + valueGold); Σ by any grouping =
 * total (positionTotals). goldPositionQuerySchema.
 */
export async function goldPosition(_db: DbOrTx, _actor: Actor, _query: unknown): Promise<GoldPosition> {
  return notImplemented4('d', 'goldPosition');
}

/** goldPosition.view — the lots behind one number (positionLotsQuerySchema), 50 a page. */
export async function positionLots(_db: DbOrTx, _actor: Actor, _query: unknown): Promise<{ rows: PositionLotRow[]; total: number }> {
  return notImplemented4('d', 'positionLots');
}
