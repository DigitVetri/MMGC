// Track C: the offline queue's sync (syncOfflineActions / resolveSyncConflict) against a real DB and the real kernel.
// Integration (E): the steps run through track A's real startHandover / receiveHandover (the test double is gone); a
// thin wrapper only injects failures for the "not a business refusal" cases. Track D's checkTransitCover is a spy here
// (alert only, called in the receipt's transaction); c-sync-wired.test.ts runs it for real. Covers: idempotency (replay = no-op, the same action twice at once), device order, skewed clocks, every
// conflict class (never overwritten, OH item, freeze per custody.syncConflict — unset → freeze), GPS rules, the
// session's staff and device, a transient failure leaving the action queued, and the OH's resolution.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  actionItems, and, auditLog, createDb, custodyEvents, custodyHandovers, custodyOfflineActions, custodySyncResolutions, custodyTransitPings, desc, eq,
  goldLotFreezes, goldLots, isNull, settings, type Db,
} from '@mmgc/db';
import { createTestDb, moveTestGoldLot, type TestDb } from '@mmgc/db/testing';
import { custodyPhotoS3Key } from '@mmgc/domain';
import { ConflictError, ForbiddenError, ValidationError, newDeviceId, type Actor } from '@mmgc/platform';
import { makeStaff, seedBranch } from '@mmgc/platform/testing';
import { atLocation, lotAtCounter, setupCustodyWorld, startRawHandover, withPerson, type CustodyWorld, type Person } from './test-support/world';

const handover = vi.hoisted(() => ({ startFails: null as Error | null, receiveFails: null as Error | null }));
vi.mock('./handover', async (orig) => {
  const real = await orig<typeof import('./handover')>();
  return {
    ...real,
    startHandover: vi.fn(async (...a: Parameters<typeof real.startHandover>) => {
      if (handover.startFails) throw handover.startFails;
      return real.startHandover(...a);
    }),
    receiveHandover: vi.fn(async (...a: Parameters<typeof real.receiveHandover>) => {
      if (handover.receiveFails) throw handover.receiveFails;
      return real.receiveHandover(...a);
    }),
  };
});
const checkTransitCover = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('./insurance-check', async (orig) => ({ ...(await orig<typeof import('./insurance-check')>()), checkTransitCover }));

const { isQueueableFieldLeg, receiveConflict, resolveSyncConflict, startConflict, syncFieldActions, syncOfflineActions, listSyncConflicts } = await import('./sync');
const { custodyConsistencyViolations, freezeLotInTx } = await import('./core');
const { receiveHandover } = await import('./handover');

let t: TestDb;
let w: CustodyWorld;
const GEO = { status: 'OK' as const, lat: 13.0827, lng: 80.2707, accuracyM: 15 };
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();

beforeAll(async () => {
  t = await createTestDb();
  w = await setupCustodyWorld(t.db);
  await setSetting('custody.runnerLocation', { whenUnavailable: 'ALLOW_WITH_REASON_AND_ALERT' });
});
afterAll(async () => { await t.drop(); });
beforeEach(() => {
  handover.startFails = null;
  handover.receiveFails = null;
  checkTransitCover.mockClear();
});

async function setSetting(key: string, value: unknown, db: Db = t.db) {
  const rows = await db.select({ v: settings.version }).from(settings).where(eq(settings.key, key));
  await db.insert(settings).values({ key, version: Math.max(0, ...rows.map((r) => r.v)) + 1, value });
}

/** A lot in locker1 with a PENDING hand-over to the runner (what locker1 starts on A's screen). */
async function pendingToRunner(runner: Person = w.runner) {
  const lot = await lotAtCounter(t.db, w);
  await moveTestGoldLot(t.db, lot.id, { locationId: w.locker1Id, staffId: w.locker1.id }, { giverStaffId: w.appraiser.id });
  const handoverId = await startRawHandover(t.db, lot.id, atLocation(w.locker1Id, w.locker1.id), withPerson(runner.id), w.locker1);
  return { lot, handoverId };
}

/** A lot the runner carries (received normally). */
async function carried(runner: Person = w.runner) {
  const lot = await lotAtCounter(t.db, w);
  await moveTestGoldLot(t.db, lot.id, { locationId: w.locker1Id, staffId: w.locker1.id }, { giverStaffId: w.appraiser.id });
  await moveTestGoldLot(t.db, lot.id, { staffId: runner.id }, { giverStaffId: w.locker1.id });
  return lot;
}

const photo = (lotId: string, scopeId: string) => [custodyPhotoS3Key(lotId, scopeId, randomUUID(), 'image/jpeg')];
const receive = (lotId: string, handoverId: string, o: { grams?: string; geo?: unknown; at?: string; staffId?: string; id?: string; mismatch?: string } = {}) => ({
  id: o.id ?? randomUUID(), kind: 'RECEIVE_HANDOVER' as const, deviceRecordedAt: o.at ?? iso(-60_000), staffId: o.staffId ?? w.runner.id,
  payload: {
    handoverId, weighedGrossGrams: o.grams ?? '10.250', photoKeys: photo(lotId, handoverId), geo: o.geo ?? GEO,
    ...(o.mismatch ? { photoMismatch: true, photoMismatchNote: o.mismatch } : {}),
  },
});
const deliver = (lotId: string, o: { to?: unknown; geo?: unknown; at?: string; id?: string } = {}) => ({
  id: o.id ?? randomUUID(), kind: 'START_HANDOVER' as const, deviceRecordedAt: o.at ?? iso(-30_000), staffId: w.runner.id,
  payload: { lotId, purpose: 'TRANSFER', to: o.to ?? { kind: 'LOCATION', locationId: w.locker2Id, staffId: null, role: 'LOCKER' }, geo: o.geo ?? GEO },
});
const checkpoint = (lotIds: string[], o: { kind?: string; at?: string; id?: string } = {}) => ({
  id: o.id ?? randomUUID(), kind: 'CHECKPOINT' as const, deviceRecordedAt: o.at ?? iso(-45_000), staffId: w.runner.id,
  payload: { kind: o.kind ?? 'DEPARTED', lotIds, geo: GEO },
});

