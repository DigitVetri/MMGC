// Track A: the ledger's interest equals the engine's after every payment, under each rounding mode with rounding once per
// statement (PAISA / RUPEE / RUPEE_UP, PER_STATEMENT) — recognition is the difference, never the pending figure again.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_SCHEME_CONFIG_V2_MMGC, createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { decideStep } from '@mmgc/workflow';
import { eq, requests } from '@mmgc/db';
import { requestBackdatedPayment, takePayment } from './payments';
import { bookedLoan, confirmedPayment, engineVsLedger, setupPaymentsWorld, trialBalanceZero, type PaymentsWorld } from './test-support/payments-world';

let t: TestDb;
let w: PaymentsWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
});
afterAll(async () => { await t.drop(); });

describe.each(['PAISA', 'RUPEE', 'RUPEE_UP'] as const)('rounding %s, PER_STATEMENT', (roundingMode) => {
  it('after a back-dated and two counter payments of odd amounts the receivables equal the engine’s dues each time', async () => {
    const scheme = await insertTestScheme(t.db, w.concernId, { ...TEST_SCHEME_CONFIG_V2_MMGC, roundingMode, roundingTieBreak: roundingMode === 'RUPEE_UP' ? null : 'HALF_EVEN', rateBps: 275, penalRateBps: 175 });
    const { loanId } = await bookedLoan(t.db, w, { daysAgo: 70, scheme });
    // Back-dated (2 days ago) first: recognition as of that date.
    const date = addDays(todayIST(), -2);
    const req = await requestBackdatedPayment(t.db, w.ops.actor, { loanId, businessDate: date, amountPaise: '123457', mode: 'CASH', reason: 'Paid at the camp' });
    const [r] = await t.db.select().from(requests).where(eq(requests.id, req.requestId));
    await decideStep(t.db, w.oh.actor, { requestId: req.requestId, expectedVersion: r!.version, decision: 'APPROVE' });
    await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 123_457n, { businessDate: date, backdateRequestId: req.requestId }));
    let cmp = await engineVsLedger(t.db, loanId, date);
    expect(cmp.ledger).toEqual(cmp.engine);
    for (const amount of [77_777n, 211_113n]) {
      await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, amount));
      cmp = await engineVsLedger(t.db, loanId);
      expect(cmp.ledger).toEqual(cmp.engine);
    }
    expect(await trialBalanceZero(t.db)).toBe(true);
  });
});
