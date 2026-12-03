// Stage 4 · A — the two-phone hand-over against a real database: start → receive (or cancel), every refusal in the
// service and (where it matters) in the DB, the tolerance boundaries through a real receipt, races on separate
// connections, an I6 replay, GPS per custody.runnerLocation, and the app user's grants.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  actionItems, and, auditLog, createDb, custodyEvents, custodyHandovers, desc, eq, goldLotFreezes, goldLots, isNull, settings, sql,
} from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { custodyPhotoS3Key } from '@mmgc/domain';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, newDeviceId, withIdempotency } from '@mmgc/platform';
import { custodyConsistencyViolations } from './core';
import { designateVerification, flagLot } from './freeze';
import { cancelHandover, listMyHandovers, receiveHandover, startHandover } from './handover';
import { lotAtCounter, setTolerance, setupCustodyWorld, type CustodyWorld, type Person } from './test-support/world';

let t: TestDb;
let w: CustodyWorld;
const NO_GEO = { status: 'NOT_REQUIRED' as const };
const HERE = { status: 'OK' as const, lat: 13.0827, lng: 80.2707, accuracyM: 12 };

async function saveSetting(key: string, value: unknown) {
  const rows = await t.db.select({ v: settings.version }).from(settings).where(eq(settings.key, key));
  await t.db.insert(settings).values({ key, version: Math.max(0, ...rows.map((r) => r.v)) + 1, value });
}

beforeAll(async () => {
  t = await createTestDb();
  w = await setupCustodyWorld(t.db);
  await setTolerance(t.db, 0);
  await saveSetting('custody.runnerLocation', { whenUnavailable: 'ALLOW_WITH_REASON_AND_ALERT' });
});
afterAll(async () => { await t.drop(); });

const lotRow = async (id: string) => (await t.db.select().from(goldLots).where(eq(goldLots.id, id)))[0]!;
const hoRow = async (id: string) => (await t.db.select().from(custodyHandovers).where(eq(custodyHandovers.id, id)))[0]!;
const photo = (lotId: string, scopeId: string) => custodyPhotoS3Key(lotId, scopeId, randomUUID(), 'image/jpeg');
const openItems = (dedupeKey: string) => t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, dedupeKey), isNull(actionItems.doneAt)));

/** Counter → locker1 (named), started by the appraiser holding the lot. */
const toLocker1 = (lotId: string, extra: Record<string, unknown> = {}) => startHandover(t.db, w.appraiser.actor, {
  lotId, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO, ...extra,
});
const receive = (by: Person, handoverId: string, lotId: string, grams: string, extra: Record<string, unknown> = {}) => receiveHandover(t.db, by.actor, {
  handoverId, weighedGrossGrams: grams, photoKeys: [photo(lotId, handoverId)], geo: NO_GEO, ...extra,
});