const actionRow = async (id: string) => (await t.db.select().from(custodyOfflineActions).where(eq(custodyOfflineActions.id, id)))[0];
const lotRow = async (id: string) => (await t.db.select().from(goldLots).where(eq(goldLots.id, id)))[0]!;
const openFreeze = async (lotId: string) =>
  (await t.db.select().from(goldLotFreezes).where(and(eq(goldLotFreezes.lotId, lotId), isNull(goldLotFreezes.unfrozenAt))))[0];

describe('applying the queue in device order', () => {
  it('an offline receipt: the kernel event is marked offline with the phone\'s time; the gold is with the runner; D\'s transit cover runs in the receipt\'s transaction', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const a = receive(lot.id, handoverId);
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [a] });
    expect(r.actions).toEqual([expect.objectContaining({ id: a.id, kind: 'RECEIVE_HANDOVER', result: 'APPLIED', reason: null, replayed: false, handoverId })]);
    const eventId = r.actions[0]!.eventId!;
    const [e] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.id, eventId));
    expect(e).toMatchObject({
      kind: 'HANDOVER', offline: true, offlineActionId: a.id, deviceRecordedAt: new Date(a.deviceRecordedAt), recordedBy: w.runner.id,
      deviceId: w.runner.actor.deviceId, geoStatus: 'OK', toKind: 'STAFF', toStaffId: w.runner.id, withinTolerance: true,
    });
    expect(await lotRow(lot.id)).toMatchObject({ location: 'STAFF', holderStaffId: w.runner.id, frozen: false });
    expect((await t.db.select().from(custodyHandovers).where(eq(custodyHandovers.id, handoverId)))[0]!.status).toBe('RECEIVED');
    expect(await actionRow(a.id)).toMatchObject({
      staffId: w.runner.id, deviceId: w.runner.actor.deviceId, kind: 'RECEIVE_HANDOVER', lotId: lot.id, result: 'APPLIED', resultingHandoverId: handoverId,
      deviceRecordedAt: new Date(a.deviceRecordedAt),
    });
    expect(checkTransitCover).toHaveBeenCalledTimes(1);
    expect(checkTransitCover).toHaveBeenCalledWith(expect.anything(), { handoverId });
    const [audit] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
    expect(audit).toMatchObject({ action: 'custody.offline_action', entityType: 'custody_offline_action', entityId: a.id });
    expect(audit!.after).toMatchObject({ kind: 'RECEIVE_HANDOVER', result: 'APPLIED', lotNo: lot.lotNo, deviceAheadOfServer: false });
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('a replay (the same batch sent again) is a no-op: the stored results come back marked replayed; one event, one action row', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const a = receive(lot.id, handoverId);
    const first = await syncOfflineActions(t.db, w.runner.actor, { actions: [a] });
    const again = await syncOfflineActions(t.db, w.runner.actor, { actions: [a] });
    expect(again.actions[0]).toMatchObject({ id: a.id, result: 'APPLIED', replayed: true, eventId: first.actions[0]!.eventId, handoverId });
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.offlineActionId, a.id))).toHaveLength(1);
    expect(await t.db.select().from(custodyOfflineActions).where(eq(custodyOfflineActions.id, a.id))).toHaveLength(1);
    expect(checkTransitCover).toHaveBeenCalledTimes(1);
  });

  it('receive → checkpoint → start the delivery, in the phone\'s order (the device clocks need not agree with it)', async () => {
    const { lot, handoverId } = await pendingToRunner();
    // The phone's clock went back between the steps: the queue order still rules.
    const batch = [receive(lot.id, handoverId, { at: iso(-10_000) }), checkpoint([lot.id], { at: iso(-50_000) }), deliver(lot.id, { at: iso(-40_000) })];
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: batch });
    expect(r.actions.map((x) => x.result)).toEqual(['APPLIED', 'APPLIED', 'APPLIED']);
    const [ping] = await t.db.select().from(custodyTransitPings).where(eq(custodyTransitPings.offlineActionId, batch[1]!.id));
    expect(ping).toMatchObject({ kind: 'DEPARTED', offline: true, lotIds: [lot.id], deviceRecordedAt: new Date(batch[1]!.deviceRecordedAt) });
    const [h] = await t.db.select().from(custodyHandovers).where(eq(custodyHandovers.clientActionId, batch[2]!.id));
    expect(h).toMatchObject({ status: 'PENDING_RECEIPT', fromKind: 'STAFF', fromStaffId: w.runner.id, toKind: 'LOCATION', toLocationId: w.locker2Id, toRole: 'LOCKER', startGeoStatus: 'OK' });
    expect(r.actions[2]).toMatchObject({ handoverId: h!.id, eventId: null });
    expect(await actionRow(batch[2]!.id)).toMatchObject({ result: 'APPLIED', resultingHandoverId: h!.id, lotId: lot.id });
    // The same steps in the wrong order: the delivery comes first, while the runner does not hold the lot yet → conflict.
    const two = await pendingToRunner();
    const wrong = [deliver(two.lot.id), receive(two.lot.id, two.handoverId)];
    const r2 = await syncOfflineActions(t.db, w.runner.actor, { actions: wrong });
    expect(r2.actions[0]).toMatchObject({ result: 'CONFLICT', reason: 'LOT_MOVED' });
    // The lot froze on that conflict (setting unset → freeze), so the receipt after it conflicts too and is not applied.
    expect(r2.actions[1]).toMatchObject({ result: 'CONFLICT', reason: 'LOT_FROZEN' });
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('a weight mismatch on an offline receipt is a normal freeze (RECEIVED_FROZEN), not a sync conflict', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const a = receive(lot.id, handoverId, { grams: '10.130' });
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [a] });
    expect(r.actions[0]).toMatchObject({ result: 'APPLIED', reason: null });
    expect((await t.db.select().from(custodyHandovers).where(eq(custodyHandovers.id, handoverId)))[0]!.status).toBe('RECEIVED_FROZEN');
    expect(await openFreeze(lot.id)).toMatchObject({ cause: 'WEIGHT_MISMATCH', differenceMg: -120, offlineActionId: a.id });
    expect(await lotRow(lot.id)).toMatchObject({ location: 'STAFF', holderStaffId: w.runner.id, frozen: true });
  });

  it('skewed clocks: the phone\'s time is kept, the server\'s is authoritative, a phone clock ahead of the server is noted', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const ahead = receive(lot.id, handoverId, { at: iso(2 * 3_600_000) });
    const r = await syncFieldActions(t.db, w.runner.actor, { actions: [ahead] });
    expect(r.actions[0]).toMatchObject({ result: 'APPLIED', deviceAheadOfServer: true });
    const row = await actionRow(ahead.id);
    expect(row!.deviceRecordedAt.toISOString()).toBe(ahead.deviceRecordedAt);
    expect(row!.receivedAt.getTime()).toBeLessThan(row!.deviceRecordedAt.getTime());
    const [e] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.offlineActionId, ahead.id));
    expect(e!.createdAt.getTime()).toBeLessThan(e!.deviceRecordedAt!.getTime());
    const [audit] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'custody.offline_action'), eq(auditLog.entityId, ahead.id)));
    expect(audit!.after).toMatchObject({ deviceAheadOfServer: true });
    // Two days behind (offline that long): applied, nothing noted.
    const late = checkpoint([lot.id], { at: iso(-2 * 86_400_000) });
    expect((await syncFieldActions(t.db, w.runner.actor, { actions: [late] })).actions[0]).toMatchObject({ result: 'APPLIED', deviceAheadOfServer: false });
  });
});

