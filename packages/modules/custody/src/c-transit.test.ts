// Track C: runner checkpoints, the gold-in-transit board, the runner's carried lots / field work, and the transit
// watch — real DB. Escalation boundaries use a fixed `now` (since = the server time of the event that put the lot with
// the person). Values on the board come from track D's positionLots (a stub until integration: doubled here).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { actionItems, and, auditLog, custodyEvents, custodyTransitPings, desc, eq, isNull, settings, sql } from '@mmgc/db';
import { createTestDb, moveTestGoldLot, type TestDb } from '@mmgc/db/testing';
import type { Actor } from '@mmgc/platform';
import { makeStaff, seedBranch } from '@mmgc/platform/testing';
import { lotAtCounter, setupCustodyWorld, type CustodyWorld } from './test-support/world';

const positionLots = vi.hoisted(() => vi.fn());
vi.mock('./position', async (orig) => ({ ...(await orig<typeof import('./position')>()), positionLots }));
/** Lot ids for which raising an action item fails (the "one failing lot never stops the run" test). */
const failItemsFor = vi.hoisted(() => new Set<string>());
vi.mock('@mmgc/platform', async (orig) => {
  const real = await orig<typeof import('@mmgc/platform')>();
  return {
    ...real,
    createActionItem: vi.fn(async (db: Parameters<typeof real.createActionItem>[0], input: Parameters<typeof real.createActionItem>[1]) => {
      if (input.entityId && failItemsFor.has(input.entityId)) throw new Error('simulated failure');
      return real.createActionItem(db, input);
    }),
  };
});

const { ConflictError, ForbiddenError, ValidationError } = await import('@mmgc/platform');
const { inTransitBoard, listInTransit, inTransitRows, recordCheckpoint } = await import('./transit');
const { fieldWork, listMyCarriedLots } = await import('./field');
const { runTransitWatch, transitOverdueLevel } = await import('./transit-watch');
const { custodyConsistencyViolations } = await import('./core');

let t: TestDb;
let w: CustodyWorld;
const GEO = { status: 'OK' as const, lat: 13.0827, lng: 80.2707, accuracyM: 15 };

beforeAll(async () => {
  t = await createTestDb();
  w = await setupCustodyWorld(t.db);
});
afterAll(async () => { await t.drop(); });
beforeEach(() => { positionLots.mockReset(); });

async function setSetting(key: string, value: unknown) {
  const rows = await t.db.select({ v: settings.version }).from(settings).where(eq(settings.key, key));
  await t.db.insert(settings).values({ key, version: Math.max(0, ...rows.map((r) => r.v)) + 1, value });
}

/** A lot carried by `holder` (counter → locker1 → holder, received hand-overs). Returns the lot and its "since". */
async function carriedBy(holderId: string) {
  const lot = await lotAtCounter(t.db, w);
  await moveTestGoldLot(t.db, lot.id, { locationId: w.locker1Id, staffId: w.locker1.id }, { giverStaffId: w.appraiser.id });
  await moveTestGoldLot(t.db, lot.id, { staffId: holderId }, { giverStaffId: w.locker1.id });
  const [e] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.lotId, lot.id)).orderBy(desc(custodyEvents.seq)).limit(1);
  return { lot, since: e!.createdAt };
}

const openItems = (kind: string, entityId?: string) => t.db.select().from(actionItems)
  .where(and(eq(actionItems.kind, kind), isNull(actionItems.doneAt), ...(entityId ? [eq(actionItems.entityId, entityId)] : [])));

