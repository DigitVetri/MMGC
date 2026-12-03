// Owner: Stage 4 track C (offline sync). Replace the bodies, keep the signatures.
//
// The runner's phone queues its own steps (Q9 answer (a): checkpoints, starting a delivery, receiving a hand-over already
// on the phone) with a client uuid and the phone's time, and sends them here in the order it recorded them. Each step
// is applied on its own, idempotent per action id (withIdempotency keyed by the action id, plus the PK of
// custody_offline_actions): a replay returns the stored result and changes nothing.
//
// Outcomes per step:
//  - APPLIED: through track A's startHandover / receiveHandover (client_action_id = the action id; an offline receipt's
//    kernel event points at the action and keeps the phone's time) or the checkpoint.
//  - CONFLICT: the server's facts no longer match what the phone saw (the hand-over was cancelled or already received,
//    the lot froze, moved, or its reference changed, or a checkpoint names a lot the runner no longer holds). Recorded,
//    sent to the lot's branch OH (custody.syncConflict), the lot frozen (SYNC_CONFLICT) per custody.syncConflict — unset →
//    frozen (fail closed) and the MDs asked to set it. Never applied over the newer facts.
//  - REJECTED: the step itself can never apply (not addressed to this runner, an unknown hand-over, a person-to-person
//    leg — Q9 (a): those need a signal and are never queued —, a refusal of the runner-location rule, a refusal by the
//    service's validation). Recorded; a gold step is sent to the OH too.
//  - pending (not recorded; the phone keeps it and everything after it): a required setting is unset
//    (custody.runnerLocation — runner legs wait, the MDs are asked), or a failure that is not a business refusal.
// Device time is recorded; server time is authoritative; a phone clock ahead of the server is noted.
//
// Lock order per step (contract §11a): the step's idempotency lock (the "offline action context") → the hand-over
// (receipt) → the lot → kernel / A's service (freeze rows) → items → C's audit row last.
import { z } from 'zod';
import {
  and, custodyEvents, custodyHandovers, custodyOfflineActions, custodySyncResolutions, desc, eq, goldLots, isNull, sql, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  findHandoverLeg, offlineActionSchema, resolveSyncConflictInputSchema, type GoldLotLocation, type HandoverPurpose, type HandoverStatus,
  type OfflineActionInput, type OfflineActionKind, type OfflineActionResult,
} from '@mmgc/domain';
import {
  ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, assertCan, branchScope, can, completeActionItemsByDedupeKey,
  createActionItem, errorSummary, idempotencyPayloadHash, isDeviceId, parseInput, recordAudit, withIdempotency, type Actor,
} from '@mmgc/platform';
import {
  assertFieldRunner, isRunnerOnly, pgCode, pgConstraint, raiseSettingsMissing, runnerLocationDecision,
  type RunnerLocationDecision,
} from './c-common';
import { custodySetting, freezeLotInTx, lockLot, lockLots, registeredCollectionRecorder } from './core';
import { receiveHandover, startHandover } from './handover';
import { lotsCarriedCheck, recordCheckpointInTx } from './transit';
import type { CustodySettings, LockedLot, SyncResult, SyncedAction } from './types';

/**
 * A receipt whose photo the photo route refused for good (the hand-over is no longer open to this runner, or the photo
 * itself was refused): the phone still sends it — flagged, with no photo keys — so it is recorded and the OH told; it is
 * never applied (review C1). Its payload is the phone's receipt without the photos (handoverId, weight, geo).
 */
const photosRefusedReceiveSchema = z.object({
  id: z.uuid(), kind: z.literal('RECEIVE_HANDOVER'), deviceRecordedAt: z.iso.datetime({ offset: true }), staffId: z.uuid(),
  photosRefused: z.literal(true),
  payload: z.looseObject({ handoverId: z.uuid('Choose the hand-over'), photoKeys: z.array(z.string()).max(0, 'A refused receipt carries no photos') }),
});
type PhotosRefusedReceive = z.output<typeof photosRefusedReceiveSchema>;
const regularFieldActionSchema = z.intersection(
  offlineActionSchema, z.object({ staffId: z.uuid(), photosRefused: z.undefined({ error: 'Only a receipt may be sent without its refused photos' }).optional() }),
);
/** A queued step as the phone sends it: the contract's offline action plus the staff member who recorded it. */
export const fieldActionSchema = z.union([photosRefusedReceiveSchema, regularFieldActionSchema]);
export type FieldAction = (OfflineActionInput & { staffId: string; photosRefused?: undefined }) | PhotosRefusedReceive;
/** The batch POSTed to /custody/sync: at most 50 steps, in the order the phone recorded them. */
export const fieldSyncBatchSchema = z.object({ actions: z.array(fieldActionSchema).min(1, 'Nothing to send').max(50, 'Send at most 50 steps at a time') });

