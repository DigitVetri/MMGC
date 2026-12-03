// Owner: Stage 4 track A (hand-over chain). Two people, two phones (decision 28 Nov): the giver starts a hand-over on
// their phone; another person re-weighs, photographs and confirms on theirs. Every weighing goes through the kernel
// (recordCustodyEventInTx), which freezes the lot in the same transaction on any difference beyond the tolerance (or a
// photo-mismatch flag) — a mismatch is a normal result (RECEIVED_FROZEN), never an exception: the gold is with the
// receiver, frozen.
//
// Lock order (binding): the hand-over row → the gold lot (lockLot) → freeze rows (kernel) → counters → audit row last.
// A receipt onto the road also runs D's checkTransitCover (reads + its own check rows / items) before the audit row.
// Action items are created / closed BEFORE the kernel call. The receipt defers the kernel's freeze audit row
// (deferFreezeAudit) and writes it after the insurance check, just before its own: the audit-chain lock is taken last
// (final review I3 — two pickups at once, one freezing, deadlocked otherwise).
import {
  alias, and, asc, custodyHandovers, custodyLocations, desc, eq, goldLotFreezes, goldLots, inArray, isNull, loans, staff, sql, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  PURPOSE_EVENT_KIND, cancelHandoverInputSchema, findHandoverLeg, isCustodyPhotoKey, receiveHandoverInputSchema, startHandoverInputSchema,
  type CustodyParty, type HandoverPurpose, type Role,
} from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, createActionItem, parseInput,
  recordAudit, rolesWith, type Actor,
} from '@mmgc/platform';
import {
  checkGeo, isRunnerOnly, isUniqueViolation, uniqueConstraint, mayReceiveAt, nextHandoverRef, pendingForMe, raiseLocationUnavailable, requireDevice, staffInfo,
} from './a-common';
import { assertLotMovable, custodyReleaseGate, custodySetting, lockLot, partyAtLot, recordBuyerDelivery, recordCustodyEventInTx, recordPledgeCustody, recordFundingDelivery, recordTakeoverReturn, recordWholeLotRelease, weighingTolerance } from './core';
import { checkTransitCover } from './insurance-check';
import type { HandoverRow, LockedLot, LotRow, MyHandovers, ReceivedHandover, StartedHandover } from './types';

const ROW_LIMIT = 200;

/** The items that wait on an open hand-over (pending for the receiver; the watch's reminder and OH levels). */
const handoverItemKeys = (id: string) => [`custody.handoverPending:${id}`, `custody.handoverOverdue:${id}:RECEIVER`, `custody.handoverOverdue:${id}:OH`];
async function closeHandoverItems(db: DbOrTx, id: string, by: string): Promise<void> {
  for (const k of handoverItemKeys(id)) await completeActionItemsByDedupeKey(db, k, by);
}

async function locationRow(db: DbOrTx, id: string) {
  const [l] = await db.select().from(custodyLocations).where(eq(custodyLocations.id, id));
  if (!l) throw new NotFoundError('This counter or locker was not found.');
  return l;
}

/**
 * Who gives: the lot's place with the person giving there. At a counter / locker: anyone who may give at that branch
 * (Q15 — they become the accountable giver), but not a field runner, who gives only what they carry. With a person:
 * only that person.
 */
