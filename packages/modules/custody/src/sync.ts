// Owner: Stage 4 track C (offline sync). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { SyncResult } from './types';

/**
 * Route /custody/sync (POST JSON, same-origin, session): syncBatchSchema, applied in device order through A's services with
 * client_action_id; each action must be the session's staff and device; a replay is a no-op (PK = the action id);
 * conflicts (lot moved / frozen / hand-over cancelled or taken / reference changed) → CONFLICT row + custody.syncConflict
 * (OH) + freeze per custody.syncConflict (unset → freeze); never overwrites.
 */
export async function syncOfflineActions(_db: DbOrTx, _actor: Actor, _batch: unknown): Promise<SyncResult> {
  return notImplemented4('c', 'syncOfflineActions');
}

/** custody.conflicts.resolve — the OH notes what was found (custody_sync_resolutions); the stale action is never re-applied. */
export async function resolveSyncConflict(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented4('c', 'resolveSyncConflict');
}