export interface FieldSyncedAction extends SyncedAction {
  /** The phone's time was later than the server's when the server received it (its clock is ahead). */
  deviceAheadOfServer: boolean;
}

export interface FieldSyncResult extends SyncResult {
  actions: FieldSyncedAction[];
  /** The first step not sent (it and every later step stay on the phone), or null when all were sent. */
  pending: { id: string; code: 'WAITING_FOR_SETTING' | 'TRY_AGAIN'; message: string } | null;
}

/** Codes stored as conflict_reason / rejected_reason (plain, no personal data; the screens translate them). */
export type ConflictReason =
  | 'HANDOVER_CANCELLED' | 'HANDOVER_TAKEN' | 'LOT_FROZEN' | 'LOT_MOVED' | 'REFERENCE_CHANGED' | 'LOT_HAS_OPEN_HANDOVER' | 'LOT_NOT_HELD';
export type RejectReason = 'NOT_FOR_YOU' | 'UNKNOWN_HANDOVER' | 'UNKNOWN_LOT' | 'NOT_A_FIELD_LEG' | 'NEEDS_SIGNAL' | 'FORBIDDEN'
  | 'LOCATION_REFUSED' | 'LOCATION_REASON_MISSING' | 'LOCATION_NOT_TAKEN' | 'PHOTOS_REFUSED';

/**
 * Q9 answer (a), product owner 1 Dec: only the runner's own steps work offline — receiving gold handed over at a counter /
 * locker, and starting a delivery to a counter / locker. A hand-over between two people (runner → runner) needs a signal:
 * it is done on the hand-over screens while online, never through the offline queue (pure; exported for tests).
 */
export const isQueueableFieldLeg = (from: string, to: string): boolean =>
  (from === 'LOCATION' && to === 'STAFF') || (from === 'STAFF' && to === 'LOCATION');
type Verdict = { result: 'CONFLICT'; reason: ConflictReason } | { result: 'REJECTED'; reason: RejectReason };

/** Thrown inside a step's transaction when it must wait for an MD setting (rolled back; nothing recorded). */
class WaitForSetting extends Error {
  constructor(readonly key: 'custody.runnerLocation', message: string) {
    super(message);
    this.name = 'WaitForSetting';
  }
}

type LotFacts = Pick<LockedLot, 'location' | 'locationId' | 'holderStaffId' | 'frozen' | 'referenceGrossMg' | 'referenceNetMg'>;
interface HandoverFacts {
  status: HandoverStatus;
  purpose: HandoverPurpose;
  fromKind: string;
  fromLocationId: string | null;
  fromStaffId: string;
  toKind: string;
  toStaffId: string | null;
  referenceGrossMg: number;
  referenceNetMg: number;
}

const isAtLocation = (l: { location: GoldLotLocation }) => l.location === 'COUNTER' || l.location === 'LOCKER';

/**
 * Whether an offline receipt still matches the server (pure; exported for tests). Null = it does. The phone downloaded
 * the hand-over (its reference at start); the server checks it is still for this runner and waiting, the lot is not
 * frozen, is still where the hand-over starts from, and its reference is the one the phone was shown.
 */
export function receiveConflict(h: HandoverFacts, lot: LotFacts, runnerId: string): Verdict | null {
  if (h.toKind !== 'STAFF' || h.toStaffId !== runnerId) return { result: 'REJECTED', reason: 'NOT_FOR_YOU' };
  if (h.status === 'CANCELLED') return { result: 'CONFLICT', reason: 'HANDOVER_CANCELLED' };
  if (h.status !== 'PENDING_RECEIPT') return { result: 'CONFLICT', reason: 'HANDOVER_TAKEN' };
  if (lot.frozen && h.purpose !== 'VERIFICATION') return { result: 'CONFLICT', reason: 'LOT_FROZEN' };
  const stillThere = h.fromKind === 'LOCATION'
    ? isAtLocation(lot) && lot.locationId === h.fromLocationId
    : lot.location === 'STAFF' && lot.holderStaffId === h.fromStaffId;
  if (!stillThere) return { result: 'CONFLICT', reason: 'LOT_MOVED' };
  if (lot.referenceGrossMg !== h.referenceGrossMg || lot.referenceNetMg !== h.referenceNetMg) return { result: 'CONFLICT', reason: 'REFERENCE_CHANGED' };
  return null;
}

