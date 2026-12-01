// Owner: Stage 4 track C (worker job custody-transit-watch, */5 * * * * IST). Replace the body, keep the signature.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented4 } from './stub';
import type { WatchResult } from './types';

/** Gold on the road > custody.transitAlert.ohAfterMinutes → OH; > mdAfterMinutes → MDs (custody.transitOverdue); closes on delivery. */
export async function runTransitWatch(_db: DbOrTx, _now?: Date): Promise<WatchResult> {
  return notImplemented4('c', 'runTransitWatch');
}
