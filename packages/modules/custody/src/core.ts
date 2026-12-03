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
  and, asc, custodyEvents, custodyHandovers, custodyLocations, desc, eq, goldLotFreezes, goldLotOpeningLines, goldLotOpenings, goldLots, inArray,
  isNull, jewels, sql, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  FROZEN_LOT_EVENT_KINDS, PURPOSE_STAGE, compareWeight, placeAfter, type CustodyLocationKind, type CustodyParty, type FreezeCause, type HandoverPurpose,
} from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, createActionItem, getSettingStrict, isDeviceId, recordAudit, type Actor, type AuditEntryInput, type SettingKey, type SettingValue,
} from '@mmgc/platform';
import type {
  ConsistencyViolation, CustodyEventDraft, CustodySettings, FreezeInput, FreezeResult, LockedLot, PurityLine, RecordedCustodyEvent,
  ReleaseAuthorisation,
} from './types';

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
  // One read after another, never Promise.all: inside a transaction `db` is a single connection, and pg refuses
  // overlapping queries on one client (deprecated in pg 8, an error in pg 9).
  const tol = await getSettingStrict(db, 'custody.weightToleranceMg');
  const handoverAlert = await getSettingStrict(db, 'custody.handoverAlert');
  const counterToLocker = await getSettingStrict(db, 'custody.counterToLocker');
  const unfreeze = await getSettingStrict(db, 'custody.unfreeze');
  const audit = await getSettingStrict(db, 'custody.audit');
  const openingLots = await getSettingStrict(db, 'custody.openingLots');
  const transitAlert = await getSettingStrict(db, 'custody.transitAlert');
  const runnerLocation = await getSettingStrict(db, 'custody.runnerLocation');
  const syncConflict = await getSettingStrict(db, 'custody.syncConflict');
  const insuranceCheck = await getSettingStrict(db, 'insurance.check');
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

/**
 * One setting, strictly (final review minor 3): a step reads only the settings it needs, so a stored value of an
 * unrelated setting that no longer validates never blocks it (the setting read still fails closed).
 */
export function custodySetting<K extends SettingKey>(db: DbOrTx, key: K): Promise<SettingValue<K>> {
  return getSettingStrict(db, key);
}

