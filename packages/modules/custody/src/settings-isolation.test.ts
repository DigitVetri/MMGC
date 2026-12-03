// Final review minor 3: a weighing reads only the settings it needs. A stored value of an unrelated setting that no
// longer validates (e.g. insurance.check after a schema change) must not block every hand-over — online or replayed
// from a runner's phone — while the tolerance itself still fails closed.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, settings } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { custodyPhotoS3Key } from '@mmgc/domain';
import { SettingUnreadableError } from '@mmgc/platform';
import { custodyConsistencyViolations } from './core';
import { receiveHandover, startHandover } from './handover';
import { syncOfflineActions } from './sync';
import { lotAtCounter, setTolerance, setupCustodyWorld, type CustodyWorld } from './test-support/world';

let t: TestDb;
let w: CustodyWorld;
const NO_GEO = { status: 'NOT_REQUIRED' as const };
const HERE = { status: 'OK' as const, lat: 13.0827, lng: 80.2707, accuracyM: 12 };
const photo = (lotId: string, scopeId: string) => [custodyPhotoS3Key(lotId, scopeId, randomUUID(), 'image/jpeg')];

async function saveRaw(key: string, value: unknown) {
  const rows = await t.db.select({ v: settings.version }).from(settings).where(eq(settings.key, key));
  await t.db.insert(settings).values({ key, version: Math.max(0, ...rows.map((r) => r.v)) + 1, value });
}

beforeAll(async () => {
  t = await createTestDb();
  w = await setupCustodyWorld(t.db);
  await setTolerance(t.db, 0);
  await saveRaw('custody.runnerLocation', { whenUnavailable: 'REFUSE' });
  // Unrelated stored values that no longer validate.
  await saveRaw('insurance.check', { valuationBasis: 'NO_SUCH_BASIS' });
  await saveRaw('custody.audit', { frequency: 'HOURLY' });
}, 120_000);
afterAll(async () => { await t.drop(); });

describe('minor 3: one unreadable setting does not block hand-overs', () => {
  it('online: start and receive (within tolerance and frozen) still work', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await startHandover(t.db, w.appraiser.actor, {
      lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id, role: null }, geo: NO_GEO,
    });
    const r = await receiveHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.300', photoKeys: photo(lot.id, h.handoverId), geo: NO_GEO });
    expect(r.status).toBe('RECEIVED_FROZEN');
    const lot2 = await lotAtCounter(t.db, w);
    const h2 = await startHandover(t.db, w.appraiser.actor, {
      lotId: lot2.id, purpose: 'TRANSFER', to: { kind: 'STAFF', locationId: null, staffId: w.runner.id, role: null }, geo: HERE,
    });
    expect((await receiveHandover(t.db, w.runner.actor, { handoverId: h2.handoverId, weighedGrossGrams: '10.250', photoKeys: photo(lot2.id, h2.handoverId), geo: HERE })).status)
      .toBe('RECEIVED');
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('offline: a runner\'s receipt replayed from the phone is applied', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await startHandover(t.db, w.appraiser.actor, {
      lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'STAFF', locationId: null, staffId: w.runner.id, role: null }, geo: HERE,
    });
    const s = await syncOfflineActions(t.db, w.runner.actor, {
      actions: [{
        id: randomUUID(), kind: 'RECEIVE_HANDOVER', deviceRecordedAt: new Date(Date.now() - 60_000).toISOString(), staffId: w.runner.id,
        payload: { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: photo(lot.id, h.handoverId), geo: HERE },
      }],
    });
    expect(s.actions[0]).toMatchObject({ result: 'APPLIED' });
  });

  it('the tolerance itself still fails closed: an unreadable tolerance refuses the weighing', async () => {
    const lot = await lotAtCounter(t.db, w);
    const h = await startHandover(t.db, w.appraiser.actor, {
      lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id, role: null }, geo: NO_GEO,
    });
    await saveRaw('custody.weightToleranceMg', 'lots');
    try {
      await expect(receiveHandover(t.db, w.locker1.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: photo(lot.id, h.handoverId), geo: NO_GEO }))
        .rejects.toBeInstanceOf(SettingUnreadableError);
    } finally {
      await setTolerance(t.db, 0);
    }
  });
});
