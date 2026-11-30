import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { concerns, eq, goldRates, payouts } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { dayLabel } from './appraisal';
import { checkPayout, preparePayout } from './index';
import { RATE_DATE, goldLoanAtPayout, setupPayoutWorld, type PayoutWorld } from './test-support/payout-world';

// Stage 3a final review (process I2 / M8): a booking refusal at the payout check names a step staff can really take
// (never "send the request back", which no one can do at a payout step) and shows days as "27 Nov 2026".
let t: TestDb;
let w: PayoutWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPayoutWorld(t.db);
});
afterAll(async () => { await t.drop(); });

const prepared = async (opts: Parameters<typeof goldLoanAtPayout>[2] = {}) => {
  const r = await goldLoanAtPayout(t.db, w, opts);
  const { payoutId } = await preparePayout(t.db, w.acc1.actor, {
    requestId: r.requestId, expectedVersion: r.version, purpose: 'LOAN_DISBURSAL', mode: 'CASH', sourceAccountId: w.cashAccountId,
  });
  const [p] = await t.db.select().from(payouts).where(eq(payouts.id, payoutId));
  return p!;
};
const refusal = async (p: { id: string; version: number }) =>
  ((await checkPayout(t.db, w.acc2.actor, { payoutId: p.id, expectedVersion: p.version }).catch((e: unknown) => e)) as Error).message;

describe('booking refusals name a real way out', () => {
  it('a gold rate too old for booking: the days in words, then cancel the payout and an OH / MD closes the request', async () => {
    const old = addDays(todayIST(), -5);
    const [rate] = await t.db.insert(goldRates).values({
      rateDate: old, purity: 916, ratePaisePerGram: 690_000n, status: 'APPROVED', proposedBy: w.acc1.id, decidedBy: w.md.id, decidedAt: new Date(),
    }).returning();
    const msg = await refusal(await prepared({ rateDate: old, rateId: rate!.id }));
    expect(msg).toContain(`the gold rate of ${dayLabel(old)}, more than 3 day(s) before ${dayLabel(todayIST())}`);
    expect(msg).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(msg).toMatch(/Cancel this payout; then an OH or MD who did not raise the request can close it on the Approvals screen/);
    expect(msg).not.toMatch(/send the request back/i);
  });
  it('a rate revised since the appraisal: the day in words and the same way out', async () => {
    const p = await prepared();
    await t.db.insert(goldRates).values({
      rateDate: RATE_DATE, purity: 916, ratePaisePerGram: 710_000n, status: 'APPROVED', proposedBy: w.acc1.id, decidedBy: w.md.id,
      decidedAt: new Date(Date.now() + 60_000),
    });
    const msg = await refusal(p);
    expect(msg).toContain(`no longer the approved rate of ${dayLabel(RATE_DATE)}`);
    expect(msg).toMatch(/Cancel this payout/);
  });
  it('the concern switched off: never "send the request back"', async () => {
    // A world of its own: switching the concern off would stop every other booking here.
    const t2 = await createTestDb();
    try {
      const w2 = await setupPayoutWorld(t2.db);
      const r = await goldLoanAtPayout(t2.db, w2);
      const { payoutId } = await preparePayout(t2.db, w2.acc1.actor, {
        requestId: r.requestId, expectedVersion: r.version, purpose: 'LOAN_DISBURSAL', mode: 'CASH', sourceAccountId: w2.cashAccountId,
      });
      await t2.db.update(concerns).set({ active: false }).where(eq(concerns.id, w2.concernId));
      const [p] = await t2.db.select().from(payouts).where(eq(payouts.id, payoutId));
      const msg = ((await checkPayout(t2.db, w2.acc2.actor, { payoutId: p!.id, expectedVersion: p!.version }).catch((e: unknown) => e)) as Error).message;
      expect(msg).toMatch(/concern has been switched off/);
      expect(msg).toMatch(/Cancel this payout/);
      expect(msg).not.toMatch(/send the request back/i);
    } finally {
      await t2.drop();
    }
  }, 60_000);
});