/**
 * Whether an offline delivery start still matches (pure; exported for tests): the runner still carries the lot, it is
 * not frozen, no hand-over of it is waiting, and its reference is the one the runner received it with.
 */
export function startConflict(
  lot: LotFacts, receivedWith: { referenceGrossMg: number; referenceNetMg: number }, runnerId: string, hasOpenHandover: boolean,
): Verdict | null {
  if (!(lot.location === 'STAFF' && lot.holderStaffId === runnerId)) return { result: 'CONFLICT', reason: 'LOT_MOVED' };
  if (lot.frozen) return { result: 'CONFLICT', reason: 'LOT_FROZEN' };
  if (hasOpenHandover) return { result: 'CONFLICT', reason: 'LOT_HAS_OPEN_HANDOVER' };
  if (lot.referenceGrossMg !== receivedWith.referenceGrossMg || lot.referenceNetMg !== receivedWith.referenceNetMg) {
    return { result: 'CONFLICT', reason: 'REFERENCE_CHANGED' };
  }
  return null;
}

const locationVerdict = (d: Exclude<RunnerLocationDecision, { ok: true }>): Verdict | null =>
  d.code === 'SETTING_NOT_SET' ? null : { result: 'REJECTED', reason: d.code };

interface StepContext {
  tx: Tx;
  actor: Actor & { deviceId: string };
  action: FieldAction;
  /** The step's payload exactly as the phone sent it (weights as typed grams): what is stored and what A's services parse. */
  rawPayload: Record<string, unknown>;
  /** Only the settings a step needs (final review minor 3). */
  settings: Pick<CustodySettings, 'runnerLocation' | 'syncConflict' | 'syncConflictFreezesLot'>;
}

interface Recorded {
  result: OfflineActionResult;
  reason: string | null;
  handoverId: string | null;
  eventId: string | null;
  lotNo: string | null;
  receivedAt: Date;
}

/** The custody_offline_actions row (append-only: its result is fixed here). Payload = the parsed step: ids, weights, keys, times. */
async function insertActionRow(
  c: StepContext, v: { result: OfflineActionResult; reason?: string | null; lotId: string | null; handoverId?: string | null },
): Promise<Date> {
  const a = c.action;
  const [row] = await c.tx.insert(custodyOfflineActions).values({
    id: a.id, staffId: c.actor.staffId, deviceId: c.actor.deviceId, kind: a.kind, lotId: v.lotId, payload: c.rawPayload,
    deviceRecordedAt: new Date(a.deviceRecordedAt), result: v.result,
    conflictReason: v.result === 'CONFLICT' ? v.reason ?? 'CONFLICT' : null, rejectedReason: v.result === 'REJECTED' ? v.reason ?? 'REJECTED' : null,
    resultingHandoverId: v.handoverId ?? null,
  }).returning({ receivedAt: custodyOfflineActions.receivedAt });
  return row!.receivedAt;
}

/** The OH's item for a step that did not apply (CONFLICT, or a REJECTED gold step): one per step. */
async function raiseConflictItem(c: StepContext, lot: { id: string; lotNo: string; branchId: string }): Promise<void> {
  await createActionItem(c.tx, {
    kind: 'custody.syncConflict', assigneeRole: 'OH', branchId: lot.branchId, entityType: 'gold_lot', entityId: lot.id,
    href: '/custody/transit#sync-conflicts', params: { lotNo: lot.lotNo }, dedupeKey: `custody.syncConflict:${c.action.id}`,
  });
}

/**
 * CONFLICT: the row, the OH item, the MDs' "set it" item while custody.syncConflict is unset, then the SYNC_CONFLICT
 * freeze of each lot involved per the setting (unset → freeze, fail closed; an open freeze stays the only one) — for
 * gold steps only (`freeze: false` for a stale checkpoint).
 */