async function giverSide(db: DbOrTx, actor: Actor, lot: LockedLot): Promise<{ from: CustodyParty; branchId: string }> {
  if (lot.location === 'COUNTER' || lot.location === 'LOCKER') {
    const loc = await locationRow(db, lot.locationId!);
    if (isRunnerOnly(actor, 'custody.handover.give')) throw new ForbiddenError('You can hand over only gold you carry.');
    if (!can(actor, 'custody.handover.give', { branchId: loc.branchId })) throw new ForbiddenError(`Lot ${lot.lotNo} is at another branch.`);
    return { from: partyAtLot(lot, actor.staffId), branchId: loc.branchId };
  }
  if (lot.location === 'STAFF') {
    if (lot.holderStaffId !== actor.staffId) throw new ForbiddenError(`Only the person carrying lot ${lot.lotNo} can hand it over.`);
    return { from: partyAtLot(lot, actor.staffId), branchId: lot.branchId };
  }
  // Stage 7 · B: gold at an institution is collected by a hand-over a Banker starts there (PLEDGE_COLLECTION — the only
  // leg from an institution; the pledge's release gate and the DB decide whether it may come back).
  if (lot.location === 'INSTITUTION') {
    if (!can(actor, 'custody.handover.give', { branchId: lot.branchId })) throw new ForbiddenError(`Lot ${lot.lotNo} belongs to another branch.`);
    return { from: partyAtLot(lot, null), branchId: lot.branchId };
  }
  throw new ConflictError(`Lot ${lot.lotNo} is not held by MMGC staff.`);
}

/** Every key is exactly a custody photo key of this lot and one scope (never a prefix check). Returns that scope. */
function photoScope(lotId: string, keys: readonly string[]): string | null {
  if (keys.length === 0) return null;
  const scope = /^vault\/gold-lots\/[^/]+\/custody\/([^/]+)\//.exec(keys[0]!)?.[1] ?? '';
  if (!keys.every((k) => isCustodyPhotoKey(lotId, scope, k)) || new Set(keys).size !== keys.length) {
    throw new ValidationError('Those photos do not belong to this hand-over. Take them again.', { giverPhotoKeys: 'Take the photos again' });
  }
  return scope;
}

/**
 * custody.handover.give — the giver starts a hand-over on their own phone (startHandoverInputSchema): giver = the holder
 * of record, or anyone at the lot's counter / locker (Q15); leg allowed by HANDOVER_LEGS; GPS per leg and
 * custody.runnerLocation; refused on a frozen lot except a VERIFICATION to the designated OH; purposes of later stages
 * refused (custodyReleaseGate). Raises custody.handoverPending for the receiver (person or role at the destination).
 * Lock order: lot → counters (HO ref) → audit last. I6: keyed; replay returns the stored result.
 */