describe('conflicts: recorded, sent to the OH, never overwritten; the lot frozen per custody.syncConflict (unset → freeze)', () => {
  it('a hand-over cancelled meanwhile: CONFLICT, no event, the OH item, a SYNC_CONFLICT freeze, and the MDs asked to set the rule', async () => {
    const { lot, handoverId } = await pendingToRunner();
    await t.db.update(custodyHandovers).set({ status: 'CANCELLED', cancelledBy: w.locker1.id, cancelledAt: new Date(), cancelReason: 'Runner did not come' })
      .where(eq(custodyHandovers.id, handoverId));
    const a = receive(lot.id, handoverId);
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [a] });
    expect(r.actions[0]).toMatchObject({ result: 'CONFLICT', reason: 'HANDOVER_CANCELLED', eventId: null, handoverId });
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.offlineActionId, a.id))).toHaveLength(0);
    expect(await lotRow(lot.id)).toMatchObject({ location: 'LOCKER', locationId: w.locker1Id, frozen: true });
    expect(await openFreeze(lot.id)).toMatchObject({ cause: 'SYNC_CONFLICT', offlineActionId: a.id, raisedBy: null });
    expect(await actionRow(a.id)).toMatchObject({ result: 'CONFLICT', conflictReason: 'HANDOVER_CANCELLED', lotId: lot.id });
    const [item] = await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.syncConflict:${a.id}`));
    expect(item).toMatchObject({ kind: 'custody.syncConflict', assigneeRole: 'OH', branchId: w.branchId, params: { lotNo: lot.lotNo }, href: '/custody/transit#sync-conflicts' });
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, 'custody.settingsMissing:custody.syncConflict'), isNull(actionItems.doneAt)))).toHaveLength(1);
    expect(checkTransitCover).not.toHaveBeenCalled();
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('a hand-over already received (on another screen): CONFLICT HANDOVER_TAKEN; the earlier receipt stands', async () => {
    const { lot, handoverId } = await pendingToRunner();
    await receiveHandover(t.db, w.runner.actor, { handoverId, weighedGrossGrams: '10.250', photoKeys: photo(lot.id, handoverId), geo: GEO });
    const before = await lotRow(lot.id);
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [receive(lot.id, handoverId, { grams: '10.000' })] });
    expect(r.actions[0]).toMatchObject({ result: 'CONFLICT', reason: 'HANDOVER_TAKEN' });
    const after = await lotRow(lot.id);
    expect(after).toMatchObject({ location: before.location, holderStaffId: before.holderStaffId, lastEventSeq: before.lastEventSeq, frozen: true });
  });

  it('a lot frozen meanwhile: CONFLICT LOT_FROZEN; the open freeze stays the only one', async () => {
    const { lot, handoverId } = await pendingToRunner();
    await t.db.transaction((tx) => freezeLotInTx(tx, w.oh.actor, { lotId: lot.id, cause: 'STAFF_FLAG', note: 'Photo looks different' }));
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [receive(lot.id, handoverId)] });
    expect(r.actions[0]).toMatchObject({ result: 'CONFLICT', reason: 'LOT_FROZEN' });
    expect(await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot.id))).toHaveLength(1);
    expect(await openFreeze(lot.id)).toMatchObject({ cause: 'STAFF_FLAG' });
  });

  it('a delivery of a lot the runner no longer holds: CONFLICT LOT_MOVED; a checkpoint naming it: CONFLICT LOT_NOT_HELD (no ping written)', async () => {
    const lot = await carried();
    await moveTestGoldLot(t.db, lot.id, { locationId: w.locker2Id, staffId: w.locker2.id }, { giverStaffId: w.runner.id });
    const cp = checkpoint([lot.id]);
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [deliver(lot.id), cp] });
    expect(r.actions.map((x) => [x.result, x.reason])).toEqual([['CONFLICT', 'LOT_MOVED'], ['CONFLICT', 'LOT_NOT_HELD']]);
    expect(await t.db.select().from(custodyTransitPings).where(eq(custodyTransitPings.offlineActionId, cp.id))).toHaveLength(0);
    // Frozen by the delivery's conflict (a gold step), not by the checkpoint (see the next test).
    expect(await lotRow(lot.id)).toMatchObject({ location: 'LOCKER', locationId: w.locker2Id, frozen: true });
  });

  it('a stale checkpoint (the lot was handed over since, legitimately): CONFLICT LOT_NOT_HELD for the OH, but the lot is NOT frozen — a checkpoint is not a movement (review C-I3)', async () => {
    const lot = await carried();
    await moveTestGoldLot(t.db, lot.id, { locationId: w.locker2Id, staffId: w.locker2.id }, { giverStaffId: w.runner.id });
    const cp = checkpoint([lot.id], { kind: 'PING' });
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [cp] });
    expect(r.actions[0]).toMatchObject({ result: 'CONFLICT', reason: 'LOT_NOT_HELD' });
    expect(await actionRow(cp.id)).toMatchObject({ result: 'CONFLICT', conflictReason: 'LOT_NOT_HELD', lotId: lot.id });
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `custody.syncConflict:${cp.id}`), isNull(actionItems.doneAt)))).toHaveLength(1);
    expect(await lotRow(lot.id)).toMatchObject({ location: 'LOCKER', locationId: w.locker2Id, frozen: false });
    expect(await openFreeze(lot.id)).toBeUndefined();
  });

  it('a delivery while one is already waiting: CONFLICT LOT_HAS_OPEN_HANDOVER', async () => {
    const lot = await carried();
    await syncOfflineActions(t.db, w.runner.actor, { actions: [deliver(lot.id)] });
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [deliver(lot.id, { to: { kind: 'STAFF', locationId: null, staffId: w.oh.id, role: null } })] });
    expect(r.actions[0]).toMatchObject({ result: 'CONFLICT', reason: 'LOT_HAS_OPEN_HANDOVER' });
  });

  it('with custody.syncConflict { freezeLot: false }: recorded and sent to the OH, the lot not frozen, no "set it" item', async () => {
    const t2 = await createTestDb();
    try {
      const w2 = await setupCustodyWorld(t2.db);
      await setSetting('custody.runnerLocation', { whenUnavailable: 'REFUSE' }, t2.db);
      await setSetting('custody.syncConflict', { freezeLot: false }, t2.db);
      const lot = await lotAtCounter(t2.db, w2);
      await moveTestGoldLot(t2.db, lot.id, { locationId: w2.locker1Id, staffId: w2.locker1.id }, { giverStaffId: w2.appraiser.id });
      const h = await startRawHandover(t2.db, lot.id, atLocation(w2.locker1Id, w2.locker1.id), withPerson(w2.runner.id), w2.locker1);
      await t2.db.update(custodyHandovers).set({ status: 'CANCELLED', cancelledBy: w2.locker1.id, cancelledAt: new Date(), cancelReason: 'Wrong runner' })
        .where(eq(custodyHandovers.id, h));
      const a = { ...receive(lot.id, h), staffId: w2.runner.id };
      const r = await syncOfflineActions(t2.db, w2.runner.actor, { actions: [a] });
      expect(r.actions[0]).toMatchObject({ result: 'CONFLICT', reason: 'HANDOVER_CANCELLED' });
      expect((await t2.db.select().from(goldLots).where(eq(goldLots.id, lot.id)))[0]!.frozen).toBe(false);
      expect(await t2.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.syncConflict:${a.id}`))).toHaveLength(1);
      expect(await t2.db.select().from(actionItems).where(eq(actionItems.dedupeKey, 'custody.settingsMissing:custody.syncConflict'))).toHaveLength(0);
    } finally {
      await t2.drop();
    }
  });

  it('the classification itself, for every class (pure): cancelled, taken, frozen, moved, reference changed, not for this runner', () => {
    const lot = { id: 'L', location: 'LOCKER' as const, locationId: 'K1', holderStaffId: 'locker', frozen: false, referenceGrossMg: 10_250, referenceNetMg: 10_000 };
    const h = {
      status: 'PENDING_RECEIPT' as const, purpose: 'TRANSFER' as const, fromKind: 'LOCATION' as const, fromLocationId: 'K1', fromStaffId: 'locker',
      toKind: 'STAFF' as const, toStaffId: 'me', referenceGrossMg: 10_250, referenceNetMg: 10_000,
    };
    expect(receiveConflict(h, lot, 'me')).toBeNull();
    expect(receiveConflict({ ...h, toStaffId: 'someone' }, lot, 'me')).toEqual({ result: 'REJECTED', reason: 'NOT_FOR_YOU' });
    expect(receiveConflict({ ...h, status: 'CANCELLED' }, lot, 'me')).toEqual({ result: 'CONFLICT', reason: 'HANDOVER_CANCELLED' });
    expect(receiveConflict({ ...h, status: 'RECEIVED' }, lot, 'me')).toEqual({ result: 'CONFLICT', reason: 'HANDOVER_TAKEN' });
    expect(receiveConflict({ ...h, status: 'RECEIVED_FROZEN' }, lot, 'me')).toEqual({ result: 'CONFLICT', reason: 'HANDOVER_TAKEN' });
    expect(receiveConflict(h, { ...lot, frozen: true }, 'me')).toEqual({ result: 'CONFLICT', reason: 'LOT_FROZEN' });
    expect(receiveConflict(h, { ...lot, locationId: 'K2' }, 'me')).toEqual({ result: 'CONFLICT', reason: 'LOT_MOVED' });
    expect(receiveConflict(h, { ...lot, location: 'STAFF', locationId: null, holderStaffId: 'x' }, 'me')).toEqual({ result: 'CONFLICT', reason: 'LOT_MOVED' });
    expect(receiveConflict(h, { ...lot, referenceGrossMg: 10_200 }, 'me')).toEqual({ result: 'CONFLICT', reason: 'REFERENCE_CHANGED' });
    expect(receiveConflict(h, { ...lot, referenceNetMg: 9_990 }, 'me')).toEqual({ result: 'CONFLICT', reason: 'REFERENCE_CHANGED' });
    const held = { ...lot, location: 'STAFF' as const, locationId: null, holderStaffId: 'me' };
    const ref = { referenceGrossMg: 10_250, referenceNetMg: 10_000 };
    expect(startConflict(held, ref, 'me', false)).toBeNull();
    expect(startConflict({ ...held, holderStaffId: 'other' }, ref, 'me', false)).toEqual({ result: 'CONFLICT', reason: 'LOT_MOVED' });
    expect(startConflict(lot, ref, 'me', false)).toEqual({ result: 'CONFLICT', reason: 'LOT_MOVED' });
    expect(startConflict({ ...held, frozen: true }, ref, 'me', false)).toEqual({ result: 'CONFLICT', reason: 'LOT_FROZEN' });
    expect(startConflict(held, ref, 'me', true)).toEqual({ result: 'CONFLICT', reason: 'LOT_HAS_OPEN_HANDOVER' });
    expect(startConflict(held, { ...ref, referenceGrossMg: 10_300 }, 'me', false)).toEqual({ result: 'CONFLICT', reason: 'REFERENCE_CHANGED' });
  });
});