async function recordConflict(
  c: StepContext, lots: { id: string; lotNo: string; branchId: string }[], reason: string, handoverId: string | null = null, o: { freeze: boolean } = { freeze: true },
): Promise<Recorded> {
  const sorted = [...lots].sort((a, b) => (a.id < b.id ? -1 : 1));
  await lockLots(c.tx, sorted.map((l) => l.id));
  const receivedAt = await insertActionRow(c, { result: 'CONFLICT', reason, lotId: sorted[0]?.id ?? null, handoverId });
  if (sorted[0]) await raiseConflictItem(c, sorted[0]);
  if (!c.settings.syncConflict) await raiseSettingsMissing(c.tx, 'custody.syncConflict');
  if (o.freeze && c.settings.syncConflictFreezesLot) {
    for (const l of sorted) await freezeLotInTx(c.tx, null, { lotId: l.id, cause: 'SYNC_CONFLICT', offlineActionId: c.action.id });
  }
  return { result: 'CONFLICT', reason, handoverId, eventId: null, lotNo: sorted.map((l) => l.lotNo).join(', ') || null, receivedAt };
}

/** REJECTED: the row; a gold step (start / receive) is also sent to the OH — the gold may have moved without a record. */
async function recordRejected(c: StepContext, lot: { id: string; lotNo: string; branchId: string } | null, reason: string, handoverId: string | null = null): Promise<Recorded> {
  const receivedAt = await insertActionRow(c, { result: 'REJECTED', reason, lotId: lot?.id ?? null, handoverId });
  if (lot && c.action.kind !== 'CHECKPOINT') await raiseConflictItem(c, lot);
  return { result: 'REJECTED', reason, handoverId, eventId: null, lotNo: lot?.lotNo ?? null, receivedAt };
}

/** A business refusal by the service called after C's checks passed (inside its savepoint) → the verdict; anything else rethrows. */
function refusalVerdict(e: unknown): { result: 'CONFLICT' | 'REJECTED'; reason: string } | null {
  const clip = (s: string) => s.slice(0, 300);
  if (e instanceof ConflictError) return { result: 'CONFLICT', reason: clip(`REFUSED: ${e.message}`) };
  if (e instanceof ValidationError || e instanceof NotFoundError || e instanceof ForbiddenError) return { result: 'REJECTED', reason: clip(`INVALID: ${e.message}`) };
  if (pgCode(e) === '23505' && pgConstraint(e) === 'custody_handovers_one_open_per_lot') return { result: 'CONFLICT', reason: 'LOT_HAS_OPEN_HANDOVER' };
  if (pgCode(e) === 'P0001') return { result: 'CONFLICT', reason: 'REFUSED_BY_DATABASE' };
  return null;
}

const lotRef = (l: { id: string; lotNo: string; branchId: string }) => ({ id: l.id, lotNo: l.lotNo, branchId: l.branchId });

/** The runner-location rule for this step; waits (throws WaitForSetting) while the setting is unset. */
function locationRule(c: StepContext, gpsRequired: boolean, geo: Parameters<typeof runnerLocationDecision>[2]): RunnerLocationDecision {
  const d = runnerLocationDecision(c.settings.runnerLocation, gpsRequired, geo);
  if (!d.ok && d.code === 'SETTING_NOT_SET') throw new WaitForSetting('custody.runnerLocation', d.message);
  return d;
}

/**
 * A receipt sent without its refused photos (review C1): never applied. The same checks as a receipt decide what is
 * recorded — a conflict (cancelled / taken / frozen / moved / reference changed: the OH item and the freeze per
 * custody.syncConflict) or, when the hand-over would still have been receivable, REJECTED PHOTOS_REFUSED with the OH
 * item (the runner may hold gold the record does not show). Lock order: hand-over → lot (as applyReceive).
 */
async function applyPhotosRefusedReceive(c: StepContext, a: PhotosRefusedReceive): Promise<Recorded> {
  if (!can(c.actor, 'custody.handover.receive')) return recordRejected(c, null, 'FORBIDDEN');
  const [h] = await c.tx.select().from(custodyHandovers).where(eq(custodyHandovers.id, a.payload.handoverId)).for('update');
  if (!h) return recordRejected(c, null, 'UNKNOWN_HANDOVER');
  const lot = await lockLot(c.tx, h.lotId);
  const verdict = receiveConflict(h, lot, c.actor.staffId);
  if (verdict?.result === 'CONFLICT') return recordConflict(c, [lotRef(lot)], verdict.reason, h.id);
  return recordRejected(c, lotRef(lot), verdict?.reason ?? 'PHOTOS_REFUSED', h.id);
}