describe('startHandover', () => {
  it('the holder at the counter hands the lot to a named Locker person: PENDING, HO ref, their pending item, audit last', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await toLocker1(lot.id);
    expect(h).toMatchObject({ status: 'PENDING_RECEIPT', ref: expect.stringMatching(/^HO\d{6,}$/) });
    const row = await hoRow(h.handoverId);
    expect(row).toMatchObject({
      lotId: lot.id, purpose: 'TRANSFER', fromKind: 'LOCATION', fromLocationId: w.counterId, fromStaffId: w.appraiser.id, toKind: 'LOCATION',
      toLocationId: w.locker1Id, toStaffId: w.locker1.id, giverDeviceId: w.appraiser.actor.deviceId, referenceGrossMg: 10_250, referenceNetMg: 10_000,
      startGeoStatus: 'NOT_REQUIRED',
    });
    const [item] = await openItems(`custody.handoverPending:${h.handoverId}`);
    expect(item).toMatchObject({ kind: 'custody.handoverPending', assigneeStaffId: w.locker1.id, href: `/custody/handovers/${h.handoverId}` });
    expect(item!.params).toEqual({ ref: h.ref, lotNo: lot.lotNo });
    const [last] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
    expect(last).toMatchObject({ action: 'custody.handover_started', entityId: h.handoverId });
    expect(JSON.stringify(last!.after)).not.toMatch(/Custody|CID/);
  });

  it('anyone of the branch with give may give from the counter / locker; a person on the move gives only their own lot', async () => {
    const lot = await lotAtCounter(t.db, w);
    // locker2 is at the counter's branch: may give from it (Q15), becoming the accountable giver.
    const h = await startHandover(t.db, w.locker2.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: null, role: 'LOCKER' }, geo: NO_GEO });
    expect((await hoRow(h.handoverId)).fromStaffId).toBe(w.locker2.id);
    await cancelHandover(t.db, w.locker2.actor, { handoverId: h.handoverId, reason: 'wrong locker' });
    // A field runner (only) does not give from a counter.
    await expect(startHandover(t.db, w.runner.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO }))
      .rejects.toThrow(/only gold you carry/);
    // With the runner: only the runner gives it.
    const toRunner = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: w.runner.id }, geo: HERE });
    await receive(w.runner, toRunner.handoverId, lot.id, '10.250', { geo: HERE });
    expect(await lotRow(lot.id)).toMatchObject({ location: 'STAFF', holderStaffId: w.runner.id });
    await expect(startHandover(t.db, w.locker1.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: w.oh.id }, geo: HERE }))
      .rejects.toBeInstanceOf(ForbiddenError);
    const back = await startHandover(t.db, w.runner.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: HERE });
    expect((await hoRow(back.handoverId))).toMatchObject({ fromKind: 'STAFF', fromStaffId: w.runner.id, startGeoStatus: 'OK', startGeoLat: HERE.lat });
  });

  it('refuses: giving to yourself (service and DB), a second open hand-over, a later stage\'s purpose, a switched-off or same place, a receiver who cannot receive there', async () => {
    const lot = await lotAtCounter(t.db, w);
    await expect(startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: w.appraiser.id }, geo: HERE }))
      .rejects.toThrow(/another person/);
    await expect(t.db.insert(custodyHandovers).values({
      ref: 'HO900001', lotId: lot.id, purpose: 'TRANSFER', fromKind: 'LOCATION', fromLocationId: w.counterId, fromStaffId: w.appraiser.id, toKind: 'STAFF',
      toStaffId: w.appraiser.id, giverDeviceId: w.appraiser.actor.deviceId, referenceGrossMg: 10_250, referenceNetMg: 10_000,
    })).rejects.toMatchObject({ cause: { code: '23514' } });
    for (const purpose of ['RETURN_TO_CUSTOMER', 'PLEDGE_DELIVERY', 'PLEDGE_COLLECTION', 'TAKEOVER_COLLECTION']) {
      await expect(startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose, to: { kind: 'STAFF', staffId: w.locker1.id }, geo: HERE }))
        .rejects.toThrow(/This comes with Stage/);
    }
    await expect(startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.counterId, staffId: w.locker1.id }, geo: NO_GEO }))
      .rejects.toThrow(/already there/);
    // The compliance officer cannot receive gold (no custody.handover.receive).
    await expect(startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: w.compliance.id }, geo: HERE }))
      .rejects.toThrow(/cannot receive gold/);
    await expect(startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: null, role: 'COMPLIANCE' }, geo: NO_GEO }))
      .rejects.toThrow(/cannot receive gold/);
    const h = await toLocker1(lot.id);
    await expect(toLocker1(lot.id)).rejects.toThrow(new RegExp(`already has hand-over ${h.ref}`));
    await cancelHandover(t.db, w.appraiser.actor, { handoverId: h.handoverId, reason: 'test' });
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('giver photos: stored under the new hand-over\'s id (the scope the client drew); another lot\'s or mixed scopes are refused', async () => {
    const lot = await lotAtCounter(t.db, w);
    const other = await lotAtCounter(t.db, w);
    const scope = randomUUID();
    await expect(toLocker1(lot.id, { giverPhotoKeys: [photo(other.id, scope)] })).rejects.toThrow(/photos/);
    await expect(toLocker1(lot.id, { giverPhotoKeys: [photo(lot.id, scope), photo(lot.id, randomUUID())] })).rejects.toThrow(/photos/);
    await expect(toLocker1(lot.id, { giverPhotoKeys: ['vault/payouts/x/lot/y.jpg'] })).rejects.toThrow(/photos/);
    const keys = [photo(lot.id, scope), photo(lot.id, scope)];
    const h = await toLocker1(lot.id, { giverPhotoKeys: keys });
    expect(h.handoverId).toBe(scope);
    expect((await hoRow(scope)).giverPhotoKeys).toEqual(keys);
  });

  it('the receiver photographs: the giver\'s photo keys cannot be submitted as the receipt photos (review A-m1)', async () => {
    const lot = await lotAtCounter(t.db, w);
    const scope = randomUUID();
    const giverKeys = [photo(lot.id, scope)];
    const h = await toLocker1(lot.id, { giverPhotoKeys: giverKeys });
    await expect(receiveHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: giverKeys, geo: { status: 'NOT_REQUIRED' } }))
      .rejects.toThrow(/your own photos/);
    await receiveHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: [photo(lot.id, scope)], geo: { status: 'NOT_REQUIRED' } });
  });

  it('a giver photo scope that names an existing record (another hand-over) is refused with a photos message; a second open hand-over says so (review A-m1, A-m5)', async () => {
    const lot = await lotAtCounter(t.db, w);
    const lot2 = await lotAtCounter(t.db, w);
    const h = await toLocker1(lot.id);
    // Photos "for" lot2 under the id of lot's open hand-over: the id is taken.
    await expect(toLocker1(lot2.id, { giverPhotoKeys: [photo(lot2.id, h.handoverId)] })).rejects.toThrow(/photos were already used/);
    await cancelHandover(t.db, w.appraiser.actor, { handoverId: h.handoverId, reason: 'test' });
  });

  it('GPS on a leg with a person: refused while custody.runnerLocation is unset; REFUSE needs a position; ALLOW needs a reason and tells the OH', async () => {
    const t2 = await createTestDb();
    try {
      const w2 = await setupCustodyWorld(t2.db);
      const lot = await lotAtCounter(t2.db, w2);
      const toRunner = (geo: unknown) => startHandover(t2.db, w2.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: w2.runner.id }, geo });
      await expect(toRunner(HERE)).rejects.toThrow(/An MD must choose what happens when a runner's phone has no location/);
      const save = async (value: unknown) => {
        const rows = await t2.db.select({ v: settings.version }).from(settings).where(eq(settings.key, 'custody.runnerLocation'));
        await t2.db.insert(settings).values({ key: 'custody.runnerLocation', version: Math.max(0, ...rows.map((r) => r.v)) + 1, value });
      };
      await save({ whenUnavailable: 'REFUSE' });
      await expect(toRunner({ status: 'DENIED', reason: 'off' })).rejects.toThrow(/needs your phone's location/);
      await expect(toRunner(NO_GEO)).rejects.toThrow(/needs your phone's location/);
      await save({ whenUnavailable: 'ALLOW_WITH_REASON_AND_ALERT' });
      await expect(toRunner({ status: 'UNAVAILABLE', reason: null })).rejects.toThrow(/say why/);
      const h = await toRunner({ status: 'UNAVAILABLE', reason: 'basement, no fix' });
      expect(await hoRow2(t2, h.handoverId)).toMatchObject({ startGeoStatus: 'UNAVAILABLE', startGeoReason: 'basement, no fix' });
      const [item] = await t2.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.locationUnavailable:${h.handoverId}:start`));
      expect(item).toMatchObject({ kind: 'custody.locationUnavailable', assigneeRole: 'OH', branchId: w2.branchId });
      // A leg without a person records no position, whatever was sent.
      const lot2 = await lotAtCounter(t2.db, w2);
      const h2 = await startHandover(t2.db, w2.appraiser.actor, { lotId: lot2.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w2.locker1Id, staffId: w2.locker1.id }, geo: HERE });
      expect(await hoRow2(t2, h2.handoverId)).toMatchObject({ startGeoStatus: 'NOT_REQUIRED', startGeoLat: null });
    } finally {
      await t2.drop();
    }
  });

  it('needs the session\'s device id (never a body value)', async () => {
    const lot = await lotAtCounter(t.db, w);
    await expect(startHandover(t.db, { ...w.appraiser.actor, deviceId: null }, {
      lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO, giverDeviceId: 'x'.repeat(20),
    })).rejects.toThrow(/sign in again/i);
  });
});
const hoRow2 = async (db: TestDb, id: string) => (await db.db.select().from(custodyHandovers).where(eq(custodyHandovers.id, id)))[0]!;

describe('receiveHandover', () => {
  it('another person on another phone re-weighs and confirms: RECEIVED, the lot in the locker with them, items closed', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await toLocker1(lot.id);
    const r = await receive(w.locker1, h.handoverId, lot.id, '10.250');
    expect(r).toMatchObject({ handoverId: h.handoverId, ref: h.ref, status: 'RECEIVED', differenceMg: 0, toleranceMg: 0, freezeId: null });
    expect(await lotRow(lot.id)).toMatchObject({ location: 'LOCKER', locationId: w.locker1Id, holderStaffId: w.locker1.id, lastEventSeq: 2, frozen: false });
    expect(await hoRow(h.handoverId)).toMatchObject({ status: 'RECEIVED', receivedBy: w.locker1.id, receivedDeviceId: w.locker1.actor.deviceId, receiveEventId: r.eventId });
    expect(await openItems(`custody.handoverPending:${h.handoverId}`)).toEqual([]);
    const [last] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
    expect(last).toMatchObject({ action: 'custody.handover_received', entityId: h.handoverId });
  });

  it('refuses the giver, the giver\'s phone, someone else when the receiver is named, a role at another branch; nothing is written', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await toLocker1(lot.id);
    await expect(receive(w.appraiser, h.handoverId, lot.id, '10.250')).rejects.toThrow(/another person/);
    await expect(receive({ ...w.locker1, actor: { ...w.locker1.actor, deviceId: w.appraiser.actor.deviceId } }, h.handoverId, lot.id, '10.250'))
      .rejects.toThrow(/your own phone/);
    await expect(receive(w.locker2, h.handoverId, lot.id, '10.250')).rejects.toBeInstanceOf(ForbiddenError);
    await expect(receive(w.locker1, h.handoverId, lot.id, '10.250', { photoKeys: [photo(lot.id, randomUUID())] })).rejects.toThrow(/photos/);
    await expect(receive(w.locker1, h.handoverId, lot.id, '10.250', { photoKeys: [] })).rejects.toBeInstanceOf(ValidationError);
    await expect(receive(w.locker1, randomUUID(), lot.id, '10.250')).rejects.toBeInstanceOf(NotFoundError);
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.lotId, lot.id))).toHaveLength(1);
    expect((await hoRow(h.handoverId)).status).toBe('PENDING_RECEIPT');
    // The DB refuses the giver's device even if the service were bypassed (event trigger).
    await expect(t.db.transaction(async (tx) => {
      await tx.insert(custodyEvents).values({
        lotId: lot.id, seq: 2, kind: 'HANDOVER', handoverId: h.handoverId, fromKind: 'LOCATION', fromLocationId: w.counterId, fromStaffId: w.appraiser.id,
        toKind: 'LOCATION', toLocationId: w.locker1Id, toStaffId: w.locker1.id, weighedGrossMg: 10_250, weightSource: 'SCALE', referenceGrossMg: 10_250,
        referenceNetMg: 10_000, differenceMg: 0, toleranceMg: 0, withinTolerance: true, photoKeys: ['k'], deviceId: w.appraiser.actor.deviceId, recordedBy: w.locker1.id,
      });
    })).rejects.toMatchObject({ cause: { code: 'P0001' } });
    await receive(w.locker1, h.handoverId, lot.id, '10.250');
  });

  // Worked examples (tolerance 0 = unset or set to 0; tolerance 10 mg): reference gross 10.250 g = 10 250 mg.
  //   0 mg tolerance: 10.250 → d 0 → RECEIVED; 10.251 → d +1 → FROZEN; 10.249 → d −1 → FROZEN.
  //   10 mg tolerance: 10.260 → d +10 → RECEIVED; 10.240 → −10 → RECEIVED; 10.261 → +11 → FROZEN; 10.239 → −11 → FROZEN.
  it.each([
    [0, '10.250', 0, 'RECEIVED'], [0, '10.251', 1, 'RECEIVED_FROZEN'], [0, '10.249', -1, 'RECEIVED_FROZEN'],
    [10, '10.260', 10, 'RECEIVED'], [10, '10.240', -10, 'RECEIVED'], [10, '10.261', 11, 'RECEIVED_FROZEN'], [10, '10.239', -11, 'RECEIVED_FROZEN'],
  ] as const)('tolerance %i mg, weighed %s g → difference %i mg → %s (the gold is with the receiver either way)', async (tol, grams, diff, status) => {
    await setTolerance(t.db, tol);
    try {
      const lot = await lotAtCounter(t.db, w);
      const h = await toLocker1(lot.id);
      const r = await receive(w.locker1, h.handoverId, lot.id, grams);
      expect(r).toMatchObject({ status, differenceMg: diff, toleranceMg: tol });
      const l = await lotRow(lot.id);
      expect(l).toMatchObject({ location: 'LOCKER', holderStaffId: w.locker1.id, frozen: status === 'RECEIVED_FROZEN' });
      if (status === 'RECEIVED_FROZEN') {
        const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot.id));
        expect(f).toMatchObject({ id: r.freezeId, cause: 'WEIGHT_MISMATCH', differenceMg: diff, handoverId: h.handoverId, eventId: r.eventId });
        expect((await openItems(`custody.lotFrozen:${f!.id}:OH`))).toHaveLength(1);
        expect((await openItems(`custody.lotFrozen:${f!.id}:MD`))).toHaveLength(1);
      }
    } finally {
      await setTolerance(t.db, 0);
    }
  });

  it('a photo mismatch flag (with a note) freezes even when the weight matches; a flag without a note is refused', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await toLocker1(lot.id);
    await expect(receive(w.locker1, h.handoverId, lot.id, '10.250', { photoMismatch: true, photoMismatchNote: '' })).rejects.toBeInstanceOf(ValidationError);
    const r = await receive(w.locker1, h.handoverId, lot.id, '10.250', { photoMismatch: true, photoMismatchNote: 'Chain clasp looks different' });
    expect(r).toMatchObject({ status: 'RECEIVED_FROZEN', differenceMg: 0 });
    const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.id, r.freezeId!));
    expect(f).toMatchObject({ cause: 'PHOTO_MISMATCH', raisedBy: w.locker1.id, note: 'Chain clasp looks different' });
  });

  it('a frozen lot: no TRANSFER; VERIFICATION only to the OH who designated it; the OH receives it as VERIFICATION_WEIGH', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await toLocker1(lot.id);
    const r = await receive(w.locker1, h.handoverId, lot.id, '10.130'); // 120 mg light
    expect(r.status).toBe('RECEIVED_FROZEN');
    const toOh = { kind: 'STAFF', staffId: w.oh.id };
    await expect(startHandover(t.db, w.locker1.actor, { lotId: lot.id, purpose: 'TRANSFER', to: toOh, geo: HERE })).rejects.toThrow(/frozen/);
    await expect(startHandover(t.db, w.locker1.actor, { lotId: lot.id, purpose: 'VERIFICATION', to: toOh, geo: HERE })).rejects.toThrow(/choose to verify/);
    await designateVerification(t.db, w.oh.actor, { freezeId: r.freezeId });
    await expect(startHandover(t.db, w.locker1.actor, { lotId: lot.id, purpose: 'VERIFICATION', to: { kind: 'STAFF', staffId: w.oh2.id }, geo: HERE }))
      .rejects.toThrow(/goes to the OH who chose to verify it/);
    const v = await startHandover(t.db, w.locker1.actor, { lotId: lot.id, purpose: 'VERIFICATION', to: toOh, geo: HERE });
    const got = await receive(w.oh, v.handoverId, lot.id, '10.130', { geo: HERE });
    expect(got).toMatchObject({ status: 'RECEIVED_FROZEN', differenceMg: -120, freezeId: null });
    const [e] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.id, got.eventId));
    expect(e).toMatchObject({ kind: 'VERIFICATION_WEIGH', toKind: 'STAFF', toStaffId: w.oh.id });
    expect(await lotRow(lot.id)).toMatchObject({ location: 'STAFF', holderStaffId: w.oh.id, frozen: true });
    // A VERIFICATION of a lot that is not frozen is refused.
    const fresh = await lotAtCounter(t.db, w);
    await expect(startHandover(t.db, w.appraiser.actor, { lotId: fresh.id, purpose: 'VERIFICATION', to: toOh, geo: HERE })).rejects.toThrow(/Only a frozen lot/);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('a flagged lot with an open hand-over: the receipt is refused (frozen) and the giver cancels it', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await toLocker1(lot.id);
    await flagLot(t.db, w.oh.actor, { lotId: lot.id, note: 'CCTV shows the bag opened' });
    await expect(receive(w.locker1, h.handoverId, lot.id, '10.250')).rejects.toBeInstanceOf(ConflictError);
    await cancelHandover(t.db, w.appraiser.actor, { handoverId: h.handoverId, reason: 'lot frozen' });
  });
});

describe('races (separate connections) and I6', () => {
  it('two receivers of a role hand-over at once: exactly one wins, one event', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: null, role: 'LOCKER' }, geo: NO_GEO });
    const a = createDb(t.url, { max: 1 });
    const b = createDb(t.url, { max: 1 });
    try {
      const results = await Promise.allSettled([
        receiveHandover(a.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: [photo(lot.id, h.handoverId)], geo: NO_GEO }),
        receiveHandover(b.db, w.locker2.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: [photo(lot.id, h.handoverId)], geo: NO_GEO }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(lost.reason).toBeInstanceOf(ConflictError);
      expect(lost.reason.message).toMatch(/already received/);
    } finally {
      await a.pool.end();
      await b.pool.end();
    }
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.handoverId, h.handoverId))).toHaveLength(1);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('cancel against receive at once: one wins; the lot is where the winner left it', async () => {
    for (let i = 0; i < 3; i++) {
      const lot = await lotAtCounter(t.db, w);
      const h = await toLocker1(lot.id);
      const a = createDb(t.url, { max: 1 });
      const b = createDb(t.url, { max: 1 });
      try {
        const [rc, rr] = await Promise.allSettled([
          cancelHandover(a.db, w.appraiser.actor, { handoverId: h.handoverId, reason: 'changed my mind' }),
          receiveHandover(b.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: [photo(lot.id, h.handoverId)], geo: NO_GEO }),
        ]);
        expect([rc.status, rr.status].sort()).toEqual(['fulfilled', 'rejected']);
        const row = await hoRow(h.handoverId);
        const l = await lotRow(lot.id);
        if (rc.status === 'fulfilled') {
          expect(row.status).toBe('CANCELLED');
          expect(l).toMatchObject({ location: 'COUNTER', lastEventSeq: 1 });
          expect((rr as PromiseRejectedResult).reason.message).toMatch(/cancelled/);
        } else {
          expect(row.status).toBe('RECEIVED');
          expect(l).toMatchObject({ location: 'LOCKER', lastEventSeq: 2 });
          expect((rc as PromiseRejectedResult).reason.message).toMatch(/already received/);
        }
      } finally {
        await a.pool.end();
        await b.pool.end();
      }
    }
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('I6: a replay of the same receipt (same key) returns the stored result and writes one event', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await toLocker1(lot.id);
    const input = { handoverId: h.handoverId, weighedGrossGrams: '10.200', photoKeys: [photo(lot.id, h.handoverId)], geo: NO_GEO };
    const key = randomUUID();
    const first = await withIdempotency(t.db, w.locker1.actor, key, 'custody.handover.receive', (tx) => receiveHandover(tx, w.locker1.actor, input));
    const again = await withIdempotency(t.db, w.locker1.actor, key, 'custody.handover.receive', (tx) => receiveHandover(tx, w.locker1.actor, input));
    expect(first.status).toBe('RECEIVED_FROZEN');
    expect(again).toEqual(JSON.parse(JSON.stringify(first)));
    expect(await t.db.select().from(custodyEvents).where(eq(custodyEvents.handoverId, h.handoverId))).toHaveLength(1);
    expect(await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot.id))).toHaveLength(1);
    // A double tap without the key: the second is refused (already received), still one event.
    await expect(receiveHandover(t.db, w.locker1.actor, input)).rejects.toThrow(/already received/);
  });

  it('a failure after the kernel rolls everything back (no event, the hand-over still pending)', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await toLocker1(lot.id);
    await expect(t.db.transaction(async (tx) => {
      await receiveHandover(tx, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: [photo(lot.id, h.handoverId)], geo: NO_GEO });
      throw new Error('boom after the receipt');
    })).rejects.toThrow('boom');
    expect((await hoRow(h.handoverId)).status).toBe('PENDING_RECEIPT');
    expect(await lotRow(lot.id)).toMatchObject({ location: 'COUNTER', lastEventSeq: 1 });
    expect(await openItems(`custody.handoverPending:${h.handoverId}`)).toHaveLength(1);
  });
});

describe('cancelHandover', () => {
  it('only the giver, with a reason; the pending item closes; a received or cancelled one cannot be cancelled', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await toLocker1(lot.id);
    await expect(cancelHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, reason: 'not mine' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(cancelHandover(t.db, w.appraiser.actor, { handoverId: h.handoverId, reason: '' })).rejects.toBeInstanceOf(ValidationError);
    await cancelHandover(t.db, w.appraiser.actor, { handoverId: h.handoverId, reason: 'Locker 1 is full' });
    expect(await hoRow(h.handoverId)).toMatchObject({ status: 'CANCELLED', cancelledBy: w.appraiser.id, cancelReason: 'Locker 1 is full' });
    expect(await openItems(`custody.handoverPending:${h.handoverId}`)).toEqual([]);
    await expect(cancelHandover(t.db, w.appraiser.actor, { handoverId: h.handoverId, reason: 'again' })).rejects.toThrow(/cancelled/);
    const [last] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
    expect(last).toMatchObject({ action: 'custody.handover_cancelled', entityId: h.handoverId });
  });
});

describe('cancelHandover by the branch OH (final review I4)', () => {
  it('a frozen lot whose giver is away: the branch OH cancels the waiting hand-over with a reason, then verification can start', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await toLocker1(lot.id);
    const f = await flagLot(t.db, w.oh.actor, { lotId: lot.id, note: 'Seal looks different' });
    // Another OH of the branch (the flagger is not special); the reason is required.
    await expect(cancelHandover(t.db, w.oh2.actor, { handoverId: h.handoverId, reason: '' })).rejects.toBeInstanceOf(ValidationError);
    // People who are neither the giver nor an OH of the lot's branch cannot.
    await expect(cancelHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, reason: 'not mine' })).rejects.toBeInstanceOf(ForbiddenError);
    // OH is an all-branch role here; an MD (neither gives nor verifies) cannot cancel.
    await expect(cancelHandover(t.db, w.md.actor, { handoverId: h.handoverId, reason: 'not mine' })).rejects.toBeInstanceOf(ForbiddenError);
    await cancelHandover(t.db, w.oh2.actor, { handoverId: h.handoverId, reason: 'Giver on leave; lot frozen' });
    expect(await hoRow(h.handoverId)).toMatchObject({ status: 'CANCELLED', cancelledBy: w.oh2.id, cancelReason: 'Giver on leave; lot frozen' });
    for (const k of [`custody.handoverPending:${h.handoverId}`, `custody.handoverOverdue:${h.handoverId}:OH`]) expect(await openItems(k)).toEqual([]);
    const [last] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
    expect(last).toMatchObject({ action: 'custody.handover_cancelled', entityId: h.handoverId, actorStaffId: w.oh2.id });
    expect(last!.after).toMatchObject({ byOh: true });
    // The dead end is gone: the OH designates the verification and the holder hands the lot over to them.
    await designateVerification(t.db, w.oh2.actor, { freezeId: f.freezeId });
    const v = await startHandover(t.db, w.appraiser.actor, {
      lotId: lot.id, purpose: 'VERIFICATION', to: { kind: 'STAFF', locationId: null, staffId: w.oh2.id, role: null }, geo: HERE,
    });
    expect(v.status).toBe('PENDING_RECEIPT');
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});

describe('listMyHandovers', () => {
  it('to receive (named or my role at my branch, not my own), started by me, lots I hold, with age and the tolerance flag', async () => {
    const lot = await lotAtCounter(t.db, w);
    const named = await toLocker1(lot.id);
    const lot2 = await lotAtCounter(t.db, w);
    const byRole = await startHandover(t.db, w.appraiser.actor, { lotId: lot2.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker2Id, staffId: null, role: 'LOCKER' }, geo: NO_GEO });
    const l1 = await listMyHandovers(t.db, w.locker1.actor);
    expect(l1.toReceive.map((x) => x.id)).toEqual(expect.arrayContaining([named.handoverId, byRole.handoverId]));
    const row = l1.toReceive.find((x) => x.id === named.handoverId)!;
    expect(row).toMatchObject({ ref: named.ref, lotNo: lot.lotNo, purpose: 'TRANSFER', status: 'PENDING_RECEIPT', referenceGrossMg: 10_250, ageMinutes: 0 });
    expect(row.from).toMatchObject({ kind: 'LOCATION', staffName: expect.any(String) });
    expect(row.to).toMatchObject({ kind: 'LOCATION', locationName: 'Locker 1' });
    expect((await listMyHandovers(t.db, w.locker2.actor)).toReceive.map((x) => x.id)).toContain(byRole.handoverId);
    expect((await listMyHandovers(t.db, w.locker2.actor)).toReceive.map((x) => x.id)).not.toContain(named.handoverId);
    const mine = await listMyHandovers(t.db, w.appraiser.actor);
    expect(mine.startedByMe.map((x) => x.id)).toEqual(expect.arrayContaining([named.handoverId, byRole.handoverId]));
    expect(mine.toReceive.map((x) => x.id)).not.toContain(named.handoverId);
    expect(mine.lotsIHold.map((x) => x.id)).toContain(lot.id);
    expect(mine.toleranceUnset).toBe(false);
    for (const h of [named, byRole]) await cancelHandover(t.db, w.appraiser.actor, { handoverId: h.handoverId, reason: 'tidy up' });
  });
});

describe('as the app user (the grants hold)', () => {
  const USER = `mmgc_a_t${randomBytes(4).toString('hex')}`;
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
  beforeEach(() => undefined);
  it('start, receive (mismatch → frozen) and cancel work as the app user; it cannot delete a hand-over', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await startHandover(app.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
    const r = await receiveHandover(app.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.249', photoKeys: [photo(lot.id, h.handoverId)], geo: NO_GEO });
    expect(r.status).toBe('RECEIVED_FROZEN');
    await expect(app.db.delete(custodyHandovers).where(eq(custodyHandovers.id, h.handoverId))).rejects.toMatchObject({ cause: { code: '42501' } });
    const lot2 = await lotAtCounter(t.db, w);
    const h2 = await startHandover(app.db, w.appraiser.actor, { lotId: lot2.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
    await cancelHandover(app.db, w.appraiser.actor, { handoverId: h2.handoverId, reason: 'test as app' });
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});

it('a new device id per person (sanity of the world: two phones)', () => {
  expect(w.locker1.actor.deviceId).not.toBe(w.appraiser.actor.deviceId);
  expect(newDeviceId()).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  expect(sql).toBeDefined();
});
