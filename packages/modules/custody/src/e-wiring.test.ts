// Stage 4 integration (E): the tracks' services wired to each other, on a real DB, with no doubles.
// - C → A → D: a runner pickup — online (A's receive screen) or offline (C's queue) — runs D's in-transit cover check in
//   the receipt's transaction, exactly once; a receipt that does not put gold on the road does not.
// - B → A: a surprise-audit "not found" on an already-frozen lot (B's markAuditLotMissing) raises alerts that A's
//   unfreeze closes (R2); the same freeze carries one custody.lotFrozen item per role.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, createDb, eq, goldLotFreezes, insuranceChecks, isNull } from '@mmgc/db';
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

describe('settings (plan §3.6): every required custody setting MMGC has not chosen yet is one MD item, closed once set', () => {
  // Test values only (not MMGC rules), as apps/web/e2e/stage4-seed.ts.
  const VALUES: Record<string, unknown> = {
    'custody.handoverAlert': { receiverAfterMinutes: 10, ohAfterMinutes: 30 },
    'custody.counterToLocker': { mode: 'WITHIN_MINUTES', minutes: 60 },
    'custody.unfreeze': { excludeInvolvedStaff: true, allowReferenceCorrection: true },
    'custody.audit': {
      frequency: 'WEEKLY', sample: { kind: 'PERCENT_OF_LOTS', value: 5, minimumLots: 2 }, startWindow: { from: '00:00', to: '23:59' },
      completeWithinHours: 8, secondPersonRoles: ['OH', 'COMPLIANCE'],
    },
    'custody.openingLots': { sheetWeightDifference: 'FLAG_TO_OH' },
    'custody.transitAlert': { ohAfterMinutes: 60, mdAfterMinutes: 120 },
    'custody.runnerLocation': { whenUnavailable: 'REFUSE' },
    'custody.syncConflict': { freezeLot: true },
    'insurance.check': { valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: null },
    'custody.weightToleranceMg': 0,
  };
  it('the four watches raise custody.settingsMissing:<key> for each unset key (one each) and close each when the MD saves it', async () => {
    const t3 = await createTestDb();
    try {
      await setupCustodyWorld(t3.db);
      const { runHandoverWatch } = await import('./handover-watch');
      const { runAuditWatch } = await import('./audit-watch');
      const { runTransitWatch } = await import('./transit-watch');
      const { runInsuranceCheck } = await import('./insurance-check');
      const runAll = async () => {
        await runHandoverWatch(t3.db);
        await runAuditWatch(t3.db);
        await runTransitWatch(t3.db);
        await runInsuranceCheck(t3.db);
      };
      const openMissing = async () => (await t3.db.select({ key: actionItems.dedupeKey, role: actionItems.assigneeRole }).from(actionItems)
        .where(and(eq(actionItems.kind, 'custody.settingsMissing'), isNull(actionItems.doneAt)))).map((x) => x.key).sort();
      await runAll();
      await runAll(); // idempotent: still one per key
      // custody.openingLots is asked for only once an imported open gold loan waits for its opening lot (B's watch; this
      // world has none) — every other key at once.
      expect(await openMissing()).toEqual(Object.keys(VALUES).filter((k) => k !== 'custody.openingLots').map((k) => `custody.settingsMissing:${k}`).sort());
      for (const [k, v] of Object.entries(VALUES)) await saveSetting(t3.db, k, v);
      await runAll();
      expect(await openMissing()).toEqual([]);
    } finally {
      await t3.drop();
    }
  });
});

describe('lock order across tracks (plan §3.3): a receipt, an audit weigh and a staff flag on one lot at once never deadlock', () => {
  it('three people on three connections, repeated: no deadlock (40P01); every outcome is a result or a plain refusal; the custody record stays consistent', async () => {
    const t4 = await createTestDb();
    try {
      const cw = await setupCustodyWorld(t4.db);
      await setTolerance(t4.db, 0);
      await saveSetting(t4.db, 'custody.runnerLocation', { whenUnavailable: 'REFUSE' });
      const NO_GEO = { status: 'NOT_REQUIRED' as const };
      const { weighAuditLot } = await import('./audits');
      const { flagLot } = await import('./freeze');
      const { moveTestGoldLot } = await import('@mmgc/db/testing');
      const conns = [createDb(t4.url, { max: 1 }), createDb(t4.url, { max: 1 }), createDb(t4.url, { max: 1 })];
      try {
        for (let round = 0; round < 6; round++) {
          const lot = await lotAtCounter(t4.db, cw);
          await moveTestGoldLot(t4.db, lot.id, { locationId: cw.locker1Id, staffId: cw.locker1.id }, { giverStaffId: cw.appraiser.id });
          // locker1 hands it to locker2 (same branch, locker to locker); locker2 also runs a surprise audit that sampled it.
          const h = await startHandover(t4.db, cw.locker1.actor, {
            lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: cw.locker2Id, staffId: cw.locker2.id, role: null }, geo: NO_GEO,
          });
          const itemId = await startedAuditItem(t4.db, cw, lot.id, cw.locker2);
          const ops = [
            () => receiveHandover(conns[0]!.db, cw.locker2.actor, { handoverId: h.handoverId, weighedGrossGrams: '10.250', photoKeys: photo(lot.id, h.handoverId), geo: NO_GEO }),
            () => weighAuditLot(conns[1]!.db, cw.locker2.actor, { auditItemId: itemId, weighedGrossGrams: round % 2 ? '10.250' : '10.200', photoKeys: photo(lot.id, itemId) }),
            () => flagLot(conns[2]!.db, cw.oh.actor, { lotId: lot.id, note: 'Pouch seal looks different' }),
          ];
          const order = round % 3 === 0 ? ops : round % 3 === 1 ? [ops[2]!, ops[0]!, ops[1]!] : [ops[1]!, ops[2]!, ops[0]!];
          const settled = await Promise.allSettled(order.map((f) => f()));
          for (const s of settled) {
            if (s.status === 'rejected') {
              const err = s.reason as { code?: string; cause?: { code?: string }; name?: string; message?: string };
              expect(err.code ?? err.cause?.code, String(err.message)).not.toBe('40P01');
              expect(['ConflictError', 'ValidationError', 'ForbiddenError', 'NotFoundError'], String(err.message)).toContain(err.name);
            }
          }
          const freezes = await t4.db.select().from(goldLotFreezes).where(and(eq(goldLotFreezes.lotId, lot.id), isNull(goldLotFreezes.unfrozenAt)));
          expect(freezes.length).toBeLessThanOrEqual(1);
          expect(freezes.length).toBe(1); // the staff flag always lands (on its own or on the open freeze)
        }
        expect(await custodyConsistencyViolations(t4.db)).toEqual([]);
      } finally {
        for (const c of conns) await c.pool.end();
      }
    } finally {
      await t4.drop();
    }
  }, 120_000);
});