async function applyReceive(c: StepContext, a: Extract<FieldAction, { kind: 'RECEIVE_HANDOVER'; photosRefused?: undefined }>): Promise<Recorded> {
  if (!can(c.actor, 'custody.handover.receive')) return recordRejected(c, null, 'FORBIDDEN');
  const [h] = await c.tx.select().from(custodyHandovers).where(eq(custodyHandovers.id, a.payload.handoverId)).for('update');
  if (!h) return recordRejected(c, null, 'UNKNOWN_HANDOVER');
  const lot = await lockLot(c.tx, h.lotId);
  const verdict = receiveConflict(h, lot, c.actor.staffId);
  if (verdict?.result === 'REJECTED') return recordRejected(c, lotRef(lot), verdict.reason, h.id);
  if (verdict) return recordConflict(c, [lotRef(lot)], verdict.reason, h.id);
  const leg = findHandoverLeg(h.purpose, h.fromKind, h.toKind);
  if (!leg || h.purpose !== 'TRANSFER') return recordRejected(c, lotRef(lot), 'NOT_A_FIELD_LEG', h.id);
  if (!isQueueableFieldLeg(h.fromKind, h.toKind)) return recordRejected(c, lotRef(lot), 'NEEDS_SIGNAL', h.id);
  const gps = locationRule(c, leg.gpsRequired, a.payload.geo);
  if (!gps.ok) return recordRejected(c, lotRef(lot), locationVerdict(gps)!.reason, h.id);
  try {
    return await c.tx.transaction(async (sp) => {
      const receivedAt = await insertActionRow({ ...c, tx: sp }, { result: 'APPLIED', lotId: lot.id, handoverId: h.id });
      const r = await receiveHandover(sp, c.actor, { ...c.rawPayload, clientActionId: a.id, deviceRecordedAt: a.deviceRecordedAt });
      // No-location alert (ALLOW with a reason): A's service raises the OH's item for this leg side (one item, review C-m6).
      // A runner pickup: track A's receiveHandover runs D's in-transit cover check in this transaction (integration E),
      // so the online and offline receipts share one call site.
      return { result: 'APPLIED' as const, reason: null, handoverId: h.id, eventId: r.eventId, lotNo: lot.lotNo, receivedAt };
    });
  } catch (e) {
    const v = refusalVerdict(e);
    if (!v) throw e;
    return v.result === 'CONFLICT' ? recordConflict(c, [lotRef(lot)], v.reason, h.id) : recordRejected(c, lotRef(lot), v.reason, h.id);
  }
}

async function applyStart(c: StepContext, a: Extract<FieldAction, { kind: 'START_HANDOVER' }>): Promise<Recorded> {
  if (!can(c.actor, 'custody.handover.give')) return recordRejected(c, null, 'FORBIDDEN');
  const [exists] = await c.tx.select({ id: goldLots.id }).from(goldLots).where(eq(goldLots.id, a.payload.lotId));
  if (!exists) return recordRejected(c, null, 'UNKNOWN_LOT');
  const lot = await lockLot(c.tx, a.payload.lotId);
  // The reference the runner received it with: the event that put it where it is (its last event).
  const [last] = await c.tx.select({ referenceGrossMg: custodyEvents.referenceGrossMg, referenceNetMg: custodyEvents.referenceNetMg })
    .from(custodyEvents).where(and(eq(custodyEvents.lotId, lot.id), eq(custodyEvents.seq, lot.lastEventSeq)));
  const [open] = await c.tx.select({ id: custodyHandovers.id }).from(custodyHandovers)
    .where(and(eq(custodyHandovers.lotId, lot.id), eq(custodyHandovers.status, 'PENDING_RECEIPT')));
  const verdict = startConflict(lot, last ?? lot, c.actor.staffId, Boolean(open));
  if (verdict) return recordConflict(c, [lotRef(lot)], verdict.reason);
  const leg = a.payload.purpose === 'TRANSFER' ? findHandoverLeg('TRANSFER', 'STAFF', a.payload.to.kind) : null;
  if (!leg) return recordRejected(c, lotRef(lot), 'NOT_A_FIELD_LEG');
  if (!isQueueableFieldLeg('STAFF', a.payload.to.kind)) return recordRejected(c, lotRef(lot), 'NEEDS_SIGNAL');
  const gps = locationRule(c, leg.gpsRequired, a.payload.geo);
  if (!gps.ok) return recordRejected(c, lotRef(lot), locationVerdict(gps)!.reason);
  try {
    return await c.tx.transaction(async (sp) => {
      const r = await startHandover(sp, c.actor, { ...c.rawPayload, clientActionId: a.id, deviceRecordedAt: a.deviceRecordedAt });
      const receivedAt = await insertActionRow({ ...c, tx: sp }, { result: 'APPLIED', lotId: lot.id, handoverId: r.handoverId });
      return { result: 'APPLIED' as const, reason: null, handoverId: r.handoverId, eventId: null, lotNo: lot.lotNo, receivedAt };
    });
  } catch (e) {
    const v = refusalVerdict(e);
    if (!v) throw e;
    return v.result === 'CONFLICT' ? recordConflict(c, [lotRef(lot)], v.reason) : recordRejected(c, lotRef(lot), v.reason);
  }
}

