// Track C, TEST ONLY (never imported by app code; not exported from the package index): a stand-in for track A's
// startHandover / receiveHandover while they are contract stubs, so C's tests run its runner legs and offline sync
// against the real kernel and the real DB guards. It does what the contract (s4-contracts-report §11a, handover.ts
// docstrings) says A's services do, and nothing more:
//  - start: lock the lot → assertLotMovable → from = partyAtLot → the leg must be in HANDOVER_LEGS → PENDING_RECEIPT row
//    (giver device = actor.deviceId, start geo, client_action_id + device time for an offline start);
//  - receive: lock the hand-over → lock the lot → the kernel's weighing (HANDOVER, from / to = the hand-over's sides,
//    offlineActionId = clientActionId, deviceRecordedAt) → RECEIVED / RECEIVED_FROZEN exactly when the weighing did not
//    match → the result.
// Integration (E) deletes this file when C's tests run against A's real services.
import { custodyHandovers, counters, eq, sql, type DbOrTx } from '@mmgc/db';
import {
  PURPOSE_EVENT_KIND, findHandoverLeg, receiveHandoverInputSchema, startHandoverInputSchema, type CustodyParty,
} from '@mmgc/domain';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, parseInput, type Actor } from '@mmgc/platform';
import { assertLotMovable, lockLot, partyAtLot, recordCustodyEventInTx } from './core';
import type { ReceivedHandover, StartedHandover } from './types';

export async function doubleStartHandover(db: DbOrTx, actor: Actor, input: unknown): Promise<StartedHandover> {
  const i = parseInput(startHandoverInputSchema, input);
  const giverDeviceId = actor.deviceId;
  if (!giverDeviceId) throw new ValidationError('Sign in again on this phone.');
  return db.transaction(async (tx) => {
    const lot = await lockLot(tx, i.lotId);
    await assertLotMovable(tx, lot, i.purpose);
    const from = partyAtLot(lot, actor.staffId);
    if (from.kind === 'STAFF' && from.staffId !== actor.staffId) throw new ForbiddenError();
    if (!findHandoverLeg(i.purpose, from.kind, i.to.kind)) throw new ValidationError('This move is not allowed.');
    const [n] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, 'custody.handover'))
      .returning({ v: counters.nextValue });
    const geo = i.geo;
    const [h] = await tx.insert(custodyHandovers).values({
      ref: `HO${String(n!.v - 1).padStart(6, '0')}`, lotId: lot.id, purpose: i.purpose, fromKind: from.kind, fromLocationId: from.locationId,
      fromStaffId: actor.staffId, toKind: i.to.kind, toLocationId: i.to.locationId, toStaffId: i.to.staffId, toRole: i.to.role,
      giverDeviceId, startGeoStatus: geo.status, startGeoLat: geo.status === 'OK' ? geo.lat : null,
      startGeoLng: geo.status === 'OK' ? geo.lng : null, startGeoAccuracyM: geo.status === 'OK' ? geo.accuracyM : null,
      startGeoReason: geo.status === 'DENIED' || geo.status === 'UNAVAILABLE' ? geo.reason : null,
      giverPhotoKeys: i.giverPhotoKeys, referenceGrossMg: lot.referenceGrossMg, referenceNetMg: lot.referenceNetMg,
      clientActionId: i.clientActionId, deviceRecordedAt: i.deviceRecordedAt ? new Date(i.deviceRecordedAt) : null,
    }).returning({ id: custodyHandovers.id, ref: custodyHandovers.ref });
    return { handoverId: h!.id, ref: h!.ref, status: 'PENDING_RECEIPT' as const };
  });
}

export async function doubleReceiveHandover(db: DbOrTx, actor: Actor, input: unknown): Promise<ReceivedHandover> {
  const i = parseInput(receiveHandoverInputSchema, input);
  return db.transaction(async (tx) => {
    const [h] = await tx.select().from(custodyHandovers).where(eq(custodyHandovers.id, i.handoverId)).for('update');
    if (!h) throw new NotFoundError('This hand-over was not found.');
    if (h.status !== 'PENDING_RECEIPT') throw new ConflictError(`Hand-over ${h.ref} is no longer waiting to be received.`);
    await lockLot(tx, h.lotId);
    const from: CustodyParty = { kind: h.fromKind, locationId: h.fromLocationId, staffId: h.fromStaffId };
    const to: CustodyParty = { kind: h.toKind, locationId: h.toLocationId, staffId: h.toKind === 'STAFF' ? h.toStaffId : actor.staffId };
    const kind = PURPOSE_EVENT_KIND[h.purpose] as 'HANDOVER' | 'VERIFICATION_WEIGH';
    const r = await recordCustodyEventInTx(tx, actor, {
      lotId: h.lotId, kind, from, to, weighedGrossMg: i.weighedGrossGrams, photoKeys: i.photoKeys,
      photoMismatchNote: i.photoMismatch ? i.photoMismatchNote : null, handoverId: h.id, geo: i.geo,
      offlineActionId: i.clientActionId, deviceRecordedAt: i.deviceRecordedAt ? new Date(i.deviceRecordedAt) : null,
    });
    const status = !r.withinTolerance || (i.photoMismatch && i.photoMismatchNote) ? 'RECEIVED_FROZEN' as const : 'RECEIVED' as const;
    await tx.update(custodyHandovers).set({
      status, receivedBy: actor.staffId, receivedDeviceId: actor.deviceId!, receivedAt: new Date(), receiveEventId: r.eventId,
    }).where(eq(custodyHandovers.id, h.id));
    return { handoverId: h.id, ref: h.ref, status, eventId: r.eventId, differenceMg: r.differenceMg, toleranceMg: r.toleranceMg, freezeId: r.freezeId };
  });
}