export async function startHandover(db: DbOrTx, actor: Actor, input: unknown): Promise<StartedHandover> {
  assertCan(actor, 'custody.handover.give');
  const v = parseInput(startHandoverInputSchema, input);
  const deviceId = requireDevice(actor);
  return db.transaction(async (tx) => {
    if (v.clientActionId) {
      // C (offline start): a replay of the same client action is the hand-over it already made.
      const [prev] = await tx.select({ id: custodyHandovers.id, ref: custodyHandovers.ref, lotId: custodyHandovers.lotId, by: custodyHandovers.fromStaffId })
        .from(custodyHandovers).where(eq(custodyHandovers.clientActionId, v.clientActionId));
      if (prev) {
        if (prev.by !== actor.staffId || prev.lotId !== v.lotId) throw new ConflictError('This offline action was already used for another hand-over.');
        return { handoverId: prev.id, ref: prev.ref, status: 'PENDING_RECEIPT' as const };
      }
    }
    const lot = await lockLot(tx, v.lotId);
    await assertLotMovable(tx, lot, v.purpose, v.jewelIds);
    const { from, branchId: fromBranchId } = await giverSide(tx, actor, lot);
    const leg = findHandoverLeg(v.purpose, from.kind, v.to.kind);
    if (!leg) throw new ValidationError('Gold cannot be handed over that way.', { to: 'Choose another receiver' });

    // The receiving side.
    let toLocationId: string | null = null;
    const toStaffId: string | null = v.to.staffId;
    let toRole: Role | null = v.to.role;
    let receiverBranchId: string | null = null;
    if (v.to.kind === 'LOCATION') {
      const loc = await locationRow(tx, v.to.locationId!);
      if (!loc.active || (loc.kind !== 'COUNTER' && loc.kind !== 'LOCKER')) throw new ValidationError('That counter or locker is not in use.', { to: 'Choose another' });
      if (from.kind === 'LOCATION' && loc.id === from.locationId) throw new ValidationError(`Lot ${lot.lotNo} is already there.`, { to: 'Choose another place' });
      // Gold changes branch only with a person carrying it (a STAFF leg, recorded with GPS) — never counter to counter.
      if (from.kind === 'LOCATION' && loc.branchId !== fromBranchId) {
        throw new ValidationError('Gold goes to another branch only with a person carrying it: hand it to the runner first.', { to: 'Choose a person' });
      }
      toLocationId = loc.id;
      receiverBranchId = loc.branchId;
    } else {
      toRole = null;
    }
    if (toStaffId === actor.staffId) throw new ValidationError('Hand the gold to another person: they confirm it on their own phone.', { to: 'Choose another person' });
    if (toStaffId) {
      const s = (await staffInfo(tx, [toStaffId])).get(toStaffId);
      if (!s) throw new NotFoundError('That person was not found.');
      if (!mayReceiveAt(s, receiverBranchId)) throw new ValidationError(`${s.name} cannot receive gold there.`, { to: 'Choose another person' });
      if (toRole && !s.roles.includes(toRole)) toRole = null;
    } else if (!toRole || !rolesWith('custody.handover.receive').includes(toRole)) {
      throw new ValidationError('That role cannot receive gold.', { to: 'Choose who receives it' });
    }
    if (v.purpose === 'VERIFICATION') {
      const [f] = await tx.select({ by: goldLotFreezes.verificationDesignatedBy }).from(goldLotFreezes)
        .where(and(eq(goldLotFreezes.lotId, lot.id), isNull(goldLotFreezes.unfrozenAt)));
      if (!f?.by) throw new ConflictError(`An OH must first choose to verify lot ${lot.lotNo}.`);
      if (v.to.kind !== 'STAFF' || toStaffId !== f.by) throw new ValidationError(`Lot ${lot.lotNo} goes to the OH who chose to verify it.`, { to: 'Choose that OH' });
    }
    // Only what this step needs (final review minor 3).
    const settings = { runnerLocation: await custodySetting(tx, 'custody.runnerLocation') };
    const geo = checkGeo(leg, v.geo, settings);
    const scope = photoScope(lot.id, v.giverPhotoKeys);

    const ref = await nextHandoverRef(tx);
    let id: string;
    try {
      const [h] = await tx.insert(custodyHandovers).values({
        ...(scope ? { id: scope } : {}), ref, lotId: lot.id, purpose: v.purpose,
        fromKind: from.kind, fromLocationId: from.locationId, fromStaffId: actor.staffId,
        toKind: v.to.kind, toLocationId, toStaffId, toRole, giverDeviceId: deviceId,
        startGeoStatus: geo.geo.status, startGeoLat: geo.geo.status === 'OK' ? geo.geo.lat : null, startGeoLng: geo.geo.status === 'OK' ? geo.geo.lng : null,
        startGeoAccuracyM: geo.geo.status === 'OK' ? geo.geo.accuracyM : null,
        startGeoReason: geo.geo.status === 'DENIED' || geo.geo.status === 'UNAVAILABLE' ? geo.geo.reason : null,
        giverPhotoKeys: [...v.giverPhotoKeys], jewelIds: v.jewelIds ? [...v.jewelIds] : null, referenceGrossMg: lot.referenceGrossMg, referenceNetMg: lot.referenceNetMg,
        clientActionId: v.clientActionId, deviceRecordedAt: v.deviceRecordedAt ? new Date(v.deviceRecordedAt) : null,
      }).returning({ id: custodyHandovers.id });
      id = h!.id;
    } catch (e) {
      // Name the clash (review A-m5): the photo scope (the new id) is taken, another hand-over of this lot started at the
      // same moment, or the same offline step was applied by a concurrent send.
      if (isUniqueViolation(e)) {
        const c = uniqueConstraint(e);
        if (c === 'custody_handovers_one_open_per_lot') throw new ConflictError(`Lot ${lot.lotNo} already has a hand-over waiting to be received.`);
        if (c?.includes('client_action')) throw new ConflictError('This offline step is being applied by another send. Try again.');
        throw new ConflictError('These photos were already used for another hand-over. Take them again.');
      }
      throw e;
    }

    await createActionItem(tx, {
      kind: 'custody.handoverPending', ...(toStaffId ? { assigneeStaffId: toStaffId } : { assigneeRole: toRole!, branchId: receiverBranchId }),
      entityType: 'custody_handover', entityId: id, href: `/custody/handovers/${id}`, params: { ref, lotNo: lot.lotNo },
      dedupeKey: `custody.handoverPending:${id}`,
    });
    if (geo.alert) await raiseLocationUnavailable(tx, lot, id, 'start');
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.handover_started', entityType: 'custody_handover', entityId: id,
      after: {
        ref, lotId: lot.id, lotNo: lot.lotNo, purpose: v.purpose, fromKind: from.kind, fromLocationId: from.locationId, toKind: v.to.kind, toLocationId,
        toStaffId, toRole, geoStatus: geo.geo.status, giverPhotoKeys: v.giverPhotoKeys, offline: Boolean(v.clientActionId),
      },
      ip: actor.ip,
    });
    return { handoverId: id, ref, status: 'PENDING_RECEIPT' as const };
  });
}