describe('who may send, the runner-location rule, and what waits', () => {
  it('another person\'s step, a non-runner, or a sign-in without a device id: the whole batch is refused, nothing recorded', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const a = receive(lot.id, handoverId, { staffId: w.locker2.id });
    await expect(syncOfflineActions(t.db, w.runner.actor, { actions: [a] })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await actionRow(a.id)).toBeUndefined();
    const [audit] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
    expect(audit).toMatchObject({ action: 'custody.sync_refused', actorStaffId: w.runner.id });
    expect(JSON.stringify(audit!.after)).toContain(a.id);
    await expect(syncOfflineActions(t.db, w.locker1.actor, { actions: [receive(lot.id, handoverId, { staffId: w.locker1.id })] })).rejects.toBeInstanceOf(ForbiddenError);
    const noDevice: Actor = { ...w.runner.actor, deviceId: undefined };
    await expect(syncOfflineActions(t.db, noDevice, { actions: [receive(lot.id, handoverId)] })).rejects.toThrow(/sign in again/i);
    await expect(syncOfflineActions(t.db, w.runner.actor, { actions: [] })).rejects.toBeInstanceOf(ValidationError);
    await expect(syncOfflineActions(t.db, w.runner.actor, { actions: [{ ...receive(lot.id, handoverId), kind: 'EXPLODE' }] })).rejects.toBeInstanceOf(ValidationError);
  });

  it('a hand-over that is not addressed to this runner, or unknown: REJECTED (recorded), no event', async () => {
    const other = await pendingToRunner(w.oh);
    const a = receive(other.lot.id, other.handoverId);
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [a, receive(other.lot.id, randomUUID())] });
    expect(r.actions.map((x) => [x.result, x.reason])).toEqual([['REJECTED', 'NOT_FOR_YOU'], ['REJECTED', 'UNKNOWN_HANDOVER']]);
    expect(await actionRow(a.id)).toMatchObject({ result: 'REJECTED', rejectedReason: 'NOT_FOR_YOU' });
    expect((await lotRow(other.lot.id)).frozen).toBe(false);
  });

  it('Q9 (a): a person-to-person leg needs a signal — never applied from the queue (REJECTED NEEDS_SIGNAL, OH told), nothing moves', async () => {
    const s2 = await makeStaff(t.db, { roles: ['FIELD_RUNNER'] });
    const runner2: Person = { id: s2.id, actor: { ...s2.actor, deviceId: newDeviceId() } };
    // The runner's own delivery to another person, queued offline.
    const mine = await carried();
    const toPerson = deliver(mine.id, { to: { kind: 'STAFF', locationId: null, staffId: runner2.id, role: null } });
    // Another runner's hand-over to this runner (runner → runner), received offline.
    const theirs = await carried(runner2);
    const h = await startRawHandover(t.db, theirs.id, withPerson(runner2.id), withPerson(w.runner.id), runner2);
    const fromPerson = receive(theirs.id, h);
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [toPerson, fromPerson] });
    expect(r.actions.map((x) => [x.result, x.reason])).toEqual([['REJECTED', 'NEEDS_SIGNAL'], ['REJECTED', 'NEEDS_SIGNAL']]);
    expect(await t.db.select().from(custodyHandovers).where(eq(custodyHandovers.clientActionId, toPerson.id))).toHaveLength(0);
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.offlineActionId, fromPerson.id))).toHaveLength(0);
    expect(await lotRow(mine.id)).toMatchObject({ location: 'STAFF', holderStaffId: w.runner.id, frozen: false });
    expect(await lotRow(theirs.id)).toMatchObject({ location: 'STAFF', holderStaffId: runner2.id, frozen: false });
    const items = await t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'custody.syncConflict'), isNull(actionItems.doneAt)));
    expect(items.map((i) => i.dedupeKey)).toEqual(expect.arrayContaining([`custody.syncConflict:${toPerson.id}`, `custody.syncConflict:${fromPerson.id}`]));
    expect(isQueueableFieldLeg('LOCATION', 'STAFF')).toBe(true);
    expect(isQueueableFieldLeg('STAFF', 'LOCATION')).toBe(true);
    expect(isQueueableFieldLeg('STAFF', 'STAFF')).toBe(false);
    expect(isQueueableFieldLeg('LOCATION', 'LOCATION')).toBe(false);
  });

  it('runner location unset: the step waits (nothing recorded, the MDs asked), and the steps after it are not sent', async () => {
    const t2 = await createTestDb();
    try {
      const w2 = await setupCustodyWorld(t2.db);
      const lot = await lotAtCounter(t2.db, w2);
      await moveTestGoldLot(t2.db, lot.id, { locationId: w2.locker1Id, staffId: w2.locker1.id }, { giverStaffId: w2.appraiser.id });
      const h = await startRawHandover(t2.db, lot.id, atLocation(w2.locker1Id, w2.locker1.id), withPerson(w2.runner.id), w2.locker1);
      const a = { ...receive(lot.id, h), staffId: w2.runner.id };
      const b = { ...checkpoint([lot.id]), staffId: w2.runner.id };
      const r = await syncFieldActions(t2.db, w2.runner.actor, { actions: [a, b] });
      expect(r.actions).toEqual([]);
      expect(r.pending).toEqual({ id: a.id, code: 'WAITING_FOR_SETTING', message: expect.stringMatching(/An MD must choose what happens when a runner's phone has no location/) });
      expect(await t2.db.select().from(custodyOfflineActions)).toHaveLength(0);
      expect(await t2.db.select().from(actionItems).where(eq(actionItems.dedupeKey, 'custody.settingsMissing:custody.runnerLocation'))).toHaveLength(1);
      // Once set, the same queue goes through.
      await setSetting('custody.runnerLocation', { whenUnavailable: 'REFUSE' }, t2.db);
      const r2 = await syncFieldActions(t2.db, w2.runner.actor, { actions: [a, b] });
      expect(r2.actions.map((x) => x.result)).toEqual(['APPLIED', 'APPLIED']);
      expect(r2.pending).toBeNull();
    } finally {
      await t2.drop();
    }
  });

  it('REFUSE and no location: REJECTED (recorded) with the OH told; ALLOW with a reason: applied, and the OH alerted (custody.locationUnavailable)', async () => {
    const t2 = await createTestDb();
    try {
      const w2 = await setupCustodyWorld(t2.db);
      await setSetting('custody.runnerLocation', { whenUnavailable: 'REFUSE' }, t2.db);
      const mk = async () => {
        const lot = await lotAtCounter(t2.db, w2);
        await moveTestGoldLot(t2.db, lot.id, { locationId: w2.locker1Id, staffId: w2.locker1.id }, { giverStaffId: w2.appraiser.id });
        return { lot, h: await startRawHandover(t2.db, lot.id, atLocation(w2.locker1Id, w2.locker1.id), withPerson(w2.runner.id), w2.locker1) };
      };
      const one = await mk();
      const refused = { ...receive(one.lot.id, one.h, { geo: { status: 'DENIED', reason: 'permission off' } }), staffId: w2.runner.id };
      const r = await syncOfflineActions(t2.db, w2.runner.actor, { actions: [refused] });
      expect(r.actions[0]).toMatchObject({ result: 'REJECTED', reason: 'LOCATION_REFUSED' });
      expect((await t2.db.select().from(custodyHandovers).where(eq(custodyHandovers.id, one.h)))[0]!.status).toBe('PENDING_RECEIPT');
      expect(await t2.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.syncConflict:${refused.id}`))).toHaveLength(1);
      expect((await t2.db.select().from(goldLots).where(eq(goldLots.id, one.lot.id)))[0]!.frozen).toBe(false);

      await setSetting('custody.runnerLocation', { whenUnavailable: 'ALLOW_WITH_REASON_AND_ALERT' }, t2.db);
      const two = await mk();
      const noReason = { ...receive(two.lot.id, two.h, { geo: { status: 'UNAVAILABLE', reason: null } }), staffId: w2.runner.id };
      expect((await syncOfflineActions(t2.db, w2.runner.actor, { actions: [noReason] })).actions[0]).toMatchObject({ result: 'REJECTED', reason: 'LOCATION_REASON_MISSING' });
      const three = await mk();
      const allowed = { ...receive(three.lot.id, three.h, { geo: { status: 'UNAVAILABLE', reason: 'Inside the bank vault' } }), staffId: w2.runner.id };
      expect((await syncOfflineActions(t2.db, w2.runner.actor, { actions: [allowed] })).actions[0]).toMatchObject({ result: 'APPLIED' });
      // One OH alert per leg side — A's receiveHandover raises it; the sync adds no second item (review C-m6).
      const items = await t2.db.select().from(actionItems).where(and(eq(actionItems.kind, 'custody.locationUnavailable'), eq(actionItems.entityId, three.lot.id)));
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ assigneeRole: 'OH', branchId: w2.branchId, params: { lotNo: three.lot.lotNo }, dedupeKey: `custody.locationUnavailable:${three.h}:receive` });
      const [e] = await t2.db.select().from(custodyEvents).where(eq(custodyEvents.offlineActionId, allowed.id));
      expect(e).toMatchObject({ geoStatus: 'UNAVAILABLE', geoReason: 'Inside the bank vault', geoLat: null });
    } finally {
      await t2.drop();
    }
  });

  it('a failure that is not a business refusal (e.g. the connection dropped): the step stays queued — nothing recorded, the rest not sent; a retry applies it', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const a = receive(lot.id, handoverId);
    const b = checkpoint([lot.id]);
    handover.receiveFails = new Error('Connection terminated unexpectedly');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = await syncFieldActions(t.db, w.runner.actor, { actions: [a, b] });
    spy.mockRestore();
    expect(r.actions).toEqual([]);
    expect(r.pending).toMatchObject({ id: a.id, code: 'TRY_AGAIN' });
    expect(await actionRow(a.id)).toBeUndefined();
    expect((await lotRow(lot.id)).frozen).toBe(false);
    handover.receiveFails = null;
    const r2 = await syncFieldActions(t.db, w.runner.actor, { actions: [a, b] });
    expect(r2.actions.map((x) => x.result)).toEqual(['APPLIED', 'APPLIED']);
  });

  it('a refusal by track A\'s service after C\'s checks passed is classified (ConflictError → CONFLICT, ValidationError → REJECTED), never overwritten', async () => {
    const { lot, handoverId } = await pendingToRunner();
    handover.receiveFails = new ConflictError('Lot is busy elsewhere.');
    const a = receive(lot.id, handoverId);
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [a] });
    expect(r.actions[0]).toMatchObject({ result: 'CONFLICT', reason: 'REFUSED: Lot is busy elsewhere.' });
    handover.receiveFails = new ValidationError('Please correct the highlighted fields.');
    const two = await pendingToRunner();
    expect((await syncOfflineActions(t.db, w.runner.actor, { actions: [receive(two.lot.id, two.handoverId)] })).actions[0])
      .toMatchObject({ result: 'REJECTED', reason: 'INVALID: Please correct the highlighted fields.' });
  });

  it('the same step sent twice at once (two connections): applied exactly once', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const a = receive(lot.id, handoverId);
    const other = createDb(t.url, { max: 2 });
    try {
      const [x, y] = await Promise.all([
        syncFieldActions(t.db, w.runner.actor, { actions: [a] }),
        syncFieldActions(other.db, w.runner.actor, { actions: [a] }),
      ]);
      const outcomes = [x, y].map((s) => s.actions[0] ? `${s.actions[0].result}:${s.actions[0].replayed}` : `pending:${s.pending?.code}`).sort();
      expect(outcomes[0]).toBe('APPLIED:false');
      expect(['APPLIED:true', 'pending:TRY_AGAIN']).toContain(outcomes[1]);
    } finally {
      await other.pool.end();
    }
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.offlineActionId, a.id))).toHaveLength(1);
  });

  it('the same action id sent again with different content is not applied twice (the first stays)', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const a = receive(lot.id, handoverId);
    await syncFieldActions(t.db, w.runner.actor, { actions: [a] });
    const changed = { ...a, payload: { ...a.payload, weighedGrossGrams: '9.000' } };
    const r = await syncFieldActions(t.db, w.runner.actor, { actions: [changed] });
    expect(r.actions).toEqual([]);
    expect(r.pending).toMatchObject({ id: a.id, code: 'TRY_AGAIN' });
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.offlineActionId, a.id))).toHaveLength(1);
  });
});

describe('the OH resolves a conflict (resolveSyncConflict / listSyncConflicts)', () => {
  it('lists open conflicts, takes the OH\'s note, closes the item, never re-applies the step; once only; OH only', async () => {
    const { lot, handoverId } = await pendingToRunner();
    await t.db.update(custodyHandovers).set({ status: 'CANCELLED', cancelledBy: w.locker1.id, cancelledAt: new Date(), cancelReason: 'Runner late' })
      .where(eq(custodyHandovers.id, handoverId));
    const a = receive(lot.id, handoverId);
    await syncOfflineActions(t.db, w.runner.actor, { actions: [a] });
    const open = await listSyncConflicts(t.db, w.oh.actor);
    expect(open.find((c) => c.id === a.id)).toMatchObject({ lotNo: lot.lotNo, kind: 'RECEIVE_HANDOVER', result: 'CONFLICT', reason: 'HANDOVER_CANCELLED', runnerName: expect.any(String), lotFrozen: true });
    // Branch-scoped in the query (OH is an all-branch role): a Locker person of the lot's branch sees it, one of another
    // branch does not, and neither may resolve it; a field runner has no such list.
    const elsewhere = await seedBranch(t.db, `S${Math.floor(Math.random() * 900 + 100)}`);
    const lockerStaff = await makeStaff(t.db, { roles: ['LOCKER'] });
    const lockerHere: Actor = { ...lockerStaff.actor, branchId: (await lotRow(lot.id)).branchId };
    const lockerElsewhere: Actor = { ...lockerStaff.actor, branchId: elsewhere.id };
    expect((await listSyncConflicts(t.db, lockerHere)).some((c) => c.id === a.id)).toBe(true);
    expect((await listSyncConflicts(t.db, lockerElsewhere)).some((c) => c.id === a.id)).toBe(false);
    await expect(resolveSyncConflict(t.db, lockerHere, { offlineActionId: a.id, note: 'Not mine' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listSyncConflicts(t.db, w.runner.actor)).rejects.toBeInstanceOf(ForbiddenError);
    const before = await lotRow(lot.id);
    await expect(resolveSyncConflict(t.db, w.md.actor, { offlineActionId: a.id, note: 'Checked' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(resolveSyncConflict(t.db, w.oh.actor, { offlineActionId: a.id, note: 'x' })).rejects.toBeInstanceOf(ValidationError);
    await resolveSyncConflict(t.db, w.oh.actor, { offlineActionId: a.id, note: 'Runner never took it; the gold is in locker 1' });
    expect((await t.db.select().from(custodySyncResolutions).where(eq(custodySyncResolutions.offlineActionId, a.id)))[0])
      .toMatchObject({ resolvedBy: w.oh.id, note: 'Runner never took it; the gold is in locker 1' });
    expect((await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.syncConflict:${a.id}`)))[0]!.doneAt).not.toBeNull();
    const after = await lotRow(lot.id);
    expect(after).toMatchObject({ location: before.location, locationId: before.locationId, lastEventSeq: before.lastEventSeq, frozen: true });
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.offlineActionId, a.id))).toHaveLength(0);
    expect((await listSyncConflicts(t.db, w.oh.actor)).some((c) => c.id === a.id)).toBe(false);
    await expect(resolveSyncConflict(t.db, w.oh.actor, { offlineActionId: a.id, note: 'Again' })).rejects.toBeInstanceOf(ConflictError);
    const [audit] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
    expect(audit).toMatchObject({ action: 'custody.sync_conflict_resolved', entityId: a.id });
  });

  it('an applied step is not a conflict to resolve', async () => {
    const lot = await carried();
    const cp = checkpoint([lot.id]);
    await syncOfflineActions(t.db, w.runner.actor, { actions: [cp] });
    await expect(resolveSyncConflict(t.db, w.oh.actor, { offlineActionId: cp.id, note: 'Nothing to do' })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('as the app user (the grants hold for the sync)', () => {
  const USER = `mmgc_cust_c${randomBytes(4).toString('hex')}`;
  const PASS = randomBytes(18).toString('hex');
  let app: ReturnType<typeof createDb>;
  beforeAll(async () => {
    const owner = new pg.Client({ connectionString: t.url });
    await owner.connect();
    await owner.query(`CREATE ROLE ${USER} LOGIN PASSWORD '${PASS}' IN ROLE mmgc_app`);
    const g = await owner.query(`SELECT c.relname AS t, bool_or((tg.tgtype::int & 16) <> 0) AS u, bool_or((tg.tgtype::int & 8) <> 0) AS d
      FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_proc p ON p.oid = tg.tgfoid WHERE p.proname = 'forbid_mutation' GROUP BY c.relname`);
    for (const r of g.rows as { t: string; u: boolean; d: boolean }[]) {
      const privs = [r.u && 'UPDATE', r.d && 'DELETE', 'TRUNCATE'].filter(Boolean).join(', ');
      await owner.query(`REVOKE ${privs} ON public."${r.t}" FROM mmgc_app, ${USER}`);
    }
    await owner.end();
    const u = new URL(t.url);
    u.username = USER;
    u.password = PASS;
    app = createDb(u.toString(), { max: 2 });
  });
  afterAll(async () => {
    await app.pool.end();
    const admin = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
    await admin.connect();
    await admin.query(`DROP OWNED BY ${USER}`).catch(() => undefined);
    await admin.query(`DROP ROLE IF EXISTS ${USER}`).catch(() => undefined);
    await admin.end();
  });

  it('applies, records a conflict with its freeze, and resolves it; the app user cannot rewrite an offline action', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const ok = receive(lot.id, handoverId);
    const cp = checkpoint([lot.id]);
    const r = await syncOfflineActions(app.db, w.runner.actor, { actions: [ok, cp, deliver(lot.id)] });
    expect(r.actions.map((x) => x.result)).toEqual(['APPLIED', 'APPLIED', 'APPLIED']);
    const two = await pendingToRunner();
    await t.db.update(custodyHandovers).set({ status: 'CANCELLED', cancelledBy: w.locker1.id, cancelledAt: new Date(), cancelReason: 'No' })
      .where(eq(custodyHandovers.id, two.handoverId));
    const bad = receive(two.lot.id, two.handoverId);
    expect((await syncOfflineActions(app.db, w.runner.actor, { actions: [bad] })).actions[0]).toMatchObject({ result: 'CONFLICT' });
    await resolveSyncConflict(app.db, w.oh.actor, { offlineActionId: bad.id, note: 'Checked with the locker' });
    await expect(app.db.update(custodyOfflineActions).set({ result: 'APPLIED', conflictReason: null }).where(eq(custodyOfflineActions.id, bad.id)))
      .rejects.toMatchObject({ cause: { code: '42501' } });
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});

describe('a receipt whose photo the photo route refused for good (review C1): still recorded, never silent', () => {
  const refused = (lotId: string, handoverId: string) => {
    const a = receive(lotId, handoverId);
    return { ...a, photosRefused: true as const, payload: { ...a.payload, photoKeys: [] } };
  };

  it('the hand-over was cancelled while the runner was offline: CONFLICT HANDOVER_CANCELLED — the row, the OH item, the lot frozen; no custody event', async () => {
    const { lot, handoverId } = await pendingToRunner();
    await t.db.update(custodyHandovers).set({ status: 'CANCELLED', cancelledBy: w.locker1.id, cancelledAt: new Date(), cancelReason: 'Runner did not come' })
      .where(eq(custodyHandovers.id, handoverId));
    const a = refused(lot.id, handoverId);
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [a] });
    expect(r.actions[0]).toMatchObject({ result: 'CONFLICT', reason: 'HANDOVER_CANCELLED', eventId: null, handoverId });
    expect(await actionRow(a.id)).toMatchObject({ result: 'CONFLICT', conflictReason: 'HANDOVER_CANCELLED', lotId: lot.id, resultingHandoverId: handoverId });
    expect(await openFreeze(lot.id)).toMatchObject({ cause: 'SYNC_CONFLICT', offlineActionId: a.id });
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `custody.syncConflict:${a.id}`), isNull(actionItems.doneAt)))).toHaveLength(1);
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.offlineActionId, a.id))).toHaveLength(0);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('the hand-over is still open (the photo was refused for another reason): REJECTED PHOTOS_REFUSED with the OH item; nothing applied, nothing frozen', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const a = refused(lot.id, handoverId);
    const r = await syncOfflineActions(t.db, w.runner.actor, { actions: [a] });
    expect(r.actions[0]).toMatchObject({ result: 'REJECTED', reason: 'PHOTOS_REFUSED', eventId: null, handoverId });
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `custody.syncConflict:${a.id}`), isNull(actionItems.doneAt)))).toHaveLength(1);
    expect((await t.db.select().from(custodyHandovers).where(eq(custodyHandovers.id, handoverId)))[0]!.status).toBe('PENDING_RECEIPT');
    expect(await lotRow(lot.id)).toMatchObject({ location: 'LOCKER', frozen: false });
  });

  it('a flagged step that still carries photo keys, or is not a receipt, is refused as a whole (nothing recorded)', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const a = { ...receive(lot.id, handoverId), photosRefused: true as const };
    await expect(syncOfflineActions(t.db, w.runner.actor, { actions: [a] })).rejects.toBeInstanceOf(ValidationError);
    const c = { ...checkpoint([lot.id]), photosRefused: true as const };
    await expect(syncOfflineActions(t.db, w.runner.actor, { actions: [c] })).rejects.toBeInstanceOf(ValidationError);
    expect(await actionRow(a.id)).toBeUndefined();
  });
});

