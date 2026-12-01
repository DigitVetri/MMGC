// Stage 4 custody kernel (contracts — shared, controller only). "Weigh → compare → freeze" is this one piece of code:
// every weighing goes through recordCustodyEventInTx and every freeze through freezeLotInTx; nothing else writes a lot's
// place, freeze or reference (the DB guard gold_lots_custody_guard refuses it anyway).
//
// Imports only @mmgc/db, @mmgc/domain and @mmgc/platform (never @mmgc/lending): lending's booking imports this file
// through the '@mmgc/custody/kernel' entry point (eslint rule), so the package-level lending ↔ custody link never
// becomes a module cycle.
//
// Lock order (binding, plan §3.3, merged with 3a/3b): payout → request → loans (ascending id) → custody hand-over /
// locker audit → gold lots (ascending id) → freeze / unfreeze rows → customer credit → counters → identity vault → audit
// chain (the audit row last). The kernel locks the lot (lockLot) and writes rows; the calling service writes its audit
// row last. freezeLotInTx writes its own audit row as its LAST step: after it, update only rows you already locked.
// Never SELECT … FOR UPDATE an append-only table (the app user has no UPDATE on it: 42501).
import {
  and, asc, custodyEvents, custodyLocations, eq, goldLots, inArray, type DbOrTx, type Tx,
} from '@mmgc/db';
import { compareWeight, type HandoverPurpose } from '@mmgc/domain';
import { NotFoundError, ValidationError, getSettingStrict, type Actor } from '@mmgc/platform';
import type {
  ConsistencyViolation, CustodyEventDraft, CustodySettings, FreezeInput, FreezeResult, LockedLot, PurityLine, RecordedCustodyEvent,
  ReleaseAuthorisation,
} from './types';

/** Part-2 bodies (contracts part 2 replaces them). */
const notYet = (fn: string): never => {
  throw new Error(`not implemented: s4-contracts part 2 (${fn})`);
};

const LOT_COLUMNS = {
  id: goldLots.id, lotNo: goldLots.lotNo, branchId: goldLots.branchId, customerId: goldLots.customerId, ownerKind: goldLots.ownerKind,
  status: goldLots.status, location: goldLots.location, locationId: goldLots.locationId, holderStaffId: goldLots.holderStaffId,
  referenceGrossMg: goldLots.referenceGrossMg, referenceNetMg: goldLots.referenceNetMg, referencePhotoKeys: goldLots.referencePhotoKeys,
  frozen: goldLots.frozen, lastEventSeq: goldLots.lastEventSeq, version: goldLots.version,
};

/** Locks one lot (SELECT … FOR UPDATE) and returns it; NotFoundError when it does not exist. */
export async function lockLot(tx: Tx, lotId: string): Promise<LockedLot> {
  const [lot] = await tx.select(LOT_COLUMNS).from(goldLots).where(eq(goldLots.id, lotId)).for('update');
  if (!lot) throw new NotFoundError('This gold lot was not found.');
  return lot;
}

/** Locks several lots in ascending id order (the binding lock order). Missing ids → NotFoundError. */
export async function lockLots(tx: Tx, lotIds: readonly string[]): Promise<LockedLot[]> {
  const ids = [...new Set(lotIds)].sort();
  if (ids.length === 0) return [];
  const rows = await tx.select(LOT_COLUMNS).from(goldLots).where(inArray(goldLots.id, ids)).orderBy(asc(goldLots.id)).for('update');
  if (rows.length !== ids.length) throw new NotFoundError('A gold lot was not found.');
  return rows;
}

/**
 * Every custody setting in one read (plan §3.6). Unset required settings are null (and listed in `missing`); the
 * tolerance alone reads 0 mg while unset (decision 28 Nov, confirmed 1 Dec) with toleranceSet false. A stored value that
 * no longer validates throws SettingUnreadableError (fails closed).
 */