/** Locks a hand-over row (the first lock of a receipt or a cancellation). */
async function lockHandover(tx: Tx, id: string) {
  const [h] = await tx.select().from(custodyHandovers).where(eq(custodyHandovers.id, id)).for('update');
  if (!h) throw new NotFoundError('This hand-over was not found.');
  return h;
}

function notPending(h: { ref: string; status: string }): ConflictError {
  return new ConflictError(h.status === 'CANCELLED' ? `Hand-over ${h.ref} was cancelled.` : `Hand-over ${h.ref} was already received.`);
}

/**
 * custody.handover.receive — another person, on another device (actor.deviceId), re-weighs the gross, photographs
 * (≥ 1 photo via /custody/photos) and confirms (receiveHandoverInputSchema). Kernel recordCustodyEventInTx; a mismatch
 * returns RECEIVED_FROZEN (never throws for it). Lock order: hand-over → lot → freeze rows → audit last.
 */
export async function receiveHandover(db: DbOrTx, actor: Actor, input: unknown): Promise<ReceivedHandover> {
  assertCan(actor, 'custody.handover.receive');
  const v = parseInput(receiveHandoverInputSchema, input);
  const deviceId = requireDevice(actor);
  return db.transaction(async (tx) => {
    const h = await lockHandover(tx, v.handoverId);
    if (h.status !== 'PENDING_RECEIPT') throw notPending(h);
    if (h.fromStaffId === actor.staffId) throw new ValidationError('You started this hand-over: another person must receive it on their own phone.');
    if (h.giverDeviceId === deviceId) throw new ValidationError('Receive the gold on your own phone, not on the giver\'s.');
    let receiverBranchId: string | null = null;
    if (h.toLocationId) receiverBranchId = (await locationRow(tx, h.toLocationId)).branchId;
    if (h.toStaffId) {
      if (h.toStaffId !== actor.staffId) throw new ForbiddenError(`Hand-over ${h.ref} is for another person.`);
    } else if (!h.toRole || !actor.roles.includes(h.toRole) || !can(actor, 'custody.handover.receive', receiverBranchId ? { branchId: receiverBranchId } : {})) {
      throw new ForbiddenError(`Hand-over ${h.ref} is for another person.`);
    }
    if (h.purpose === 'VERIFICATION') assertCan(actor, 'custody.verify');
    const lot = await lockLot(tx, h.lotId);
    if (!v.photoKeys.every((k) => isCustodyPhotoKey(lot.id, h.id, k)) || new Set(v.photoKeys).size !== v.photoKeys.length) {
      throw new ValidationError('Those photos do not belong to this hand-over. Take them again.', { photoKeys: 'Take the photos again' });
    }
    // The receiver photographs (review A-m1): the giver's photos share the hand-over's scope but are never the receipt's.
    if (v.photoKeys.some((k) => h.giverPhotoKeys.includes(k))) {
      throw new ValidationError('Take your own photos of the lot: the giver\'s photos cannot be used for the receipt.', { photoKeys: 'Take your own photos' });
    }
    const leg = findHandoverLeg(h.purpose, h.fromKind, h.toKind);
    if (!leg) throw new ConflictError('This hand-over can no longer be received.');
    // Only what this step needs (final review minor 3).
    const settings = { runnerLocation: await custodySetting(tx, 'custody.runnerLocation') };
    const geo = checkGeo(leg, v.geo, settings);
    const toKindOfLocation = h.toLocationId ? (await locationRow(tx, h.toLocationId)).kind : null;
    const fromKindOfLocation = h.fromLocationId ? (await locationRow(tx, h.fromLocationId)).kind : null;

    // Items first (see the lock-order note at the top): the hand-over's own, the counter ones when the lot leaves the
    // counter, the "put it in a locker" one when it arrives at a counter, the OH's no-location alert.
    await closeHandoverItems(tx, h.id, actor.staffId);
    // A part release's hand-back leaves the lot where it is (C-3): its counter items stay.
    if (!(h.purpose === 'RETURN_TO_CUSTOMER' && h.jewelIds !== null) && fromKindOfLocation === 'COUNTER' && toKindOfLocation !== 'COUNTER') {
      await completeActionItemsByDedupeKey(tx, `custody.toLocker:${lot.id}`, actor.staffId);
      await completeActionItemsByDedupeKey(tx, `custody.counterOverdue:${lot.id}`, actor.staffId);
    }
    if (toKindOfLocation === 'COUNTER' && fromKindOfLocation !== 'COUNTER') {
      await createActionItem(tx, {
        kind: 'custody.toLocker', assigneeStaffId: actor.staffId, entityType: 'gold_lot', entityId: lot.id, href: `/custody/lots/${lot.id}`,
        params: { lotNo: lot.lotNo }, dedupeKey: `custody.toLocker:${lot.id}`,
      });
    }
    if (geo.alert) await raiseLocationUnavailable(tx, lot, h.id, 'receive');

    // Final review C-3: a hand-back is received only while 3b still authorises exactly what it names (the loan may
    // have changed since the start: cancel it then).
    if (h.purpose === 'RETURN_TO_CUSTOMER') {
      const auth = await custodyReleaseGate(tx, { lotId: lot.id, purpose: h.purpose, jewelIds: h.jewelIds });
      const exact = auth && (h.jewelIds === null ? auth.jewelIds === null
        : auth.jewelIds !== null && auth.jewelIds.length === new Set(h.jewelIds).size && h.jewelIds.every((j) => auth.jewelIds!.includes(j)));
      if (!exact) throw new ConflictError(`Hand-back ${h.ref} is no longer allowed for lot ${lot.lotNo}. The giver must cancel it.`);
    }
    const partial = h.purpose === 'RETURN_TO_CUSTOMER' && h.jewelIds !== null;
    // Stage 7 · B: from an institution, no MMGC person stands on the from-side (the Banker only started it).
    const from: CustodyParty = { kind: h.fromKind, locationId: h.fromLocationId, staffId: h.fromKind === 'INSTITUTION' ? null : h.fromStaffId };
    // A part release's jewels leave; the lot (the jewels kept) stays where it is with its holder, and the witness weighs
    // what stays against the lot's reference (already the kept jewels' since the part release).
    const to: CustodyParty = partial
      ? (lot.location === 'STAFF' ? { kind: 'STAFF', locationId: null, staffId: lot.holderStaffId } : { kind: 'LOCATION', locationId: lot.locationId, staffId: lot.holderStaffId })
      // C-3: gold handed to the customer (or an institution) has no MMGC holder on its to-side (CHECK custody_events_to).
      : { kind: h.toKind, locationId: h.toLocationId, staffId: h.toKind === 'LOCATION' || h.toKind === 'STAFF' ? actor.staffId : null };
    const mismatchNote = v.photoMismatch ? v.photoMismatchNote : null;
    const r = await recordCustodyEventInTx(tx, actor, {
      lotId: lot.id, kind: PURPOSE_EVENT_KIND[h.purpose] as 'HANDOVER' | 'VERIFICATION_WEIGH', from, to, weighedGrossMg: v.weighedGrossGrams,
      photoKeys: v.photoKeys, photoMismatchNote: mismatchNote, handoverId: h.id, offlineActionId: v.clientActionId,
      deviceRecordedAt: v.deviceRecordedAt ? new Date(v.deviceRecordedAt) : null, geo: geo.geo,
    }, { deferFreezeAudit: true });
    // RECEIVED_FROZEN exactly when this weighing did not match (the DB checks the same equivalence).
    const status = !r.withinTolerance || mismatchNote !== null ? 'RECEIVED_FROZEN' as const : 'RECEIVED' as const;
    // C-3: the whole lot handed back within tolerance is released (3b's CLOSURE_RELEASE lot change, status RELEASED).
    // A frozen receipt is not: the lot stays recorded with the customer, frozen, for an MD to decide.
    if (h.purpose === 'RETURN_TO_CUSTOMER' && !partial && status === 'RECEIVED') {
      // Stage 5: a takeover's gold goes back to a customer who repaid after backing out (the takeovers module closes it).
      if (lot.ownerKind === 'TAKEOVER') await recordTakeoverReturn(tx, actor, { lotId: lot.id, handoverId: h.id, handoverRef: h.ref });
      else await recordWholeLotRelease(tx, actor, { lotId: lot.id, handoverId: h.id, handoverRef: h.ref });
    }
    // Stage 5 D: the new lender has the gold — the funding records it (and closes money at risk when already repaid).
    if (h.purpose === 'TAKEOVER_FUNDING_DELIVERY' && status === 'RECEIVED') await recordFundingDelivery(tx, actor, { lotId: lot.id, handoverId: h.id });
    // Stage 6 · E2: the buyer of recovered gold has it — the recovery sale records the delivery.
    if (h.purpose === 'RECOVERY_SALE_DELIVERY' && status === 'RECEIVED') await recordBuyerDelivery(tx, actor, { lotId: lot.id, handoverId: h.id });
    // Stage 7 · B: gold reached the institution (PLEDGE_OUT) or came back from it (PLEDGE_RETURN) — the pledge records it.
    if ((h.purpose === 'PLEDGE_DELIVERY' || h.purpose === 'PLEDGE_COLLECTION') && status === 'RECEIVED') {
      await recordPledgeCustody(tx, actor, { lotId: lot.id, handoverId: h.id, handoverRef: h.ref, purpose: h.purpose });
    }
    await tx.update(custodyHandovers).set({
      status, receivedBy: actor.staffId, receivedDeviceId: deviceId, receivedAt: new Date(), receiveEventId: r.eventId, version: sql`${custodyHandovers.version} + 1`,
    }).where(eq(custodyHandovers.id, h.id));
    // A pickup (the gold went onto the road with a person), online or replayed from the runner's queue: track D's
    // in-transit cover check, in this transaction, before the audit row — alert only, it never blocks (savepoint inside).
    if (h.toKind === 'STAFF') await checkTransitCover(tx, { handoverId: h.id });
    // The audit chain last (final review I3): the freeze's row (deferred by the kernel), then the receipt's.
    if (r.freezeAudit) await recordAudit(tx, r.freezeAudit);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.handover_received', entityType: 'custody_handover', entityId: h.id,
      after: {
        ref: h.ref, lotId: lot.id, lotNo: lot.lotNo, status, eventId: r.eventId, weighedGrossMg: v.weighedGrossGrams, differenceMg: r.differenceMg,
        toleranceMg: r.toleranceMg, freezeId: r.freezeId, photoKeys: v.photoKeys, photoMismatch: mismatchNote !== null, geoStatus: geo.geo.status,
      },
      ip: actor.ip,
    });
    return { handoverId: h.id, ref: h.ref, status, eventId: r.eventId, differenceMg: r.differenceMg, toleranceMg: r.toleranceMg, freezeId: r.freezeId };
  });
}