describe('recordCheckpoint (DEPARTED / ARRIVED / PING for the lots the runner carries)', () => {
  it('records a ping with the location and the server-made device id, audited last', async () => {
    const { lot } = await carriedBy(w.runner.id);
    const r = await recordCheckpoint(t.db, w.runner.actor, { kind: 'DEPARTED', lotIds: [lot.id], geo: GEO });
    const [p] = await t.db.select().from(custodyTransitPings).where(eq(custodyTransitPings.id, r.pingId));
    expect(p).toMatchObject({
      staffId: w.runner.id, deviceId: w.runner.actor.deviceId, kind: 'DEPARTED', lotIds: [lot.id], geoStatus: 'OK', geoLat: 13.0827, offline: false,
      offlineActionId: null,
    });
    const [a] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
    expect(a).toMatchObject({ action: 'custody.checkpoint', entityType: 'custody_transit_ping', entityId: r.pingId });
    expect(JSON.stringify(a!.after)).toContain(lot.lotNo);
  });

  it('a ping without a fix is still a ping (DENIED / UNAVAILABLE with the reason); "not required" is refused — a checkpoint always tries', async () => {
    const { lot } = await carriedBy(w.runner.id);
    const r = await recordCheckpoint(t.db, w.runner.actor, { kind: 'PING', lotIds: [lot.id], geo: { status: 'UNAVAILABLE', reason: 'tunnel' } });
    expect((await t.db.select().from(custodyTransitPings).where(eq(custodyTransitPings.id, r.pingId)))[0]).toMatchObject({ geoStatus: 'UNAVAILABLE', geoReason: 'tunnel', geoLat: null });
    await expect(recordCheckpoint(t.db, w.runner.actor, { kind: 'PING', lotIds: [lot.id], geo: { status: 'NOT_REQUIRED' } })).rejects.toBeInstanceOf(ValidationError);
  });

  it('refuses a lot the runner does not carry (another runner\'s, one in a locker), a person without the give permission and a sign-in without a device id', async () => {
    const other = await makeStaff(t.db, { roles: ['FIELD_RUNNER'] });
    const { lot: theirs } = await carriedBy(other.id);
    const { lot: mine } = await carriedBy(w.runner.id);
    const inLocker = await lotAtCounter(t.db, w);
    await expect(recordCheckpoint(t.db, w.runner.actor, { kind: 'PING', lotIds: [mine.id, theirs.id], geo: GEO })).rejects.toThrow(ConflictError);
    await expect(recordCheckpoint(t.db, w.runner.actor, { kind: 'PING', lotIds: [inLocker.id], geo: GEO })).rejects.toThrow(/You do not carry lot/);
    await expect(recordCheckpoint(t.db, w.compliance.actor, { kind: 'PING', lotIds: [mine.id], geo: GEO })).rejects.toBeInstanceOf(ForbiddenError);
    const noDevice: Actor = { ...w.runner.actor, deviceId: undefined };
    await expect(recordCheckpoint(t.db, noDevice, { kind: 'PING', lotIds: [mine.id], geo: GEO })).rejects.toThrow(/sign in again/i);
    expect(await t.db.select().from(custodyTransitPings).where(sql`${theirs.id} = ANY(${custodyTransitPings.lotIds})`)).toHaveLength(0);
  });
});

