// Stage 4 integration (E): the tracks' services wired to each other, on a real DB, with no doubles.
// - C → A → D: a runner pickup — online (A's receive screen) or offline (C's queue) — runs D's in-transit cover check in
//   the receipt's transaction, exactly once; a receipt that does not put gold on the road does not.
// - B → A: a surprise-audit "not found" on an already-frozen lot (B's markAuditLotMissing) raises alerts that A's
//   unfreeze closes (R2); the same freeze carries one custody.lotFrozen item per role.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, eq, insuranceChecks, isNull } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { custodyPhotoS3Key, todayIST } from '@mmgc/domain';
import { newDeviceId, type Actor } from '@mmgc/platform';
import { approveRate, bookLot, moveTo, saveSetting, setupDWorld, type DWorld } from './test-support/d-world';
import { receiveHandover, startHandover } from './handover';
import { savePolicy } from './insurance';
import { syncOfflineActions } from './sync';
import { custodyConsistencyViolations } from './core';
import { markAuditLotMissing } from './audits';
import { decideUnfreeze, designateVerification, proposeUnfreeze } from './freeze';
import { lotAtCounter, setTolerance, setupCustodyWorld, startedAuditItem, type CustodyWorld } from './test-support/world';

let t: TestDb;
let w: DWorld;
const GEO = { status: 'OK' as const, lat: 13.0827, lng: 80.2707, accuracyM: 15 };
const onPhone = (a: Actor): Actor & { deviceId: string } => ({ ...a, deviceId: newDeviceId() });
let locker: Actor & { deviceId: string };
let runner: Actor & { deviceId: string };
const photo = (lotId: string, scopeId: string) => [custodyPhotoS3Key(lotId, scopeId, randomUUID(), 'image/jpeg')];
const pickups = async () =>
  (await t.db.select().from(insuranceChecks).where(and(eq(insuranceChecks.checkDate, todayIST(new Date())), eq(insuranceChecks.triggerKind, 'PICKUP'))));
const openItems = async (dedupeKey: string) =>
  t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, dedupeKey), isNull(actionItems.doneAt)));

beforeAll(async () => {
  t = await createTestDb();
  w = await setupDWorld(t.db);
  locker = onPhone(w.locker.actor);
  runner = onPhone(w.runner.actor);
  // Today's approved rate: 10.000 g of 916 → 10_000 × 600_000 ÷ 1000 = 6_000_000 paise on the road per lot.
  const rate = await approveRate(t.db, w, todayIST(new Date()), 916, 600_000n);
  void rate;
  await saveSetting(t.db, 'custody.runnerLocation', { whenUnavailable: 'REFUSE' });
  await saveSetting(t.db, 'insurance.check', { valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: null });
  // Transit cover for branch 1 of ₹10,000.00 = 1_000_000 paise, below one lot's 6_000_000.
  await savePolicy(t.db, w.md.actor, {
    insurer: 'New India', policyNo: 'TR-E', coverPaise: '1000000', scope: 'IN_TRANSIT', locationIds: null, branchId: w.b1,
    validFrom: '2026-01-01', validTo: '2027-12-31',
  });
}, 120_000);
afterAll(async () => { await t.drop(); });

async function lotInLockerWithPendingPickup() {
  const lot = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 10_000 }] });
  await moveTo(t.db, w, lot.lotId, { locker: w.locker1 });
  const h = await startHandover(t.db, locker, {
    lotId: lot.lotId, purpose: 'TRANSFER', to: { kind: 'STAFF', locationId: null, staffId: w.runner.id, role: null }, giverPhotoKeys: [], geo: GEO,
  });
  return { lot, handoverId: h.handoverId };
}

describe('C → A → D: a runner pickup runs the in-transit cover check', () => {
  it('online (A\'s receive screen): one PICKUP check in the receipt\'s transaction; the MD item says the road gold exceeds the cover', async () => {
    const before = (await pickups()).length;
    const { lot, handoverId } = await lotInLockerWithPendingPickup();
    const r = await receiveHandover(t.db, runner, { handoverId, weighedGrossGrams: '10.000', photoKeys: photo(lot.lotId, handoverId), geo: GEO });
    expect(r.status).toBe('RECEIVED');
    const rows = await pickups();
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({ coverageKey: `TRANSIT:BRANCH:${w.b1}`, status: 'EXCEEDS_COVER', coverPaise: 1_000_000n });
    expect(await openItems(`insurance.exceedsCover:TRANSIT:BRANCH:${w.b1}`)).toHaveLength(1);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('offline (C\'s queue → A\'s receive): the check runs once, not twice', async () => {
    const before = (await pickups()).length;
    const { lot, handoverId } = await lotInLockerWithPendingPickup();
    const a = {
      id: randomUUID(), kind: 'RECEIVE_HANDOVER' as const, deviceRecordedAt: new Date(Date.now() - 60_000).toISOString(), staffId: w.runner.id,
      payload: { handoverId, weighedGrossGrams: '10.000', photoKeys: photo(lot.lotId, handoverId), geo: GEO },
    };
    const s = await syncOfflineActions(t.db, runner, { actions: [a] });
    expect(s.actions[0]).toMatchObject({ result: 'APPLIED' });
    const rows = await pickups();
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({ status: 'EXCEEDS_COVER' });
  });

  it('a receipt into a locker (not onto the road) runs no pickup check', async () => {
    const lot = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 10_000 }] });
    const h = await startHandover(t.db, onPhone(w.appraiser.actor), {
      lotId: lot.lotId, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1, staffId: null, role: 'LOCKER' }, giverPhotoKeys: [],
      geo: { status: 'NOT_REQUIRED' },
    });
    const before = (await pickups()).length;
    await receiveHandover(t.db, locker, { handoverId: h.handoverId, weighedGrossGrams: '10.000', photoKeys: photo(lot.lotId, h.handoverId), geo: { status: 'NOT_REQUIRED' } });
    expect(await pickups()).toHaveLength(before);
  });
});