describe('the road clock of an offline pickup starts at the phone\'s time (review C-m5)', () => {
  it('a pickup recorded offline 90 minutes before it synced is 90 minutes on the road for the watch and the board, not 0', async () => {
    const { lot, handoverId } = await pendingToRunner();
    const a = receive(lot.id, handoverId, { at: iso(-90 * 60_000) });
    expect((await syncOfflineActions(t.db, w.runner.actor, { actions: [a] })).actions[0]).toMatchObject({ result: 'APPLIED' });
    await setSetting('custody.transitAlert', { ohAfterMinutes: 60, mdAfterMinutes: 120 });
    const { runTransitWatch } = await import('./transit-watch');
    await runTransitWatch(t.db, new Date());
    const items = await t.db.select().from(actionItems)
      .where(and(eq(actionItems.kind, 'custody.transitOverdue'), eq(actionItems.entityId, lot.id), isNull(actionItems.doneAt)));
    expect(items.map((i) => i.assigneeRole)).toEqual(['OH']);
    const { inTransitRows } = await import('./transit');
    const row = (await inTransitRows(t.db, w.oh.actor)).find((r) => r.lotId === lot.id);
    expect(Date.now() - new Date(row!.since).getTime()).toBeGreaterThan(89 * 60_000);
  });
});