async function applyCheckpoint(c: StepContext, a: Extract<FieldAction, { kind: 'CHECKPOINT' }>): Promise<Recorded> {
  if (!can(c.actor, 'custody.handover.give')) return recordRejected(c, null, 'FORBIDDEN');
  let carried: Awaited<ReturnType<typeof lotsCarriedCheck>>;
  try {
    carried = await lotsCarriedCheck(c.tx, c.actor, a.payload.lotIds);
  } catch (e) {
    if (e instanceof NotFoundError) return recordRejected(c, null, 'UNKNOWN_LOT');
    throw e;
  }
  // A checkpoint is not a custody movement: a stale one (the lot was handed over since) is recorded for the OH but never
  // freezes a lot whose record is right (review C-I3).
  if (carried.notHeld.length) return recordConflict(c, carried.notHeld.map(lotRef), 'LOT_NOT_HELD', null, { freeze: false });
  if (a.payload.geo.status === 'NOT_REQUIRED') return recordRejected(c, null, 'LOCATION_NOT_TAKEN');
  const receivedAt = await insertActionRow(c, { result: 'APPLIED', lotId: null });
  await recordCheckpointInTx(c.tx, c.actor, a.payload, { offlineActionId: a.id, deviceRecordedAt: new Date(a.deviceRecordedAt) });
  return { result: 'APPLIED', reason: null, handoverId: null, eventId: null, lotNo: carried.lots.map((l) => l.lotNo).join(', '), receivedAt };
}

/**
 * Stage 5: a collection from another lender recorded without a signal — replayed through @mmgc/takeovers' recorder in a
 * savepoint (its refusals become the step's verdict, as for the other steps). The lot is made by the step, so the row is
 * written after it.
 */
async function applyCollection(c: StepContext, a: Extract<FieldAction, { kind: 'COLLECTION' }>): Promise<Recorded> {
  const recorder = registeredCollectionRecorder();
  if (!recorder) return recordRejected(c, null, 'NOT_A_FIELD_LEG');
  let r: Awaited<ReturnType<typeof recorder>>;
  try {
    r = await c.tx.transaction((sp) => recorder(sp as Tx, c.actor, { ...a.payload, clientActionId: a.id, deviceRecordedAt: a.deviceRecordedAt }));
  } catch (e) {
    const v = refusalVerdict(e);
    if (!v) throw e;
    const receivedAt = await insertActionRow(c, { result: v.result, reason: v.reason, lotId: null });
    return { result: v.result, reason: v.reason, handoverId: null, eventId: null, lotNo: null, receivedAt };
  }
  const receivedAt = await insertActionRow(c, { result: 'APPLIED', lotId: r.lotId });
  return { result: 'APPLIED', reason: null, handoverId: null, eventId: r.eventId || null, lotNo: r.lotNo, receivedAt };
}

/** A step recorded earlier (the PK exists): its stored outcome. */
async function storedOutcome(tx: DbOrTx, id: string, actor: Actor): Promise<Recorded | null> {
  const [row] = await tx.select().from(custodyOfflineActions).where(eq(custodyOfflineActions.id, id));
  if (!row) return null;
  if (row.staffId !== actor.staffId) throw new ForbiddenError();
  const [e] = await tx.select({ id: custodyEvents.id }).from(custodyEvents).where(eq(custodyEvents.offlineActionId, id));
  return {
    result: row.result, reason: row.conflictReason ?? row.rejectedReason, handoverId: row.resultingHandoverId, eventId: row.resultingEventId ?? e?.id ?? null,
    lotNo: null, receivedAt: row.receivedAt,
  };
}

