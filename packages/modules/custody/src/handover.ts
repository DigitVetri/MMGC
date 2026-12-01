// Owner: Stage 4 track A (hand-over chain). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { MyHandovers, ReceivedHandover, StartedHandover } from './types';

/**
 * custody.handover.give — the giver starts a hand-over on their own phone (startHandoverInputSchema): giver = the holder
 * of record, or anyone at the lot's counter / locker (Q15); leg allowed by HANDOVER_LEGS; GPS per leg and
 * custody.runnerLocation; refused on a frozen lot except a VERIFICATION to the designated OH; purposes of later stages
 * refused (custodyReleaseGate). Raises custody.handoverPending for the receiver (person or role at the destination).
 * Lock order: lot → counters (HO ref) → audit last. I6: keyed; replay returns the stored result.
 */
export async function startHandover(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<StartedHandover> {
  return notImplemented4('a', 'startHandover');
}

/**
 * custody.handover.receive — another person, on another device (actor.deviceId), re-weighs the gross, photographs
 * (≥ 1 photo via /custody/photos) and confirms (receiveHandoverInputSchema). Kernel recordCustodyEventInTx; a mismatch
 * returns RECEIVED_FROZEN (never throws for it). Lock order: hand-over → lot → freeze rows → audit last.
 */
export async function receiveHandover(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<ReceivedHandover> {
  return notImplemented4('a', 'receiveHandover');
}

/** The giver cancels a PENDING_RECEIPT hand-over with a reason (cancelHandoverInputSchema); races with receive — one wins. */
export async function cancelHandover(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ handoverId: string }> {
  return notImplemented4('a', 'cancelHandover');
}

/** custody.view — /custody: to receive (mine or my role at my locations), started by me, lots I hold (FIELD_RUNNER: own only). */
export async function listMyHandovers(_db: DbOrTx, _actor: Actor): Promise<MyHandovers> {
  return notImplemented4('a', 'listMyHandovers');
}
