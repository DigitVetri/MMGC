// Final review I3 (lock order, plan §3.3): a runner pickup that freezes the lot must not hold the audit-chain lock
// (pg_advisory_xact_lock(727360001), taken by the audit_log trigger) while the in-transit insurance check waits for a
// shared My-actions row — otherwise two pickups at once deadlock (one holds the item row and waits for the chain, the
// other holds the chain and waits for the item row). The freeze's audit row is written with the receipt's, at the end.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, createDb, eq, isNull, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { custodyPhotoS3Key, todayIST } from '@mmgc/domain';
import { newDeviceId, type Actor } from '@mmgc/platform';
import { custodyConsistencyViolations } from './core';
import { receiveHandover, startHandover } from './handover';
import { savePolicy } from './insurance';
import { approveRate, bookLot, moveTo, saveSetting, setupDWorld, type DWorld } from './test-support/d-world';

let t: TestDb;
let w: DWorld;
const GEO = { status: 'OK' as const, lat: 13.0827, lng: 80.2707, accuracyM: 15 };
const onPhone = (a: Actor): Actor & { deviceId: string } => ({ ...a, deviceId: newDeviceId() });
const photo = (lotId: string, scopeId: string) => [custodyPhotoS3Key(lotId, scopeId, randomUUID(), 'image/jpeg')];
const AUDIT_CHAIN_LOCK = 727360001;
let itemKey: string;

beforeAll(async () => {
  t = await createTestDb();
  w = await setupDWorld(t.db);
  await approveRate(t.db, w, todayIST(new Date()), 916, 600_000n);
  await saveSetting(t.db, 'custody.weightToleranceMg', 0);
  await saveSetting(t.db, 'custody.runnerLocation', { whenUnavailable: 'REFUSE' });
  await saveSetting(t.db, 'insurance.check', { valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: null });
  // Transit cover below one lot: every pickup refreshes the same open insurance.exceedsCover item (a shared row).
  await savePolicy(t.db, w.md.actor, {
    insurer: 'New India', policyNo: 'TR-LOCK', coverPaise: '1000000', scope: 'IN_TRANSIT', locationIds: null, branchId: w.b1,
    validFrom: '2026-01-01', validTo: '2027-12-31',
  });
  itemKey = `insurance.exceedsCover:TRANSIT:BRANCH:${w.b1}`;
}, 120_000);
afterAll(async () => { await t.drop(); });

async function pendingPickup() {
  const lot = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 10_000 }] });
  await moveTo(t.db, w, lot.lotId, { locker: w.locker1 });
  const h = await startHandover(t.db, onPhone(w.locker.actor), {
    lotId: lot.lotId, purpose: 'TRANSFER', to: { kind: 'STAFF', locationId: null, staffId: w.runner.id, role: null }, giverPhotoKeys: [], geo: GEO,
  });
  return { lotId: lot.lotId, handoverId: h.handoverId };
}

async function waitForLockWait(db: TestDb['db'], ms = 10_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const r = await db.execute(sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`);
    if ((r.rows[0] as { n: number }).n > 0) return;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error('the pickup never waited for the insurance item row');
}

describe('I3: a freezing pickup takes the audit-chain lock only after the insurance check', () => {
  it('while its insurance check waits for a shared item row, the pickup does not hold the audit-chain lock', async () => {
    const first = await pendingPickup();
    const runner = onPhone(w.runner.actor);
    await receiveHandover(t.db, runner, { handoverId: first.handoverId, weighedGrossGrams: '10.000', photoKeys: photo(first.lotId, first.handoverId), geo: GEO });
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, itemKey), isNull(actionItems.doneAt)))).toHaveLength(1);

    const p = await pendingPickup();
    const holder = createDb(t.url, { max: 1 });
    const receiver = createDb(t.url, { max: 1 });
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => { locked = r; });
    try {
      // Another pickup's check holds the shared item row.
      const holding = holder.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM action_items WHERE dedupe_key = ${itemKey} AND done_at IS NULL FOR UPDATE`);
        locked();
        await released;
      });
      await isLocked;
      // 500 mg heavy at tolerance 0: this receipt freezes the lot, then its insurance check waits for that row.
      const receipt = receiveHandover(receiver.db, runner, {
        handoverId: p.handoverId, weighedGrossGrams: '10.500', photoKeys: photo(p.lotId, p.handoverId), geo: GEO,
      });
      await waitForLockWait(t.db);
      const free = await t.db.execute(sql`SELECT pg_try_advisory_xact_lock(${AUDIT_CHAIN_LOCK}) AS ok`);
      release();
      await holding;
      const r = await receipt;
      expect(r.status).toBe('RECEIVED_FROZEN');
      expect((free.rows[0] as { ok: boolean }).ok).toBe(true);
    } finally {
      release();
      await holder.pool.end();
      await receiver.pool.end();
    }
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('two pickups at once, one freezing, on two connections, repeated: no deadlock (40P01); both are recorded', async () => {
    const conns = [createDb(t.url, { max: 1 }), createDb(t.url, { max: 1 })];
    try {
      for (let round = 0; round < 6; round++) {
        const a = await pendingPickup();
        const b = await pendingPickup();
        const freezing = round % 2 === 0 ? a : b;
        const settled = await Promise.allSettled([a, b].map((x, i) => receiveHandover(conns[i]!.db, onPhone(w.runner.actor), {
          handoverId: x.handoverId, weighedGrossGrams: x === freezing ? '10.500' : '10.000', photoKeys: photo(x.lotId, x.handoverId), geo: GEO,
        })));
        for (const s of settled) {
          const err = s.status === 'rejected' ? (s.reason as { code?: string; cause?: { code?: string }; message?: string }) : null;
          expect(err?.code ?? err?.cause?.code, String(err?.message)).not.toBe('40P01');
          expect(s.status, String(err?.message)).toBe('fulfilled');
        }
      }
      expect(await custodyConsistencyViolations(t.db)).toEqual([]);
    } finally {
      for (const c of conns) await c.pool.end();
    }
  }, 120_000);
});