/** One step, in its own transaction (the idempotency key = the action id). */
async function applyStep(tx: Tx, actor: Actor & { deviceId: string }, action: FieldAction, rawPayload: Record<string, unknown>): Promise<FieldSyncedAction> {
  const syncConflict = await custodySetting(tx, 'custody.syncConflict');
  const settings = { runnerLocation: await custodySetting(tx, 'custody.runnerLocation'), syncConflict, syncConflictFreezesLot: syncConflict?.freezeLot ?? true };
  const c: StepContext = { tx, actor, action, rawPayload, settings };
  const done = await storedOutcome(tx, action.id, actor)
    ?? await (action.photosRefused ? applyPhotosRefusedReceive(c, action)
      : action.kind === 'RECEIVE_HANDOVER' ? applyReceive(c, action)
      : action.kind === 'START_HANDOVER' ? applyStart(c, action)
      : action.kind === 'COLLECTION' ? applyCollection(c, action)
        : applyCheckpoint(c, action));
  const deviceAheadOfServer = new Date(action.deviceRecordedAt).getTime() > done.receivedAt.getTime();
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'custody.offline_action', entityType: 'custody_offline_action', entityId: action.id,
    after: {
      kind: action.kind, result: done.result, reason: done.reason, lotNo: done.lotNo, handoverId: done.handoverId, eventId: done.eventId,
      deviceRecordedAt: action.deviceRecordedAt, deviceAheadOfServer,
    },
    ip: actor.ip,
  });
  return {
    id: action.id, kind: action.kind, result: done.result, reason: done.reason, replayed: false, handoverId: done.handoverId, eventId: done.eventId,
    deviceAheadOfServer,
  };
}

/**
 * syncOfflineActions with what the phone needs besides the per-step results: where it stopped and why (`pending`).
 * The batch is refused as a whole (nothing applied, audited) when any step was recorded by another person, the person is
 * not a field runner, or the sign-in has no device id.
 */
export async function syncFieldActions(db: DbOrTx, actor: Actor, batch: unknown): Promise<FieldSyncResult> {
  assertCan(actor, 'custody.view');
  assertFieldRunner(actor);
  if (!isDeviceId(actor.deviceId)) {
    throw new ValidationError('Sign out and sign in again on this phone, then send the saved steps (this sign-in has no device id).');
  }
  const deviceActor = actor as Actor & { deviceId: string };
  const { actions } = parseInput(fieldSyncBatchSchema, batch) as { actions: FieldAction[] };
  // The payloads as sent (parsing turned typed grams into mg): A's services parse them again themselves.
  const raw = (batch as { actions: { payload: Record<string, unknown> }[] }).actions.map((x) => x.payload);
  const foreign = actions.filter((a) => a.staffId !== actor.staffId);
  if (foreign.length) {
    await recordAudit(db, {
      actorStaffId: actor.staffId, action: 'custody.sync_refused', entityType: 'custody_offline_action', entityId: foreign[0]!.id,
      after: { reason: 'NOT_YOUR_SESSION', actionIds: foreign.map((a) => a.id), kinds: foreign.map((a) => a.kind) }, ip: actor.ip,
    });
    throw new ForbiddenError('These steps were recorded by another person on this phone. They must sign in here to send them.');
  }
  const out: FieldSyncedAction[] = [];
  for (const [n, action] of actions.entries()) {
    let ran = false;
    try {
      const r = await withIdempotency(db, actor, action.id, 'custody.offlineAction', (tx) => {
        ran = true;
        return applyStep(tx, deviceActor, action, raw[n]!);
      }, { payloadHash: idempotencyPayloadHash([['action', JSON.stringify(action)]]) });
      out.push({ ...r, replayed: !ran });
    } catch (e) {
      if (e instanceof WaitForSetting) {
        await raiseSettingsMissing(db, e.key);
        return { actions: out, pending: { id: action.id, code: 'WAITING_FOR_SETTING', message: e.message } };
      }
      if (e instanceof DomainError) return { actions: out, pending: { id: action.id, code: 'TRY_AGAIN', message: e.message } };
      console.error('[custody] sync: a step could not be applied now', { actionId: action.id, kind: action.kind, error: errorSummary(e) });
      return { actions: out, pending: { id: action.id, code: 'TRY_AGAIN', message: 'This step could not be sent now. It is kept on the phone; try again in a few minutes.' } };
    }
  }
  return { actions: out, pending: null };
}

/**
 * Route /custody/sync (POST JSON, same-origin, session): syncBatchSchema, applied in device order through A's services with
 * client_action_id; each action must be the session's staff and device; a replay is a no-op (PK = the action id);
 * conflicts (lot moved / frozen / hand-over cancelled or taken / reference changed) → CONFLICT row + custody.syncConflict
 * (OH) + freeze per custody.syncConflict (unset → freeze); never overwrites.
 */