describe('B → A: audit "not found" alerts on a frozen lot close with the unfreeze (R2)', () => {
  let t2: TestDb;
  let cw: CustodyWorld;
  const NO_GEO = { status: 'NOT_REQUIRED' as const };
  beforeAll(async () => {
    t2 = await createTestDb();
    cw = await setupCustodyWorld(t2.db);
    await setTolerance(t2.db, 0);
    await saveSetting(t2.db, 'custody.runnerLocation', { whenUnavailable: 'REFUSE' });
    await saveSetting(t2.db, 'custody.unfreeze', { excludeInvolvedStaff: true, allowReferenceCorrection: false });
  }, 120_000);
  afterAll(async () => { await t2.drop(); });
  const open = (db: TestDb['db'], dedupeKey: string) =>
    db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, dedupeKey), isNull(actionItems.doneAt)));

  it('frozen at receipt → audit "not found" (B, real) → found and weighed → OH proposes, MD approves → every alert of the lot is closed', async () => {
    const lot = await lotAtCounter(t2.db, cw);
    const a = await startHandover(t2.db, cw.appraiser.actor, {
      lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: cw.locker1Id, staffId: cw.locker1.id, role: null }, geo: NO_GEO,
    });
    // 50 mg light at tolerance 0 → RECEIVED_FROZEN (the kernel's freeze: one custody.lotFrozen item per role).
    const fr = await receiveHandover(t2.db, cw.locker1.actor, { handoverId: a.handoverId, weighedGrossGrams: '10.200', photoKeys: photo(lot.id, a.handoverId), geo: NO_GEO });
    expect(fr.status).toBe('RECEIVED_FROZEN');
    const freezeId = fr.freezeId!;
    for (const role of ['OH', 'MD']) expect(await open(t2.db, `custody.lotFrozen:${freezeId}:${role}`)).toHaveLength(1);

    const itemId = await startedAuditItem(t2.db, cw, lot.id, cw.locker2);
    const m = await markAuditLotMissing(t2.db, cw.locker2.actor, { auditItemId: itemId, note: 'Not in locker 1 at the audit' });
    expect(m).toEqual({ freezeId, alreadyFrozen: true });
    for (const role of ['OH', 'MD']) expect(await open(t2.db, `custody.auditMissing:${itemId}:${role}`)).toHaveLength(1);

    await designateVerification(t2.db, cw.oh2.actor, { freezeId });
    const v = await startHandover(t2.db, cw.locker1.actor, { lotId: lot.id, purpose: 'VERIFICATION', to: { kind: 'STAFF', locationId: null, staffId: cw.oh2.id, role: null }, geo: GEO });
    const r = await receiveHandover(t2.db, cw.oh2.actor, { handoverId: v.handoverId, weighedGrossGrams: '10.200', photoKeys: photo(lot.id, v.handoverId), geo: GEO });
    const p = await proposeUnfreeze(t2.db, cw.oh2.actor, {
      freezeId, investigationNote: 'Found on the wrong shelf of locker 1; weighed, 50 mg light as at receipt.', verificationEventId: r.eventId,
    });
    await decideUnfreeze(t2.db, cw.md.actor, { requestId: p.requestId, decision: 'APPROVE' });

    const stillOpen = await t2.db.select({ key: actionItems.dedupeKey }).from(actionItems)
      .where(and(eq(actionItems.entityId, lot.id), isNull(actionItems.doneAt)));
    expect(stillOpen.map((x) => x.key).filter((k) => /^custody\.(lotFrozen|auditMissing|lotFlagged|unfreezeToDecide)/.test(k ?? ''))).toEqual([]);
    expect(await custodyConsistencyViolations(t2.db)).toEqual([]);
  });
});
