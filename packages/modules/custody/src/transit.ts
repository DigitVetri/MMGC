// Owner: Stage 4 track C (transit). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { InTransitRow, RecordedCheckpoint } from './types';

/** custody.handover.give (runner) — DEPARTED / ARRIVED / PING for lots the runner holds (recordCheckpointInputSchema). */
export async function recordCheckpoint(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<RecordedCheckpoint> {
  return notImplemented4('c', 'recordCheckpoint');
}

/** custody.view (OH board) — lots held by a person on the move: runner, since, last ping, value (D's positionLots). */
export async function listInTransit(_db: DbOrTx, _actor: Actor): Promise<InTransitRow[]> {
  return notImplemented4('c', 'listInTransit');
}
