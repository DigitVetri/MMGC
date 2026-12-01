// Owner: Stage 4 track B (locations and lockers). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { LocationRow, LotAtLocation } from './types';

/** custody.locations.manage — a LOCKER of a branch (createLocationInputSchema); code unique per branch. Audited. */
export async function createLocation(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ locationId: string }> {
  return notImplemented4('b', 'createLocation');
}

/** custody.locations.manage — renameLocationInputSchema (expectedVersion). Audited. */
export async function renameLocation(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented4('b', 'renameLocation');
}

/** custody.locations.manage — switch a locker off (only when empty; the DB refuses otherwise) or on. Audited. */
export async function setLocationActive(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented4('b', 'setLocationActive');
}

/** custody.view — a branch's counter and lockers with their lot counts (branch-scoped). */
export async function listLocations(_db: DbOrTx, _actor: Actor, _opts?: { branchId?: string | null }): Promise<LocationRow[]> {
  return notImplemented4('b', 'listLocations');
}

/** custody.view — the lots at one counter / locker (the Stage 8 daily close reads it: count, reference weights, frozen). */
export async function lotsAtLocation(_db: DbOrTx, _actor: Actor, _locationId: string): Promise<LotAtLocation[]> {
  return notImplemented4('b', 'lotsAtLocation');
}
