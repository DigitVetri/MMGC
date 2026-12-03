import { expect, test } from '@playwright/test';
import { createDb, eq, goldLots, moneyAtRisk, moneyAtRiskEvents, payouts, settings, takeovers } from '@mmgc/db';
import { custodyConsistencyViolations } from '@mmgc/custody/kernel';
import { E2E_DATABASE_URL } from './env';
import { STAGE5_TEST_SETTINGS, seedApprovedTakeover, seedCollectedTakeover, seedPaidTakeover, seedStage5Settings } from './stage5-seed';

// Stage 5 contracts: the seeds the takeover tracks build on pass every 0031 guard (approved, paid with money at risk
// open, collected by the runner), save every required setting, and leave every lot where its custody trail puts it.
// (Functional project only; no browser needed.)
test('seedStage5Settings saves every takeover setting; the takeover seeds reach APPROVED, PAID (money at risk open) and COLLECTED', async () => {
  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
  try {
    await seedStage5Settings(db);
    for (const key of Object.keys(STAGE5_TEST_SETTINGS)) {
      expect((await db.select().from(settings).where(eq(settings.key, key))).length, key).toBeGreaterThan(0);
    }
    const approved = await seedApprovedTakeover(db);
    expect((await db.select().from(takeovers).where(eq(takeovers.id, approved.takeoverId)))[0]!.status).toBe('APPROVED');
    const paid = await seedPaidTakeover(db, { lines: 2 });
    expect((await db.select().from(takeovers).where(eq(takeovers.id, paid.takeoverId)))[0]!.status).toBe('PAID');
    expect(await db.select().from(payouts).where(eq(payouts.requestId, paid.requestId))).toHaveLength(2);
    const [m] = await db.select().from(moneyAtRisk).where(eq(moneyAtRisk.id, paid.moneyAtRiskId));
    expect(m).toMatchObject({ status: 'OPEN', amountPaise: 20_000_000n });
    expect((await db.select().from(moneyAtRiskEvents).where(eq(moneyAtRiskEvents.moneyAtRiskId, m!.id))).map((e) => e.kind).sort()).toEqual(['AMOUNT_ADDED', 'OPENED']);
    const collected = await seedCollectedTakeover(db);
    expect((await db.select().from(goldLots).where(eq(goldLots.id, collected.lotId)))[0]).toMatchObject({ ownerKind: 'TAKEOVER', location: 'STAFF', lastEventSeq: 1 });
    expect(await custodyConsistencyViolations(db)).toEqual([]);
  } finally {
    await pool.end();
  }
});