export async function custodySettings(db: DbOrTx): Promise<CustodySettings> {
  const [tol, handoverAlert, counterToLocker, unfreeze, audit, openingLots, transitAlert, runnerLocation, syncConflict, insuranceCheck] = await Promise.all([
    getSettingStrict(db, 'custody.weightToleranceMg'), getSettingStrict(db, 'custody.handoverAlert'), getSettingStrict(db, 'custody.counterToLocker'),
    getSettingStrict(db, 'custody.unfreeze'), getSettingStrict(db, 'custody.audit'), getSettingStrict(db, 'custody.openingLots'),
    getSettingStrict(db, 'custody.transitAlert'), getSettingStrict(db, 'custody.runnerLocation'), getSettingStrict(db, 'custody.syncConflict'),
    getSettingStrict(db, 'insurance.check'),
  ]);
  const all = {
    'custody.weightToleranceMg': tol, 'custody.handoverAlert': handoverAlert, 'custody.counterToLocker': counterToLocker, 'custody.unfreeze': unfreeze,
    'custody.audit': audit, 'custody.openingLots': openingLots, 'custody.transitAlert': transitAlert, 'custody.runnerLocation': runnerLocation,
    'custody.syncConflict': syncConflict, 'insurance.check': insuranceCheck,
  };
  return {
    weightToleranceMg: tol ?? 0,
    toleranceSet: tol !== null,
    handoverAlert, counterToLocker, unfreeze, audit, openingLots, transitAlert, runnerLocation, syncConflict,
    syncConflictFreezesLot: syncConflict?.freezeLot ?? true,
    insuranceCheck,
    missing: Object.entries(all).filter(([, v]) => v === null).map(([k]) => k),
  };
}

/** The branch's COUNTER location (every branch gets one from the DB trigger; this creates it if somehow missing). */
export async function ensureCounterLocation(tx: DbOrTx, branchId: string): Promise<{ id: string }> {
  const find = () => tx.select({ id: custodyLocations.id }).from(custodyLocations)
    .where(and(eq(custodyLocations.branchId, branchId), eq(custodyLocations.kind, 'COUNTER')));
  const [found] = await find();
  if (found) return found;
  await tx.insert(custodyLocations).values({ branchId, kind: 'COUNTER', code: 'COUNTER', name: 'Counter' }).onConflictDoNothing();
  const [made] = await find();
  if (!made) throw new NotFoundError('This branch was not found.');
  return made;
}

/**
 * Booking (3a bookGoldLoan, inside checkPayout's transaction): the lot's first event — INTAKE at the branch COUNTER,
 * held by `holderStaffId` (the appraiser of record, Q6), weight source APPRAISAL (the reference itself, difference 0),
 * photos = the lot's reference photos. The lot must have been inserted in this transaction at that counter, held by that
 * person (ensureCounterLocation first) — the DB checks both at commit. Writes no audit row (booking's is last).
 */
export async function recordIntakeInTx(
  tx: Tx, actor: Actor, input: { lotId: string; holderStaffId: string; photoKeys: readonly string[] },
): Promise<RecordedCustodyEvent> {
  const lot = await lockLot(tx, input.lotId);
  if (lot.lastEventSeq !== 0) throw new ValidationError('This gold lot already has its first custody event.');
  if (input.photoKeys.length === 0) throw new ValidationError('Take at least one photo of the whole lot before it is booked.');
  const counter = await ensureCounterLocation(tx, lot.branchId);
  const { weightToleranceMg } = await custodySettings(tx);
  const cmp = compareWeight(lot.referenceGrossMg, lot.referenceGrossMg, weightToleranceMg);
  const [e] = await tx.insert(custodyEvents).values({
    lotId: lot.id, seq: 1, kind: 'INTAKE', fromKind: 'CUSTOMER', toKind: 'LOCATION', toLocationId: counter.id, toStaffId: input.holderStaffId,
    weighedGrossMg: lot.referenceGrossMg, weightSource: 'APPRAISAL', referenceGrossMg: lot.referenceGrossMg, referenceNetMg: lot.referenceNetMg,
    differenceMg: cmp.differenceMg, toleranceMg: weightToleranceMg, withinTolerance: cmp.withinTolerance, photoKeys: [...input.photoKeys],
    deviceId: actor.deviceId ?? null, recordedBy: actor.staffId,
  }).returning({ id: custodyEvents.id });
  await tx.update(goldLots).set({ location: 'COUNTER', locationId: counter.id, holderStaffId: input.holderStaffId, lastEventSeq: 1 })
    .where(eq(goldLots.id, lot.id));
  return { eventId: e!.id, seq: 1, differenceMg: 0, toleranceMg: weightToleranceMg, withinTolerance: true, frozen: false, freezeId: null };
}