/**
 * Final review I4: the OH of the branch (custody.verify there) may cancel any waiting hand-over of it — the lot's
 * branch, or the branch of its counter / locker at either end — so a lot that froze meanwhile, or whose giver is away,
 * is never stuck until the giver returns. Not cancelled automatically at freeze time: that would lock the hand-over row
 * after the lot (the binding order is hand-over → lot).
 */
export async function mayCancelAsOh(
  db: DbOrTx, actor: Actor, h: { lotId: string; fromLocationId: string | null; toLocationId: string | null },
): Promise<boolean> {
  if (!can(actor, 'custody.verify')) return false;
  const [lot] = await db.select({ branchId: goldLots.branchId }).from(goldLots).where(eq(goldLots.id, h.lotId));
  const branchIds = lot ? [lot.branchId] : [];
  for (const id of [h.fromLocationId, h.toLocationId]) if (id) branchIds.push((await locationRow(db, id)).branchId);
  return branchIds.some((branchId) => can(actor, 'custody.verify', { branchId }));
}

/**
 * Cancels a PENDING_RECEIPT hand-over with a reason (cancelHandoverInputSchema): the giver, or the branch OH (I4, see
 * mayCancelAsOh; audited with byOh). Races with receive — one wins.
 */
export async function cancelHandover(db: DbOrTx, actor: Actor, input: unknown): Promise<{ handoverId: string }> {
  if (!can(actor, 'custody.handover.give') && !can(actor, 'custody.verify')) assertCan(actor, 'custody.handover.give');
  const v = parseInput(cancelHandoverInputSchema, input);
  return db.transaction(async (tx) => {
    const h = await lockHandover(tx, v.handoverId);
    const byOh = h.fromStaffId !== actor.staffId;
    if (byOh && !(await mayCancelAsOh(tx, actor, h))) {
      throw new ForbiddenError('Only the person who started this hand-over, or the OH of its branch, can cancel it.');
    }
    if (h.status !== 'PENDING_RECEIPT') throw notPending(h);
    await closeHandoverItems(tx, h.id, actor.staffId);
    await tx.update(custodyHandovers).set({
      status: 'CANCELLED', cancelledBy: actor.staffId, cancelledAt: new Date(), cancelReason: v.reason, version: sql`${custodyHandovers.version} + 1`,
    }).where(eq(custodyHandovers.id, h.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.handover_cancelled', entityType: 'custody_handover', entityId: h.id,
      after: { ref: h.ref, lotId: h.lotId, ...(byOh ? { byOh: true, giverStaffId: h.fromStaffId } : {}) }, reason: v.reason, ip: actor.ip,
    });
    return { handoverId: h.id };
  });
}