describe('the in-transit board (inTransitRows / listInTransit)', () => {
  it('lists every lot held by a person on the move with the runner, since, the last ping of this trip and D\'s value', async () => {
    const { lot, since } = await carriedBy(w.runner.id);
    await recordCheckpoint(t.db, w.runner.actor, { kind: 'DEPARTED', lotIds: [lot.id], geo: GEO });
    await recordCheckpoint(t.db, w.runner.actor, { kind: 'ARRIVED', lotIds: [lot.id], geo: GEO });
    positionLots.mockResolvedValue({ rows: [{ lotId: lot.id, valuePaise: 7_200_000n }], total: 1 });
    const rows = await listInTransit(t.db, w.oh.actor);
    const row = rows.find((r) => r.lotId === lot.id)!;
    expect(row).toMatchObject({ lotNo: lot.lotNo, runnerId: w.runner.id, referenceNetMg: 10_000, valuePaise: 7_200_000n, lastPing: { kind: 'ARRIVED' } });
    expect(row.since.getTime()).toBe(since.getTime());
    expect(positionLots).toHaveBeenCalledWith(t.db, w.oh.actor, expect.objectContaining({ place: 'TRANSIT', page: 1 }));
    // A lot back in a locker is no longer in transit.
    await moveTestGoldLot(t.db, lot.id, { locationId: w.locker2Id, staffId: w.locker2.id }, { giverStaffId: w.runner.id });
    expect((await inTransitRows(t.db, w.oh.actor)).some((r) => r.lotId === lot.id)).toBe(false);
  });

  it('a ping from an earlier trip is not this trip\'s last ping; a lot with no approved rate has no value (null)', async () => {
    const { lot } = await carriedBy(w.runner.id);
    await recordCheckpoint(t.db, w.runner.actor, { kind: 'DEPARTED', lotIds: [lot.id], geo: GEO });
    await moveTestGoldLot(t.db, lot.id, { locationId: w.locker2Id, staffId: w.locker2.id }, { giverStaffId: w.runner.id });
    await moveTestGoldLot(t.db, lot.id, { staffId: w.runner.id }, { giverStaffId: w.locker2.id });
    positionLots.mockResolvedValue({ rows: [{ lotId: lot.id, valuePaise: null }], total: 1 });
    const row = (await listInTransit(t.db, w.oh.actor)).find((r) => r.lotId === lot.id)!;
    expect(row.lastPing).toBeNull();
    expect(row.valuePaise).toBeNull();
  });

  it('reads every page of D\'s drill-down; a person without goldPosition.view gets no values (not D\'s figure to show them)', async () => {
    const { lot } = await carriedBy(w.runner.id);
    positionLots.mockImplementation(async (_db: unknown, _a: unknown, q: { page: number }) => (q.page === 1
      ? { rows: Array.from({ length: 50 }, () => ({ lotId: randomUUID(), valuePaise: 1n })), total: 51 }
      : { rows: [{ lotId: lot.id, valuePaise: 99n }], total: 51 }));
    expect((await listInTransit(t.db, w.md.actor)).find((r) => r.lotId === lot.id)!.valuePaise).toBe(99n);
    positionLots.mockReset();
    const rows = await listInTransit(t.db, w.runner.actor);
    expect(positionLots).not.toHaveBeenCalled();
    expect(rows.every((r) => r.valuePaise === null)).toBe(true);
  });

  it('the board shows the gold even when D\'s valuation fails (flagged, values null); the contract listInTransit stays strict', async () => {
    const { lot } = await carriedBy(w.runner.id);
    positionLots.mockRejectedValue(new Error('not implemented: s4-d (positionLots)'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const board = await inTransitBoard(t.db, w.oh.actor);
      expect(board.valuesUnavailable).toBe(true);
      expect(board.rows.find((r) => r.lotId === lot.id)).toMatchObject({ lotNo: lot.lotNo, valuePaise: null, frozen: false });
      expect(err).toHaveBeenCalledOnce();
      await expect(listInTransit(t.db, w.oh.actor)).rejects.toThrow(/not implemented/);
    } finally {
      err.mockRestore();
    }
    positionLots.mockResolvedValue({ rows: [{ lotId: lot.id, valuePaise: 5n }], total: 1 });
    const ok = await inTransitBoard(t.db, w.oh.actor);
    expect(ok.valuesUnavailable).toBe(false);
    expect(ok.rows.find((r) => r.lotId === lot.id)!.valuePaise).toBe(5n);
  });

  it('a field runner sees only the gold they carry; a person outside the lot\'s branch sees none of it; no custody.view → refused', async () => {
    const other = await makeStaff(t.db, { roles: ['FIELD_RUNNER'] });
    const { lot: theirs } = await carriedBy(other.id);
    const { lot: mine } = await carriedBy(w.runner.id);
    const ids = (await inTransitRows(t.db, w.runner.actor)).map((r) => r.lotId);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(theirs.id);
    const elsewhere = await seedBranch(t.db, 'TX');
    const lockerElsewhere = await makeStaff(t.db, { roles: ['LOCKER'] });
    expect(await inTransitRows(t.db, { ...lockerElsewhere.actor, branchId: elsewhere.id })).toEqual([]);
    const it = await makeStaff(t.db, { roles: ['IT_ADMIN'] });
    await expect(inTransitRows(t.db, it.actor)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('the runner\'s own lists (listMyCarriedLots, fieldWork)', () => {
  it('carried lots: lot no, reference, frozen, since and the open delivery the runner started — never customer data', async () => {
    const { lot, since } = await carriedBy(w.runner.id);
    const rows = await listMyCarriedLots(t.db, w.runner.actor);
    const row = rows.find((r) => r.lotId === lot.id)!;
    expect(row).toEqual({ lotId: lot.id, lotNo: lot.lotNo, referenceGrossMg: 10_250, referenceNetMg: 10_000, frozen: false, since, pendingHandoverId: null });
    expect(Object.keys(row)).not.toContain('customerId');
  });

  it('fieldWork: hand-overs waiting for this runner, lockers of every branch, the other runners and the rules the phone needs', async () => {
    const lot = await lotAtCounter(t.db, w);
    await moveTestGoldLot(t.db, lot.id, { locationId: w.locker1Id, staffId: w.locker1.id }, { giverStaffId: w.appraiser.id });
    const { startRawHandover, atLocation, withPerson } = await import('./test-support/world');
    const h = await startRawHandover(t.db, lot.id, atLocation(w.locker1Id, w.locker1.id), withPerson(w.runner.id), w.locker1);
    await setSetting('custody.runnerLocation', { whenUnavailable: 'ALLOW_WITH_REASON_AND_ALERT' });
    const work = await fieldWork(t.db, w.runner.actor);
    expect(work.staffId).toBe(w.runner.id);
    expect(work.toReceive.find((x) => x.handoverId === h)).toMatchObject({
      lotId: lot.id, lotNo: lot.lotNo, purpose: 'TRANSFER', fromKind: 'LOCATION', referenceGrossMg: 10_250, referenceNetMg: 10_000, fromLocationName: 'Locker 1', fromStaffName: expect.any(String),
    });
    expect(work.lockers.map((l) => l.id)).toEqual(expect.arrayContaining([w.locker1Id, w.locker2Id]));
    expect(work.lockers.every((l) => l.active)).toBe(true);
    expect(work.runners.map((r) => r.id)).not.toContain(w.runner.id);
    expect(work.rules).toMatchObject({ runnerLocation: { whenUnavailable: 'ALLOW_WITH_REASON_AND_ALERT' }, toleranceSet: expect.any(Boolean) });
    expect(JSON.stringify(work)).not.toMatch(/customer/i);
    await expect(fieldWork(t.db, w.locker1.actor)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('runTransitWatch (custody.transitAlert: OH after ohAfterMinutes, MDs after mdAfterMinutes)', () => {
  it('while unset: no transit alert, the board only; the MDs get one "set it" item per unset C setting, closed once set', async () => {
    const t2 = await createTestDb();
    try {
      const w2 = await setupCustodyWorld(t2.db);
      const lot = await lotAtCounter(t2.db, w2);
      await moveTestGoldLot(t2.db, lot.id, { staffId: w2.runner.id }, { giverStaffId: w2.appraiser.id });
      const far = new Date(Date.now() + 30 * 24 * 3_600_000);
      const r = await runTransitWatch(t2.db, far);
      expect(r.waitingForSettings).toEqual(['custody.transitAlert']);
      const missing = await t2.db.select().from(actionItems).where(and(eq(actionItems.kind, 'custody.settingsMissing'), isNull(actionItems.doneAt)));
      expect(missing.map((m) => m.dedupeKey).sort()).toEqual([
        'custody.settingsMissing:custody.runnerLocation', 'custody.settingsMissing:custody.syncConflict', 'custody.settingsMissing:custody.transitAlert',
      ]);
      expect(await t2.db.select().from(actionItems).where(eq(actionItems.kind, 'custody.transitOverdue'))).toHaveLength(0);
      await runTransitWatch(t2.db, far); // idempotent
      expect(await t2.db.select().from(actionItems).where(eq(actionItems.kind, 'custody.settingsMissing'))).toHaveLength(3);
      await t2.db.insert(settings).values({ key: 'custody.transitAlert', version: 1, value: { ohAfterMinutes: 60, mdAfterMinutes: 120 } });
      const r2 = await runTransitWatch(t2.db, far);
      expect(r2.waitingForSettings).toEqual([]);
      expect((await t2.db.select().from(actionItems).where(eq(actionItems.dedupeKey, 'custody.settingsMissing:custody.transitAlert')))[0]!.doneAt).not.toBeNull();
      expect(await t2.db.select().from(actionItems).where(and(eq(actionItems.kind, 'custody.transitOverdue'), isNull(actionItems.doneAt)))).toHaveLength(2);
    } finally {
      await t2.drop();
    }
  });

  it('the board\'s level uses the same rule (pure): strictly more than the minutes; MD above OH; no rule → none', () => {
    const since = new Date('2026-12-02T04:00:00.000Z');
    const at = (min: number, ms = 0) => new Date(since.getTime() + min * 60_000 + ms);
    const rule = { ohAfterMinutes: 60, mdAfterMinutes: 120 };
    // Worked example: 60 min exactly → none; 60 min + 1 ms → OH; 120 min → OH; 120 min + 1 ms → MD.
    expect([transitOverdueLevel(since, at(60), rule), transitOverdueLevel(since, at(60, 1), rule), transitOverdueLevel(since, at(120), rule),
      transitOverdueLevel(since, at(120, 1), rule)]).toEqual([null, 'OH', 'OH', 'MD']);
    expect(transitOverdueLevel(since, at(10_000), null)).toBeNull();
  });

  it('boundaries with a fixed now (worked example: OH 60 min, MDs 120 min; since = the receipt\'s server time)', async () => {
    await setSetting('custody.transitAlert', { ohAfterMinutes: 60, mdAfterMinutes: 120 });
    const { lot, since } = await carriedBy(w.runner.id);
    const at = (ms: number) => new Date(since.getTime() + ms);
    const MIN = 60_000;
    // 60 min exactly is not "more than 60 minutes": nothing.
    await runTransitWatch(t.db, at(60 * MIN));
    expect(await openItems('custody.transitOverdue', lot.id)).toHaveLength(0);
    // 60 min + 1 ms → the OH (lot's branch), once however often the job runs.
    await runTransitWatch(t.db, at(60 * MIN + 1));
    await runTransitWatch(t.db, at(61 * MIN));
    let items = await openItems('custody.transitOverdue', lot.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ assigneeRole: 'OH', branchId: w.branchId, dedupeKey: `custody.transitOverdue:${lot.id}:OH`, href: '/custody/transit', params: { lotNo: lot.lotNo } });
    // 120 min exactly: still only the OH; 120 min + 1 ms → the MDs as well.
    await runTransitWatch(t.db, at(120 * MIN));
    expect(await openItems('custody.transitOverdue', lot.id)).toHaveLength(1);
    await runTransitWatch(t.db, at(120 * MIN + 1));
    items = await openItems('custody.transitOverdue', lot.id);
    expect(items.map((i) => i.assigneeRole).sort()).toEqual(['MD', 'OH']);
    expect(items.find((i) => i.assigneeRole === 'MD')).toMatchObject({ branchId: null, dedupeKey: `custody.transitOverdue:${lot.id}:MD` });
    // Delivered → both close on the next run.
    await moveTestGoldLot(t.db, lot.id, { locationId: w.locker2Id, staffId: w.locker2.id }, { giverStaffId: w.runner.id });
    const r = await runTransitWatch(t.db, at(121 * MIN));
    expect(r.closed).toBeGreaterThanOrEqual(2);
    expect(await openItems('custody.transitOverdue', lot.id)).toHaveLength(0);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('a new trip restarts the clock: an alert from the earlier trip closes while the new trip is younger than the limit', async () => {
    await setSetting('custody.transitAlert', { ohAfterMinutes: 60, mdAfterMinutes: 120 });
    const { lot, since } = await carriedBy(w.runner.id);
    await runTransitWatch(t.db, new Date(since.getTime() + 61 * 60_000));
    expect(await openItems('custody.transitOverdue', lot.id)).toHaveLength(1);
    // Handed to another runner (a new trip, a new "since").
    const runner2 = await makeStaff(t.db, { roles: ['FIELD_RUNNER'] });
    await moveTestGoldLot(t.db, lot.id, { staffId: runner2.id }, { giverStaffId: w.runner.id });
    const [e] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.lotId, lot.id)).orderBy(desc(custodyEvents.seq)).limit(1);
    await runTransitWatch(t.db, new Date(e!.createdAt.getTime() + 5 * 60_000));
    expect(await openItems('custody.transitOverdue', lot.id)).toHaveLength(0);
  });

  it('one lot that fails does not stop the run (each lot is raised on its own)', async () => {
    await setSetting('custody.transitAlert', { ohAfterMinutes: 1, mdAfterMinutes: 1 });
    const { lot: a } = await carriedBy(w.runner.id);
    const { lot: b, since } = await carriedBy(w.runner.id);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    failItemsFor.add(a.id);
    try {
      await runTransitWatch(t.db, new Date(since.getTime() + 10 * 60_000));
    } finally {
      failItemsFor.clear();
    }
    expect(spy).toHaveBeenCalledWith('[custody] transit watch: one lot failed', expect.objectContaining({ lotId: a.id }));
    spy.mockRestore();
    expect(await openItems('custody.transitOverdue', b.id)).toHaveLength(2);
    expect(await openItems('custody.transitOverdue', a.id)).toHaveLength(0);
  });
});