/**
 * The one weighing path (part 2). seq = last + 1; compare the weighed gross with the reference at the tolerance
 * (unset → 0); write the event; move the lot to `to`; beyond tolerance (either sign) or a photo-mismatch note →
 * freezeLotInTx in the same transaction (WEIGHT_MISMATCH / PHOTO_MISMATCH, AUDIT_MISMATCH for an audit weigh). A frozen
 * lot takes only AUDIT_WEIGH and VERIFICATION_WEIGH. Needs actor.deviceId (else ValidationError: sign in again).
 */
export async function recordCustodyEventInTx(_tx: Tx, _actor: Actor, _draft: CustodyEventDraft): Promise<RecordedCustodyEvent> {
  return notYet('recordCustodyEventInTx');
}

/**
 * Q14 (part 2): an opening lot's first event — OPENING, at `locationId` (a counter or locker of the lot's branch) held by
 * `holderStaffId`, weighed gross = the registration's gross (weight source SCALE), recorded by the confirming person.
 */
export async function recordOpeningInTx(
  _tx: Tx, _actor: Actor, _input: { lotId: string; locationId: string; holderStaffId: string; photoKeys: readonly string[] },
): Promise<RecordedCustodyEvent> {
  return notYet('recordOpeningInTx');
}

/**
 * Freezes a lot (part 2): the freeze row + gold_lots.frozen* + custody.lotFrozen items for the branch OH and every MD
 * (deduped per freeze) + audit 'custody.lot_frozen' LAST. `actor` null = the system (a weighing beyond tolerance). A lot
 * with an open freeze is left as it is ({ alreadyFrozen: true }).
 */
export async function freezeLotInTx(_tx: Tx, _actor: Actor | null, _input: FreezeInput): Promise<FreezeResult> {
  return notYet('freezeLotInTx');
}

/**
 * Refuses (part 2) a move the lot cannot make: frozen (except a VERIFICATION to its designated OH), a purpose whose
 * stage has not landed (custodyReleaseGate null → "This comes with Stage 3b / 5 / 7"), an open hand-over, a RELEASED lot.
 */
export async function assertLotMovable(_tx: Tx, _lot: LockedLot, _purpose: HandoverPurpose): Promise<void> {
  return notYet('assertLotMovable');
}

/** For 3b / 7 (part 2): refuses releasing a frozen lot, or jewels that are not in it / already released. */
export async function assertLotReleasable(_tx: Tx, _lotId: string, _jewelIds?: readonly string[]): Promise<void> {
  return notYet('assertLotReleasable');
}

/** The one input to value and position (part 2): per purity, the jewels not released — or an opening lot's lines. */
export async function lotPurityBreakdown(_db: DbOrTx, _lotId: string): Promise<PurityLine[]> {
  return notYet('lotPurityBreakdown');
}

/**
 * The release gate (part 2): which later-stage purposes are authorised for this lot. Stage 4 returns null for every
 * purpose (RETURN_TO_CUSTOMER, PLEDGE_*, TAKEOVER_COLLECTION are refused); 3b / 5 / 7 register theirs here.
 */
export async function custodyReleaseGate(
  _tx: Tx, _input: { lotId: string; purpose: HandoverPurpose; jewelIds: readonly string[] | null },
): Promise<ReleaseAuthorisation | null> {
  return notYet('custodyReleaseGate');
}

/** The consistency query (part 2): lots whose cache does not match their events / freezes. Empty = every gram traceable. */
export async function custodyConsistencyViolations(_db: DbOrTx): Promise<ConsistencyViolation[]> {
  return notYet('custodyConsistencyViolations');
}
