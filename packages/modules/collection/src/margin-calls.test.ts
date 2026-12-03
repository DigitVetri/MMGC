// Stage 6 · E1 — margin calls on a real database: nothing while the rules are unset; raised by the revaluation; the OH
// approves the notice (the deadline starts); extensions by the configured role within the most days; the deadline moves
// only by an extension (DB); a second notice, then LAPSED; back under the cure level closes the call by itself.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, eq, marginCalls, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { LTV_BAND_PRESETS, addDays, todayIST } from '@mmgc/domain';
import { proposeGoldRate } from '@mmgc/lending';
import { bookedLoan, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ForbiddenError, updateSetting } from '@mmgc/platform';
import { runRevaluation } from './revaluation';
import { approveMarginCallNotice, extendMarginCall, listMarginCalls, marginCallDetail, markMarginCallSent, runMarginCallWatch } from './margin-calls';

let t: TestDb;
let w: PaymentsWorld;
let loanId: string;

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  ({ loanId } = await bookedLoan(t.db, w, { daysAgo: 10 }));
  await updateSetting(t.db, w.md.actor, 'ltv.bands', LTV_BAND_PRESETS.PO_FIVE);
  await updateSetting(t.db, w.md.actor, 'risk.ltvBasis', { owed: 'PRINCIPAL_ONLY', sellingDeductionBps: 0 });
  await updateSetting(t.db, w.md.actor, 'risk.ltvScope', 'EACH_LOAN');
});
afterAll(async () => { await t.drop(); });

const rate = (rupeesPerGram: number) => proposeGoldRate(t.db, w.md.actor, { rateDate: todayIST(), purity: 916, ratePaisePerGram: String(rupeesPerGram * 100) });
const items = async (kind: string) => t.db.select().from(actionItems).where(eq(actionItems.kind, kind));
const calls = () => t.db.select().from(marginCalls).where(eq(marginCalls.loanId, loanId)).orderBy(marginCalls.raisedAt);
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000);

describe('margin calls (PDF §10.1 step 7)', () => {
  it('raises nothing while the rules are unset; the MDs are told once', async () => {
    await rate(4200);
    await runRevaluation(t.db);
    expect(await calls()).toEqual([]);
    expect((await items('collection.marginSettings')).filter((i) => !i.doneAt)).toHaveLength(1);
  });

  it('20 g at ₹4,200 = ₹84,000 against ₹90,000 (10 714 bps, top two bands): a call for ₹14,400.01 waits for the OH', async () => {
    await updateSetting(t.db, w.md.actor, 'marginCall.trigger', { kind: 'TOP_TWO_BANDS' });
    await updateSetting(t.db, w.md.actor, 'marginCall.cure', { kind: 'SAFE_BAND' });
    await updateSetting(t.db, w.md.actor, 'marginCall.terms', { deadlineDays: 7, extension: { by: 'OH', maxDays: 5 }, onLapse: { kind: 'SECOND_NOTICE', days: 3 } });
    await rate(4200);
    const r = await runRevaluation(t.db);
    expect(r.marginCallsRaised).toBe(1);
    const [c] = await calls();
    expect(c).toMatchObject({ ref: 'MC000001', status: 'AWAITING_APPROVAL', cureLtvBps: 9000, owedPaise: 9_000_000n, valuePaise: 8_400_000n, paymentPaise: 1_440_001n, deadline: null });
    expect(c!.goldMg).toBe(3_810n); // ₹16,000.01 of 916 at ₹4,200/g → 3.810 g
    expect((await items('collection.marginSettings')).every((i) => i.doneAt)).toBe(true);
    expect((await items('collection.marginApprove')).map((i) => i.assigneeRole)).toEqual(['OH']);
    // Another run at the same level raises no second call.
    await rate(4150);
    await runRevaluation(t.db);
    expect(await calls()).toHaveLength(1);
  });

  it('the OH approves the notice: open, deadline in 7 days; the collector is asked to send it (no wording approved yet)', async () => {
    const [c] = await calls();
    const r = await approveMarginCallNotice(t.db, w.oh.actor, { id: c!.id });
    expect(r.deadline).toBe(addDays(todayIST(), 7));
    const d = await marginCallDetail(t.db, w.oh.actor, c!.id);
    expect(d).toMatchObject({ status: 'OPEN', templateMissing: true, message: null });
    expect((await items('collection.marginSend')).filter((i) => !i.doneAt)).toHaveLength(1);
    await markMarginCallSent(t.db, w.oh.actor, { id: c!.id });
    expect((await items('collection.marginSend')).filter((i) => !i.doneAt)).toHaveLength(0);
    expect((await listMarginCalls(t.db, w.md.actor, { live: true })).map((x) => x.ref)).toEqual(['MC000001']);
  });

  it('extensions: only the OH (per the terms), at most 5 days in all; the DB refuses a deadline moved without one', async () => {
    const [c] = await calls();
    await expect(extendMarginCall(t.db, w.md.actor, { id: c!.id, days: 2, reason: 'Customer travelling' })).rejects.toBeInstanceOf(ForbiddenError);
    const r = await extendMarginCall(t.db, w.oh.actor, { id: c!.id, days: 3, reason: 'Customer travelling' });
    expect(r.deadline).toBe(addDays(todayIST(), 10));
    await expect(extendMarginCall(t.db, w.oh.actor, { id: c!.id, days: 3, reason: 'Again' })).rejects.toThrow('At most 5 days');
    await expect(t.db.execute(sql`UPDATE margin_calls SET deadline = deadline + 30 WHERE id = ${c!.id}`))
      .rejects.toMatchObject({ cause: { message: expect.stringMatching(/only by a recorded extension/) } });
    await expect(t.db.execute(sql`UPDATE margin_calls SET payment_paise = 1 WHERE id = ${c!.id}`))
      .rejects.toMatchObject({ cause: { message: expect.stringMatching(/does not change/) } });
  });

  it('past the deadline: a second notice with 3 more days (once), then LAPSED — the OH and the MDs are told', async () => {
    const first = await runMarginCallWatch(t.db, inDays(11));
    expect(first.secondNotices).toBe(1);
    const [c] = await calls();
    expect(c).toMatchObject({ status: 'OPEN', secondNotice: 1, deadline: addDays(todayIST(inDays(11)), 3), noticeSentAt: null });
    const second = await runMarginCallWatch(t.db, inDays(15));
    expect(second.lapsed).toBe(1);
    expect((await calls())[0]).toMatchObject({ status: 'LAPSED', closeNote: 'SECOND_NOTICE' });
    expect((await items('collection.marginLapsed')).map((i) => i.assigneeRole).sort()).toEqual(['MD', 'OH']);
  });

  it('a new call is raised when the loan is still over; back under the cure level (₹7,000) closes it by itself', async () => {
    await rate(4100);
    await runRevaluation(t.db);
    expect((await calls()).map((c) => [c.ref, c.status])).toEqual([['MC000001', 'LAPSED'], ['MC000002', 'AWAITING_APPROVAL']]);
    await rate(7000);
    const r = await runRevaluation(t.db);
    expect(r.marginCallsClosed).toBe(1);
    expect((await calls())[1]).toMatchObject({ status: 'BACK_BELOW' });
    expect((await items('collection.marginApprove')).every((i) => i.doneAt)).toBe(true);
  });
});