export async function syncOfflineActions(db: DbOrTx, actor: Actor, batch: unknown): Promise<SyncResult> {
  return syncFieldActions(db, actor, batch);
}

export interface SyncConflictRow {
  id: string;
  kind: OfflineActionKind;
  result: Exclude<OfflineActionResult, 'APPLIED'>;
  reason: string;
  lotId: string | null;
  lotNo: string | null;
  lotFrozen: boolean;
  runnerName: string;
  deviceRecordedAt: Date;
  receivedAt: Date;
  deviceAheadOfServer: boolean;
}

/**
 * The steps that did not apply and are not resolved yet (custody.view; branch-scoped through the lot; not for a field
 * runner, whose own results are on their phone), newest first.
 */
export async function listSyncConflicts(db: DbOrTx, actor: Actor): Promise<SyncConflictRow[]> {
  assertCan(actor, 'custody.view');
  if (isRunnerOnly(actor)) throw new ForbiddenError();
  const scope = branchScope(actor, 'custody.view');
  const rows = await db
    .select({
      id: custodyOfflineActions.id, kind: custodyOfflineActions.kind, result: custodyOfflineActions.result,
      reason: sql<string>`coalesce(${custodyOfflineActions.conflictReason}, ${custodyOfflineActions.rejectedReason})`,
      lotId: custodyOfflineActions.lotId, lotNo: goldLots.lotNo, lotFrozen: goldLots.frozen, lotBranchId: goldLots.branchId,
      runnerName: sql<string>`(SELECT s.name FROM staff s WHERE s.id = ${custodyOfflineActions.staffId})`,
      deviceRecordedAt: custodyOfflineActions.deviceRecordedAt, receivedAt: custodyOfflineActions.receivedAt,
    })
    .from(custodyOfflineActions)
    .leftJoin(goldLots, eq(goldLots.id, custodyOfflineActions.lotId))
    .leftJoin(custodySyncResolutions, eq(custodySyncResolutions.offlineActionId, custodyOfflineActions.id))
    .where(and(
      sql`${custodyOfflineActions.result} <> 'APPLIED'`, isNull(custodySyncResolutions.offlineActionId),
      // Branch-scoped people see their branch's lots (a step with no lot is for the all-branch roles).
      ...(scope === null ? [] : [eq(goldLots.branchId, scope)]),
    ))
    .orderBy(desc(custodyOfflineActions.receivedAt))
    .limit(200);
  return rows
    .map(({ lotBranchId: _b, ...r }) => ({
      ...r, result: r.result as SyncConflictRow['result'], lotFrozen: r.lotFrozen ?? false,
      deviceAheadOfServer: r.deviceRecordedAt.getTime() > r.receivedAt.getTime(),
    }));
}

/** custody.conflicts.resolve — the OH notes what was found (custody_sync_resolutions); the stale action is never re-applied. */
export async function resolveSyncConflict(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  const i = parseInput(resolveSyncConflictInputSchema, input);
  assertCan(actor, 'custody.conflicts.resolve');
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ id: custodyOfflineActions.id, result: custodyOfflineActions.result, kind: custodyOfflineActions.kind, branchId: goldLots.branchId, lotNo: goldLots.lotNo })
      .from(custodyOfflineActions).leftJoin(goldLots, eq(goldLots.id, custodyOfflineActions.lotId))
      .where(eq(custodyOfflineActions.id, i.offlineActionId));
    if (!row) throw new NotFoundError('This sync conflict was not found.');
    assertCan(actor, 'custody.conflicts.resolve', { branchId: row.branchId });
    if (row.result === 'APPLIED') throw new ValidationError('This step was applied; there is nothing to resolve.');
    const [made] = await tx.insert(custodySyncResolutions).values({ offlineActionId: row.id, resolvedBy: actor.staffId, note: i.note })
      .onConflictDoNothing().returning({ id: custodySyncResolutions.offlineActionId });
    if (!made) throw new ConflictError('This conflict has already been resolved.');
    await completeActionItemsByDedupeKey(tx, `custody.syncConflict:${row.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.sync_conflict_resolved', entityType: 'custody_offline_action', entityId: row.id,
      after: { kind: row.kind, result: row.result, lotNo: row.lotNo }, ip: actor.ip,
    });
  });
}