// ---------------------------------------------------------------- reads

const fromLoc = alias(custodyLocations, 'from_loc');
const toLoc = alias(custodyLocations, 'to_loc');
const fromStaff = alias(staff, 'from_staff');
const toStaff = alias(staff, 'to_staff');
const holder = alias(staff, 'holder');
const lotLoc = alias(custodyLocations, 'lot_loc');

/** Hand-over rows (the shape lists and pages show), newest first. `now` gives each its age in minutes. */
export async function handoverRows(db: DbOrTx, where: ReturnType<typeof and>, now = new Date(), limit = ROW_LIMIT): Promise<HandoverRow[]> {
  const rows = await db.select({
    id: custodyHandovers.id, ref: custodyHandovers.ref, lotId: custodyHandovers.lotId, lotNo: goldLots.lotNo, purpose: custodyHandovers.purpose,
    status: custodyHandovers.status, fromKind: custodyHandovers.fromKind, fromLocationName: fromLoc.name, fromStaffName: fromStaff.name,
    toKind: custodyHandovers.toKind, toLocationName: toLoc.name, toStaffName: toStaff.name, toRole: custodyHandovers.toRole,
    referenceGrossMg: custodyHandovers.referenceGrossMg, referenceNetMg: custodyHandovers.referenceNetMg, startedAt: custodyHandovers.startedAt,
  }).from(custodyHandovers)
    .innerJoin(goldLots, eq(goldLots.id, custodyHandovers.lotId))
    .leftJoin(fromLoc, eq(fromLoc.id, custodyHandovers.fromLocationId))
    .leftJoin(toLoc, eq(toLoc.id, custodyHandovers.toLocationId))
    .innerJoin(fromStaff, eq(fromStaff.id, custodyHandovers.fromStaffId))
    .leftJoin(toStaff, eq(toStaff.id, custodyHandovers.toStaffId))
    .where(where).orderBy(desc(custodyHandovers.startedAt), asc(custodyHandovers.ref)).limit(limit);
  return rows.map((r) => ({
    id: r.id, ref: r.ref, lotId: r.lotId, lotNo: r.lotNo, purpose: r.purpose as HandoverPurpose, status: r.status,
    from: { kind: r.fromKind, locationName: r.fromLocationName, staffName: r.fromStaffName },
    to: { kind: r.toKind, locationName: r.toLocationName, staffName: r.toStaffName, role: r.toRole },
    referenceGrossMg: r.referenceGrossMg, referenceNetMg: r.referenceNetMg, startedAt: r.startedAt,
    ageMinutes: Math.max(0, Math.floor((now.getTime() - r.startedAt.getTime()) / 60_000)),
  }));
}

