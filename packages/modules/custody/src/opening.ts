// Owner: Stage 4 track B (Q14 opening lots for imported loans — product owner 1 Dec: yes). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { ConfirmedOpening, OpeningCandidate, RegisteredOpening } from './types';

/**
 * custody.opening.register — an imported OPEN gold loan with no lot (registerOpeningLotInputSchema): gross / net per
 * purity, jewel counts, descriptions, ≥ 1 photo, on the registrar's device. Refused while custody.openingLots is unset.
 */
export async function registerOpeningLot(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<RegisteredOpening> {
  return notImplemented4('b', 'registerOpeningLot');
}

/**
 * custody.opening.confirm — a second person on their own device (confirmOpeningLotInputSchema). CONFIRM → the lot
 * (nextGoldLotNo, reference = the registration), recordOpeningInTx, loans.gold_lot_id, in one transaction; a sheet weight
 * that differs is handled per custody.openingLots.sheetWeightDifference.
 */
export async function confirmOpeningLot(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<ConfirmedOpening> {
  return notImplemented4('b', 'confirmOpeningLot');
}

/** custody.opening.register — imported open gold loans still without a lot (branch-scoped). */
export async function listImportedLoansWithoutLot(_db: DbOrTx, _actor: Actor): Promise<OpeningCandidate[]> {
  return notImplemented4('b', 'listImportedLoansWithoutLot');
}