/** The weighing tolerance alone (every weighing): unset → 0 mg with toleranceSet false; unreadable → SettingUnreadableError. */
export async function weighingTolerance(db: DbOrTx): Promise<{ weightToleranceMg: number; toleranceSet: boolean }> {
  const tol = await getSettingStrict(db, 'custody.weightToleranceMg');
  return { weightToleranceMg: tol ?? 0, toleranceSet: tol !== null };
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
  const { weightToleranceMg } = await weighingTolerance(tx);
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
 * deferFreezeAudit (final review I3): when this weighing freezes the lot, the freeze's audit row is NOT written; it is
 * returned as `freezeAudit` and the caller MUST write it (recordAudit) before its own audit row. For callers that touch
 * rows they have not locked after the weighing (the receipt's in-transit insurance check), so the audit-chain lock is
 * taken last (plan §3.3).
 */
export interface KernelOptions { deferFreezeAudit?: boolean }

/** The person's device for a custody step: the session's server-made id, else "sign in again" (never a body value). */
function deviceOf(actor: Actor): string {
  if (!isDeviceId(actor.deviceId)) {
    throw new ValidationError('Sign out and sign in again on this phone before recording gold custody (this sign-in has no device id).');
  }
  return actor.deviceId;
}

async function locationKind(tx: DbOrTx, locationId: string): Promise<{ kind: CustodyLocationKind; branchId: string; active: boolean }> {
  const [l] = await tx.select({ kind: custodyLocations.kind, branchId: custodyLocations.branchId, active: custodyLocations.active })
    .from(custodyLocations).where(eq(custodyLocations.id, locationId));
  if (!l) throw new NotFoundError('This counter or locker was not found.');
  return l;
}

/** Plain, non-personal reason stored on gold_lots.frozen_reason (the freeze row has the details). */
function frozenReason(cause: FreezeCause, differenceMg: number | null | undefined): string {
  const diff = differenceMg ? ` (${differenceMg > 0 ? '+' : ''}${differenceMg} mg)` : '';
  const what: Record<FreezeCause, string> = {
    WEIGHT_MISMATCH: 'Weight differs from the reference', PHOTO_MISMATCH: 'Photos do not match the reference', AUDIT_MISMATCH: 'Surprise audit: weight or photos differ',
    AUDIT_MISSING: 'Surprise audit: lot not found', SYNC_CONFLICT: 'Offline action conflicted', STAFF_FLAG: 'Flagged by staff',
  };
  return `${what[cause]}${diff}`;
}

/**
 * The one weighing path. Locks the lot; seq = last + 1; compares the weighed gross with the reference at the tolerance
 * (unset → 0); writes the event (recorded by the actor on their device); moves the lot to `to`; beyond tolerance (either
 * sign) or with a photo-mismatch note → freezeLotInTx in the same transaction (WEIGHT_MISMATCH / PHOTO_MISMATCH, or
 * AUDIT_MISMATCH for an audit weigh). A frozen lot takes only AUDIT_WEIGH and VERIFICATION_WEIGH (it stays frozen —
 * only an approved unfreeze lifts it). Writes no audit row of its own except the freeze's (last): the caller updates only
 * rows it already locked afterwards, then writes its audit row.
 */
export async function recordCustodyEventInTx(
  tx: Tx, actor: Actor, draft: CustodyEventDraft, opts: KernelOptions = {},
): Promise<RecordedCustodyEvent & { freezeAudit?: AuditEntryInput }> {
  const deviceId = deviceOf(actor);
  const lot = await lockLot(tx, draft.lotId);
  if (draft.photoKeys.length === 0) throw new ValidationError('Take at least one photo of the whole lot.');
  if (lot.frozen && !(FROZEN_LOT_EVENT_KINDS as readonly string[]).includes(draft.kind)) {
    throw new ConflictError(`Lot ${lot.lotNo} is frozen. It can only be weighed for verification or audit until an MD approves its unfreeze.`);
  }
  const hasOverride = draft.toleranceOverrideMg !== undefined && draft.toleranceOverrideMg !== null;
  if (hasOverride !== (draft.kind === 'COLLECTION')) {
    throw new ValidationError(draft.kind === 'COLLECTION'
      ? 'A collection from a lender is compared at the takeover collection tolerance; it is missing.'
      : 'Only a collection from a lender uses its own tolerance.');
  }
  if (draft.kind === 'COLLECTION') await assertCollectionAllowed(tx, actor, lot, draft);
  const weightToleranceMg = hasOverride ? draft.toleranceOverrideMg! : (await weighingTolerance(tx)).weightToleranceMg;
  if (!Number.isSafeInteger(weightToleranceMg) || weightToleranceMg < 0) throw new ValidationError('The tolerance must be whole milligrams.');
  const cmp = compareWeight(lot.referenceGrossMg, draft.weighedGrossMg, weightToleranceMg);
  const mismatchNote = draft.photoMismatchNote?.trim() || null;
  const seq = lot.lastEventSeq + 1;
  const geo = draft.geo;
  const [e] = await tx.insert(custodyEvents).values({
    lotId: lot.id, seq, kind: draft.kind, handoverId: draft.handoverId ?? null, auditItemId: draft.auditItemId ?? null,
    offlineActionId: draft.offlineActionId ?? null,
    fromKind: draft.from.kind, fromLocationId: draft.from.locationId, fromStaffId: draft.from.staffId,
    toKind: draft.to.kind, toLocationId: draft.to.locationId, toStaffId: draft.to.staffId,
    weighedGrossMg: draft.weighedGrossMg, weightSource: 'SCALE', referenceGrossMg: lot.referenceGrossMg, referenceNetMg: lot.referenceNetMg,
    differenceMg: cmp.differenceMg, toleranceMg: weightToleranceMg, withinTolerance: cmp.withinTolerance, photoKeys: [...draft.photoKeys],
    photoMismatch: mismatchNote !== null, photoMismatchNote: mismatchNote,
    geoStatus: geo.status, geoLat: geo.status === 'OK' ? geo.lat : null, geoLng: geo.status === 'OK' ? geo.lng : null,
    geoAccuracyM: geo.status === 'OK' ? geo.accuracyM : null,
    geoReason: geo.status === 'DENIED' || geo.status === 'UNAVAILABLE' ? geo.reason : null,
    deviceId, deviceRecordedAt: draft.deviceRecordedAt ?? null, offline: Boolean(draft.offlineActionId), recordedBy: actor.staffId,
  }).returning({ id: custodyEvents.id });
  const toKind = draft.to.kind === 'LOCATION' && draft.to.locationId ? (await locationKind(tx, draft.to.locationId)).kind : null;
  const place = placeAfter(draft.to, toKind);
  const mismatch = !cmp.withinTolerance || mismatchNote !== null;
  // Stage 5: a matching delivery to the new lender releases the lot (a mismatch freezes it instead, at the lender's side).
  // Stage 6 · E2: so does a matching delivery to the buyer of recovered gold.
  const released = (draft.kind === 'RELEASE_TO_LENDER' || draft.kind === 'RELEASE_TO_BUYER') && !mismatch && !lot.frozen ? { status: 'RELEASED' as const } : {};
  await tx.update(goldLots).set({ ...place, ...released, lastEventSeq: seq, version: sql`${goldLots.version} + 1` }).where(eq(goldLots.id, lot.id));

  let freezeId: string | null = null;
  let freezeAudit: AuditEntryInput | undefined;
  if (mismatch && !lot.frozen) {
    const cause: FreezeCause = draft.kind === 'AUDIT_WEIGH' ? 'AUDIT_MISMATCH' : !cmp.withinTolerance ? 'WEIGHT_MISMATCH' : 'PHOTO_MISMATCH';
    const f = await freezeLotInTx(tx, cause === 'PHOTO_MISMATCH' ? actor : null, {
      lotId: lot.id, cause, eventId: e!.id, handoverId: draft.handoverId ?? null, auditItemId: draft.auditItemId ?? null,
      offlineActionId: draft.offlineActionId ?? null, differenceMg: cmp.differenceMg, note: mismatchNote,
    }, { deferAudit: opts.deferFreezeAudit });
    freezeId = f.freezeId;
    freezeAudit = f.audit;
  }
  return {
    eventId: e!.id, seq, differenceMg: cmp.differenceMg, toleranceMg: weightToleranceMg, withinTolerance: cmp.withinTolerance,
    frozen: lot.frozen || mismatch, freezeId, ...(freezeAudit ? { freezeAudit } : {}),
  };
}

/**
 * Stage 5: a COLLECTION is a TAKEOVER lot's first event, recorded by the runner (on their device) who then holds it, from
 * the external lender (no hand-over), and only when a later stage's release gate authorises TAKEOVER_COLLECTION for this
 * lot (track C's takeoverReleaseGate: the takeover is paid and the lot is its own). The DB repeats each rule.
 */
async function assertCollectionAllowed(tx: Tx, actor: Actor, lot: LockedLot, draft: CustodyEventDraft): Promise<void> {
  if (lot.lastEventSeq !== 0 || lot.ownerKind !== 'TAKEOVER') throw new ValidationError('A collection from a lender is a takeover lot\'s first event.');
  if (draft.from.kind !== 'EXTERNAL_LENDER' || draft.to.kind !== 'STAFF' || draft.to.staffId !== actor.staffId || draft.handoverId) {
    throw new ValidationError('The runner who collects the gold records it, from the lender to themselves.');
  }
  if (!(await custodyReleaseGate(tx, { lotId: lot.id, purpose: 'TAKEOVER_COLLECTION', jewelIds: null }))) {
    throw new ValidationError('This takeover is not ready for its gold to be collected.');
  }
}

/**
 * Q14: an opening lot's first event — OPENING, at `locationId` (a counter or locker of the lot's branch) held by
 * `holderStaffId`, weighed gross = the lot's reference (the confirmed registration; weight source SCALE, difference 0),
 * recorded by the confirming person on their device. The lot must have been inserted in this transaction at that place.
 */
export async function recordOpeningInTx(
  tx: Tx, actor: Actor, input: { lotId: string; locationId: string; holderStaffId: string; photoKeys: readonly string[] },
): Promise<RecordedCustodyEvent> {
  const deviceId = deviceOf(actor);
  const lot = await lockLot(tx, input.lotId);
  if (lot.lastEventSeq !== 0) throw new ValidationError('This gold lot already has its first custody event.');
  if (input.photoKeys.length === 0) throw new ValidationError('Take at least one photo of the whole lot.');
  const loc = await locationKind(tx, input.locationId);
  if (loc.branchId !== lot.branchId || (loc.kind !== 'COUNTER' && loc.kind !== 'LOCKER') || !loc.active) {
    throw new ValidationError('Choose an active counter or locker of the lot\'s branch.');
  }
  const { weightToleranceMg } = await weighingTolerance(tx);
  const [e] = await tx.insert(custodyEvents).values({
    lotId: lot.id, seq: 1, kind: 'OPENING', fromKind: 'CUSTOMER', toKind: 'LOCATION', toLocationId: input.locationId, toStaffId: input.holderStaffId,
    weighedGrossMg: lot.referenceGrossMg, weightSource: 'SCALE', referenceGrossMg: lot.referenceGrossMg, referenceNetMg: lot.referenceNetMg,
    differenceMg: 0, toleranceMg: weightToleranceMg, withinTolerance: true, photoKeys: [...input.photoKeys], deviceId, recordedBy: actor.staffId,
  }).returning({ id: custodyEvents.id });
  await tx.update(goldLots).set({ location: loc.kind, locationId: input.locationId, holderStaffId: input.holderStaffId, lastEventSeq: 1 })
    .where(eq(goldLots.id, lot.id));
  return { eventId: e!.id, seq: 1, differenceMg: 0, toleranceMg: weightToleranceMg, withinTolerance: true, frozen: false, freezeId: null };
}

/**
 * Freezes a lot: the freeze row + gold_lots.frozen* + custody.lotFrozen items for the branch OH and every MD (deduped
 * per freeze) + audit 'custody.lot_frozen' as the LAST step. `actor` null = the system (a weighing beyond tolerance);
 * STAFF_FLAG and PHOTO_MISMATCH need the person. A lot with an open freeze is left as it is ({ alreadyFrozen: true }).
 * Lock order: the lot (locked here if the caller has not), then the freeze rows.
 */
export async function freezeLotInTx(
  tx: Tx, actor: Actor | null, input: FreezeInput, opts: { deferAudit?: boolean } = {},
): Promise<FreezeResult & { audit?: AuditEntryInput }> {
  const lot = await lockLot(tx, input.lotId);
  const [open] = await tx.select({ id: goldLotFreezes.id }).from(goldLotFreezes)
    .where(and(eq(goldLotFreezes.lotId, lot.id), isNull(goldLotFreezes.unfrozenAt)));
  if (open) return { freezeId: open.id, alreadyFrozen: true };
  if (input.cause === 'STAFF_FLAG' || input.cause === 'PHOTO_MISMATCH') {
    if (!actor) throw new ValidationError('A staff flag or a photo mismatch is raised by a person, not the system.');
    if ((input.note?.trim().length ?? 0) < 3) throw new ValidationError('Say what looks wrong (at least 3 characters).');
  }
  const [f] = await tx.insert(goldLotFreezes).values({
    lotId: lot.id, cause: input.cause, eventId: input.eventId ?? null, handoverId: input.handoverId ?? null, auditItemId: input.auditItemId ?? null,
    offlineActionId: input.offlineActionId ?? null, differenceMg: input.differenceMg ?? null, raisedBy: actor?.staffId ?? null, note: input.note?.trim() || null,
  }).returning({ id: goldLotFreezes.id, raisedAt: goldLotFreezes.raisedAt });
  await tx.update(goldLots).set({
    frozen: true, frozenReason: frozenReason(input.cause, input.differenceMg), frozenAt: f!.raisedAt, frozenBy: actor?.staffId ?? null,
    version: sql`${goldLots.version} + 1`,
  }).where(eq(goldLots.id, lot.id));
  const item = { kind: 'custody.lotFrozen', entityType: 'gold_lot', entityId: lot.id, href: `/custody/freezes/${f!.id}`, params: { lotNo: lot.lotNo } };
  await createActionItem(tx, { ...item, assigneeRole: 'OH', branchId: lot.branchId, dedupeKey: `custody.lotFrozen:${f!.id}:OH` });
  await createActionItem(tx, { ...item, assigneeRole: 'MD', dedupeKey: `custody.lotFrozen:${f!.id}:MD` });
  const audit: AuditEntryInput = {
    actorStaffId: actor?.staffId ?? null, action: 'custody.lot_frozen', entityType: 'gold_lot', entityId: lot.id,
    after: { freezeId: f!.id, lotNo: lot.lotNo, cause: input.cause, eventId: input.eventId ?? null, differenceMg: input.differenceMg ?? null },
    ip: actor?.ip ?? null,
  };
  // Deferred (final review I3): the caller still touches rows it has not locked (e.g. the in-transit insurance check's
  // shared items) and writes this row itself, just before its own audit row — the audit-chain lock is taken last.
  if (opts.deferAudit) return { freezeId: f!.id, alreadyFrozen: false, audit };
  await recordAudit(tx, audit);
  return { freezeId: f!.id, alreadyFrozen: false };
}

/**
 * Lifts a lot's open freeze for an approved unfreeze request (final review minor 5: only the kernel writes lot state):
 * the freeze row closed by the request, gold_lots unfrozen and — for an approved reference correction — its new
 * reference. The caller (decideUnfreeze) has locked the lot and the freeze, checked the two people and written the
 * REFERENCE_CORRECTION lot change first; the DB guards check the rest. Writes no audit row (the caller's is last).
 */
export async function unfreezeLotInTx(tx: Tx, input: {
  lotId: string; freezeId: string; requestId: string; at: Date; reference: { grossMg: number; netMg: number; photoKeys: string[] } | null;
}): Promise<void> {
  await tx.update(goldLotFreezes).set({ unfrozenByRequestId: input.requestId, unfrozenAt: input.at }).where(eq(goldLotFreezes.id, input.freezeId));
  await tx.update(goldLots).set({
    frozen: false, frozenReason: null, frozenAt: null, frozenBy: null, version: sql`${goldLots.version} + 1`,
    ...(input.reference ? { referenceGrossMg: input.reference.grossMg, referenceNetMg: input.reference.netMg, referencePhotoKeys: input.reference.photoKeys } : {}),
  }).where(eq(goldLots.id, input.lotId));
}

/**
 * Jewels of the lot released by a part release (3b) that are still physically in it: released_at set and not named by a
 * received RETURN_TO_CUSTOMER hand-over. While any wait, the lot's reference is already the kept jewels' only (final
 * review I-8), so only their hand-back may weigh the lot.
 */
export async function jewelsWaitingToLeave(tx: DbOrTx, lotId: string): Promise<string[]> {
  const released = await tx.select({ id: jewels.id }).from(jewels)
    .where(and(eq(jewels.goldLotId, lotId), sql`${jewels.releasedAt} IS NOT NULL`)).orderBy(asc(jewels.lineNo));
  if (released.length === 0) return [];
  const handed = await tx.select({ jewelIds: custodyHandovers.jewelIds }).from(custodyHandovers)
    .where(and(eq(custodyHandovers.lotId, lotId), eq(custodyHandovers.purpose, 'RETURN_TO_CUSTOMER'), inArray(custodyHandovers.status, ['RECEIVED', 'RECEIVED_FROZEN'])));
  const gone = new Set(handed.flatMap((h) => h.jewelIds ?? []));
  return released.map((j) => j.id).filter((id) => !gone.has(id));
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
  const x = new Set(a);
  return x.size === new Set(b).size && b.every((id) => x.has(id));
};

/**
 * Refuses a move the lot cannot make (call it with the lot locked): RELEASED; a purpose whose stage has not landed
 * (custodyReleaseGate null → "This comes with Stage 3b / 5 / 7"); frozen except a VERIFICATION (the DB also requires the
 * designated OH); a VERIFICATION of a lot that is not frozen; an open hand-over already waiting.
 *
 * Final review C-3: a RETURN_TO_CUSTOMER names what leaves (`jewelIds`, null = the whole lot) and the gate must
 * authorise exactly that. I-8: while part-released jewels wait to be handed back, no other move weighs the lot.
 */
export async function assertLotMovable(tx: Tx, lot: LockedLot, purpose: HandoverPurpose, jewelIds: readonly string[] | null = null): Promise<void> {
  if (lot.status === 'RELEASED') throw new ConflictError(`Lot ${lot.lotNo} has been released; it is no longer in custody.`);
  const stage = PURPOSE_STAGE[purpose];
  if (stage !== '4') {
    const auth = await custodyReleaseGate(tx, { lotId: lot.id, purpose, jewelIds });
    if (!auth) {
      if (purpose === 'RETURN_TO_CUSTOMER' && (await custodyReleaseGate(tx, { lotId: lot.id, purpose, jewelIds: null }))) {
        throw new ConflictError(`That is not what may be handed back from lot ${lot.lotNo} now. Open the loan's hand-back page again.`);
      }
      throw new ValidationError(`This comes with Stage ${stage}.`);
    }
    if (purpose === 'RETURN_TO_CUSTOMER' && (jewelIds === null ? auth.jewelIds !== null : auth.jewelIds === null || !sameSet(auth.jewelIds, jewelIds))) {
      throw new ConflictError(`That is not what may be handed back from lot ${lot.lotNo} now. Open the loan's hand-back page again.`);
    }
  } else if (jewelIds !== null) {
    throw new ValidationError('Only a hand-back to the customer names jewels.');
  }
  if (lot.frozen && purpose !== 'VERIFICATION') {
    throw new ConflictError(`Lot ${lot.lotNo} is frozen. It moves only to the OH who designated its verification.`);
  }
  if (!lot.frozen && purpose === 'VERIFICATION') throw new ValidationError('Only a frozen lot is handed over for verification.');
  if (purpose !== 'RETURN_TO_CUSTOMER' && (await jewelsWaitingToLeave(tx, lot.id)).length > 0) {
    throw new ConflictError(`Lot ${lot.lotNo} has jewels released by a part release that are still waiting to be handed back to the customer. Hand them back first; then the lot can move.`);
  }
  const [pending] = await tx.select({ ref: custodyHandovers.ref }).from(custodyHandovers)
    .where(and(eq(custodyHandovers.lotId, lot.id), eq(custodyHandovers.status, 'PENDING_RECEIPT')));
  if (pending) throw new ConflictError(`Lot ${lot.lotNo} already has hand-over ${pending.ref} waiting to be received.`);
}

/** For 3b / 7: refuses releasing a frozen or released lot, or jewels that are not in it or already released. Locks the lot. */
export async function assertLotReleasable(tx: Tx, lotId: string, jewelIds?: readonly string[]): Promise<void> {
  const lot = await lockLot(tx, lotId);
  if (lot.frozen) throw new ConflictError(`Lot ${lot.lotNo} is frozen; nothing can be released until an MD approves its unfreeze.`);
  if (lot.status === 'RELEASED') throw new ConflictError(`Lot ${lot.lotNo} has already been released.`);
  if (jewelIds && jewelIds.length) {
    const ids = [...new Set(jewelIds)];
    const rows = await tx.select({ id: jewels.id }).from(jewels)
      .where(and(inArray(jewels.id, ids), eq(jewels.goldLotId, lot.id), isNull(jewels.releasedAt)));
    if (rows.length !== ids.length) throw new ValidationError('Some of those jewels are not in this lot or were released already.');
  }
}

/**
 * The one input to value and position: per purity (highest first), the jewels of the lot not released — or, for an
 * opening lot (Q14), its confirmed opening lines.
 */
export async function lotPurityBreakdown(db: DbOrTx, lotId: string): Promise<PurityLine[]> {
  const [opening] = await db.select({ id: goldLotOpenings.id }).from(goldLotOpenings)
    .where(and(eq(goldLotOpenings.lotId, lotId), eq(goldLotOpenings.status, 'CONFIRMED')));
  if (opening) {
    const lines = await db.select().from(goldLotOpeningLines).where(eq(goldLotOpeningLines.openingId, opening.id)).orderBy(desc(goldLotOpeningLines.purityPpt));
    return lines.map((l) => ({ purityPpt: l.purityPpt, grossMg: l.grossMg, netMg: l.netMg, jewelCount: l.jewelCount }));
  }
  const rows = await db
    .select({
      purityPpt: jewels.purityPpt, grossMg: sql<string>`sum(${jewels.grossMg})`, netMg: sql<string>`sum(${jewels.netMg})`, jewelCount: sql<string>`count(*)`,
    })
    .from(jewels).where(and(eq(jewels.goldLotId, lotId), isNull(jewels.releasedAt))).groupBy(jewels.purityPpt).orderBy(desc(jewels.purityPpt));
  return rows.map((r) => ({ purityPpt: r.purityPpt, grossMg: Number(r.grossMg), netMg: Number(r.netMg), jewelCount: Number(r.jewelCount) }));
}

/** A later stage's release check (3b: lending's servicingReleaseGate). */
export type ReleaseGate = (
  tx: Tx, input: { lotId: string; purpose: HandoverPurpose; jewelIds: readonly string[] | null },
) => Promise<ReleaseAuthorisation | null>;
const releaseGates: ReleaseGate[] = [];

/**
 * Registers a later stage's release gate. This file never imports @mmgc/lending (see the header), so the package index
 * (src/index.ts, which may) registers 3b's servicingReleaseGate when @mmgc/custody is loaded. Idempotent.
 */
export function registerReleaseGate(gate: ReleaseGate): void {
  if (!releaseGates.includes(gate)) releaseGates.push(gate);
}

/**
 * Final review C-3: what the later stage records when a RETURN_TO_CUSTOMER of the whole lot is received within
 * tolerance (3b: the CLOSURE_RELEASE lot change and the lot RELEASED, in the receipt's transaction, the lot locked).
 */
export type ReleaseRecorder = (tx: Tx, actor: Actor, input: { lotId: string; handoverId: string; handoverRef: string }) => Promise<void>;
let releaseRecorder: ReleaseRecorder | null = null;
/** Registered by the package index next to the gate (this file never imports @mmgc/lending). */
export function registerReleaseRecorder(fn: ReleaseRecorder): void {
  releaseRecorder = fn;
}
/** Runs the registered recorder; refuses (rolls the receipt back) when none is registered, never leaves the lot half released. */
/** Stage 5 D: what a received TAKEOVER_FUNDING_DELIVERY does to the funding (registered by @mmgc/takeovers). */
export type DeliveryRecorder = (tx: Tx, actor: Actor, input: { lotId: string; handoverId: string }) => Promise<void>;
let deliveryRecorder: DeliveryRecorder | null = null;
export function registerDeliveryRecorder(fn: DeliveryRecorder): void {
  deliveryRecorder = fn;
}
/** Stage 6 · E2: what a received RECOVERY_SALE_DELIVERY does to the sale (registered by @mmgc/collection). */
let buyerDeliveryRecorder: DeliveryRecorder | null = null;
export function registerBuyerDeliveryRecorder(fn: DeliveryRecorder): void {
  buyerDeliveryRecorder = fn;
}
export async function recordBuyerDelivery(tx: Tx, actor: Actor, input: { lotId: string; handoverId: string }): Promise<void> {
  if (!buyerDeliveryRecorder) throw new Error('recordBuyerDelivery: no recorder is registered (registerBuyerDeliveryRecorder)');
  await buyerDeliveryRecorder(tx, actor, input);
}
export async function recordFundingDelivery(tx: Tx, actor: Actor, input: { lotId: string; handoverId: string }): Promise<void> {
  if (!deliveryRecorder) throw new Error('recordFundingDelivery: no delivery recorder is registered (registerDeliveryRecorder)');
  await deliveryRecorder(tx, actor, input);
}

/** Stage 5 C: the runner's queued collection from another lender, replayed by the sync (registered by @mmgc/takeovers). */
export type CollectionRecorder = (tx: Tx, actor: Actor, input: {
  takeoverId: string; lotId: string; weighedGrossMg: number; photoKeys: string[]; weighedOutside: boolean; geo: unknown; clientActionId: string; deviceRecordedAt: string;
}) => Promise<{ lotId: string; eventId: string; lotNo: string | null }>;
let collectionRecorder: CollectionRecorder | null = null;
export function registerCollectionRecorder(fn: CollectionRecorder): void {
  collectionRecorder = fn;
}
export function registeredCollectionRecorder(): CollectionRecorder | null {
  return collectionRecorder;
}

/** Stage 5 C: what a takeover lot's hand-back to the customer does (after a back-out repayment; registered by @mmgc/takeovers). */
export type TakeoverReturnRecorder = (tx: Tx, actor: Actor, input: { lotId: string; handoverId: string; handoverRef: string }) => Promise<void>;
let takeoverReturnRecorder: TakeoverReturnRecorder | null = null;
export function registerTakeoverReturnRecorder(fn: TakeoverReturnRecorder): void {
  takeoverReturnRecorder = fn;
}
export async function recordTakeoverReturn(tx: Tx, actor: Actor, input: { lotId: string; handoverId: string; handoverRef: string }): Promise<void> {
  if (!takeoverReturnRecorder) throw new Error('recordTakeoverReturn: no takeover return recorder is registered (registerTakeoverReturnRecorder)');
  await takeoverReturnRecorder(tx, actor, input);
}

/** Stage 7 · B: what the pledge records when its gold reaches the institution or comes back from it (in the receipt's transaction). */
export type PledgeCustodyRecorder = (tx: Tx, actor: Actor, input: { lotId: string; handoverId: string; handoverRef: string; purpose: 'PLEDGE_DELIVERY' | 'PLEDGE_COLLECTION' }) => Promise<void>;
let pledgeCustodyRecorder: PledgeCustodyRecorder | null = null;
export function registerPledgeCustodyRecorder(fn: PledgeCustodyRecorder): void {
  pledgeCustodyRecorder = fn;
}
export async function recordPledgeCustody(tx: Tx, actor: Actor, input: Parameters<PledgeCustodyRecorder>[2]): Promise<void> {
  if (!pledgeCustodyRecorder) throw new Error('recordPledgeCustody: no pledge recorder is registered (registerPledgeCustodyRecorder)');
  await pledgeCustodyRecorder(tx, actor, input);
}

export async function recordWholeLotRelease(tx: Tx, actor: Actor, input: { lotId: string; handoverId: string; handoverRef: string }): Promise<void> {
  if (!releaseRecorder) throw new Error('recordWholeLotRelease: no release recorder is registered (registerReleaseRecorder)');
  await releaseRecorder(tx, actor, input);
}

/**
 * lotPurityBreakdown for many lots in two queries (integration E, for track D's position — one call per lot was correct
 * but slow for thousands of lots): the confirmed opening lines of opening lots, then the jewels not released of the rest.
 * The same rules and order as lotPurityBreakdown (purity descending); every id gets an entry ([] when none).
 */
export async function lotPurityBreakdowns(db: DbOrTx, lotIds: readonly string[]): Promise<Map<string, PurityLine[]>> {
  const out = new Map<string, PurityLine[]>();
  const ids = [...new Set(lotIds)];
  if (!ids.length) return out;
  for (const id of ids) out.set(id, []);
  const openingLines = await db.select({
    lotId: goldLotOpenings.lotId, purityPpt: goldLotOpeningLines.purityPpt, grossMg: goldLotOpeningLines.grossMg, netMg: goldLotOpeningLines.netMg,
    jewelCount: goldLotOpeningLines.jewelCount,
  }).from(goldLotOpeningLines).innerJoin(goldLotOpenings, eq(goldLotOpenings.id, goldLotOpeningLines.openingId))
    .where(and(inArray(goldLotOpenings.lotId, ids), eq(goldLotOpenings.status, 'CONFIRMED')))
    .orderBy(asc(goldLotOpenings.lotId), desc(goldLotOpeningLines.purityPpt));
  const opened = new Set<string>();
  for (const l of openingLines) {
    opened.add(l.lotId!);
    out.get(l.lotId!)!.push({ purityPpt: l.purityPpt, grossMg: l.grossMg, netMg: l.netMg, jewelCount: l.jewelCount });
  }
  const rest = ids.filter((id) => !opened.has(id));
  if (rest.length) {
    const rows = await db.select({
      lotId: jewels.goldLotId, purityPpt: jewels.purityPpt, grossMg: sql<string>`sum(${jewels.grossMg})`, netMg: sql<string>`sum(${jewels.netMg})`,
      jewelCount: sql<string>`count(*)`,
    }).from(jewels).where(and(inArray(jewels.goldLotId, rest), isNull(jewels.releasedAt)))
      .groupBy(jewels.goldLotId, jewels.purityPpt).orderBy(asc(jewels.goldLotId), desc(jewels.purityPpt));
    for (const r of rows) {
      out.get(r.lotId!)!.push({ purityPpt: r.purityPpt, grossMg: Number(r.grossMg), netMg: Number(r.netMg), jewelCount: Number(r.jewelCount) });
    }
  }
  return out;
}

/**
 * The release gate: what a later stage authorises for this lot and purpose (3b closure / part release / purchase →
 * RETURN_TO_CUSTOMER; Stage 5 TAKEOVER_COLLECTION; Stage 7 PLEDGE_*). Stage 4 itself authorises nothing: with no gate
 * registered every purpose is null, so those hand-overs are refused ("This comes with Stage …"). The first registered
 * gate that authorises wins (3b registers servicingReleaseGate, which answers RETURN_TO_CUSTOMER only).
 */
export async function custodyReleaseGate(
  tx: Tx, input: { lotId: string; purpose: HandoverPurpose; jewelIds: readonly string[] | null },
): Promise<ReleaseAuthorisation | null> {
  for (const gate of releaseGates) {
    const a = await gate(tx, input);
    if (a) return a;
  }
  return null;
}

/**
 * The consistency query (the same rules as the DB's deferred trigger, over every lot): a first event of kind INTAKE /
 * OPENING / COLLECTION, no gap in seq, last_event_seq = the last event, the place = the last event's to-side, frozen ⇔ an
 * open freeze. Empty = every gram traceable. Integration and the gate run it.
 */
export async function custodyConsistencyViolations(db: DbOrTx): Promise<ConsistencyViolation[]> {
  const r = await db.execute(sql`
    WITH ev AS (SELECT lot_id, count(*) AS n, max(seq) AS m FROM custody_events GROUP BY lot_id),
         last AS (SELECT DISTINCT ON (lot_id) lot_id, seq, to_kind::text AS to_kind, to_location_id, to_staff_id
                    FROM custody_events ORDER BY lot_id, seq DESC),
         first AS (SELECT lot_id, kind::text AS kind FROM custody_events WHERE seq = 1)
    SELECT g.id AS lot_id, g.lot_no, CASE
        WHEN f.kind IS NULL OR f.kind NOT IN ('INTAKE', 'OPENING', 'COLLECTION') THEN 'NO_FIRST_EVENT'
        WHEN ev.n <> ev.m THEN 'SEQ_GAP'
        WHEN l.seq <> g.last_event_seq THEN 'LAST_SEQ'
        WHEN NOT (CASE l.to_kind
                    WHEN 'LOCATION' THEN g.location::text = loc.kind::text AND g.location_id = l.to_location_id AND g.holder_staff_id IS NOT DISTINCT FROM l.to_staff_id
                    WHEN 'STAFF' THEN g.location::text = 'STAFF' AND g.location_id IS NULL AND g.holder_staff_id = l.to_staff_id
                    ELSE g.location::text = l.to_kind AND g.location_id IS NULL AND g.holder_staff_id IS NULL END) THEN 'PLACE'
        WHEN g.frozen <> EXISTS (SELECT 1 FROM gold_lot_freezes z WHERE z.lot_id = g.id AND z.unfrozen_at IS NULL) THEN 'FROZEN_FLAG'
      END AS problem
      FROM gold_lots g
      LEFT JOIN ev ON ev.lot_id = g.id
      LEFT JOIN last l ON l.lot_id = g.id
      LEFT JOIN first f ON f.lot_id = g.id
      LEFT JOIN custody_locations loc ON loc.id = l.to_location_id
  `);
  return (r.rows as { lot_id: string; lot_no: string; problem: ConsistencyViolation['problem'] | null }[])
    .filter((x) => x.problem !== null)
    .map((x) => ({ lotId: x.lot_id, lotNo: x.lot_no, problem: x.problem! }));
}

/** A party on the lot's current place (the from-side of its next event): its counter / locker with `staffId`, or its holder. */
export function partyAtLot(lot: LockedLot, staffAtLocation: string | null): CustodyParty {
  if (lot.location === 'COUNTER' || lot.location === 'LOCKER') return { kind: 'LOCATION', locationId: lot.locationId, staffId: staffAtLocation };
  if (lot.location === 'STAFF') return { kind: 'STAFF', locationId: null, staffId: lot.holderStaffId };
  return { kind: lot.location === 'CUSTOMER' || lot.location === 'EXTERNAL_LENDER' || lot.location === 'EXTERNAL_BUYER' ? lot.location : 'INSTITUTION', locationId: null, staffId: null };
}