/** Lot rows (the shape lists show: no customer data), with the open loan's sub-head. */
export async function lotRows(db: DbOrTx, where: ReturnType<typeof and>, limit = ROW_LIMIT): Promise<LotRow[]> {
  return db.select({
    id: goldLots.id, lotNo: goldLots.lotNo, status: goldLots.status, frozen: goldLots.frozen, location: goldLots.location, locationName: lotLoc.name,
    holderName: holder.name, referenceGrossMg: goldLots.referenceGrossMg, referenceNetMg: goldLots.referenceNetMg,
    loanSubHead: sql<string | null>`(SELECT ${loans.subHead} FROM ${loans} WHERE ${loans.goldLotId} = ${goldLots.id} ORDER BY ${loans.createdAt} DESC LIMIT 1)`,
  }).from(goldLots)
    .leftJoin(lotLoc, eq(lotLoc.id, goldLots.locationId))
    .leftJoin(holder, eq(holder.id, goldLots.holderStaffId))
    .where(where).orderBy(asc(goldLots.lotNo)).limit(limit);
}

/** custody.view — /custody: to receive (mine or my role at my locations), started by me, lots I hold (FIELD_RUNNER: own only). */
export async function listMyHandovers(db: DbOrTx, actor: Actor): Promise<MyHandovers> {
  assertCan(actor, 'custody.view');
  const now = new Date();
  const toReceive = can(actor, 'custody.handover.receive') ? await handoverRows(db, pendingForMe(actor), now) : [];
  const startedByMe = await handoverRows(db, and(eq(custodyHandovers.fromStaffId, actor.staffId), eq(custodyHandovers.status, 'PENDING_RECEIPT')), now);
  const lotsIHold = await lotRows(db, and(eq(goldLots.holderStaffId, actor.staffId), sql`${goldLots.status} <> 'RELEASED'`));
  const { toleranceSet } = await weighingTolerance(db);
  return { toReceive, startedByMe, lotsIHold, toleranceUnset: !toleranceSet };
}

/** The open hand-over rows of some lots (for pages that show several). */
export async function openHandoversOf(db: DbOrTx, lotIds: readonly string[]): Promise<HandoverRow[]> {
  if (!lotIds.length) return [];
  return handoverRows(db, and(inArray(custodyHandovers.lotId, [...lotIds]), eq(custodyHandovers.status, 'PENDING_RECEIPT')));
}
