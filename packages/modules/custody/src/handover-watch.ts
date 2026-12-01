// Owner: Stage 4 track A (worker job custody-handover-watch, */5 * * * * IST). Replace the body, keep the signature.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented4 } from './stub';
import type { WatchResult } from './types';

/**
 * Pending > custody.handoverAlert.receiverAfterMinutes → remind the receiver; > ohAfterMinutes → the OH
 * (custody.handoverOverdue); counter → locker overdue per custody.counterToLocker (custody.counterOverdue). Idempotent
 * per level (dedupe keys); unset settings → custody.settingsMissing for the MDs and no escalation. `now` for tests.
 */
export async function runHandoverWatch(_db: DbOrTx, _now?: Date): Promise<WatchResult> {
  return notImplemented4('a', 'runHandoverWatch');
}
