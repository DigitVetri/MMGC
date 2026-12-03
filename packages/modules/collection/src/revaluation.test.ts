// Stage 6 · A — revaluation on a real database: an MD's rate writes the outbox; the job waits for risk.ltvBasis; then
// value / owed / LTV / band per loan, band tasks up and down, the top band's alerts, idempotency, append-only rows.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, eq, isNull, revaluationOutbox, riskBandTasks, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { LTV_BAND_PRESETS, todayIST } from '@mmgc/domain';
import { proposeGoldRate } from '@mmgc/lending';
import { bookedLoan, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { updateSetting } from '@mmgc/platform';
import { latestRevaluation, revalueNow, runNightlyRevaluation, runRevaluation } from './revaluation';
import { listBandLoans, loanBook, riskSectionForLoan, runStressTest, worstLtvForCustomer } from './risk-views';
import { ForbiddenError } from '@mmgc/platform';

let t: TestDb;
let w: PaymentsWorld;
let loanId: string;

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  ({ loanId } = await bookedLoan(t.db, w, { daysAgo: 10 }));
});
afterAll(async () => { await t.drop(); });

/** The MD sets today's 916 rate alone (approved at once → one outbox row). */
const rate = (rupeesPerGram: number) => proposeGoldRate(t.db, w.md.actor, { rateDate: todayIST(), purity: 916, ratePaisePerGram: String(rupeesPerGram * 100) });
const items = async (kind: string) => t.db.select().from(actionItems).where(eq(actionItems.kind, kind));

describe('revaluation (PDF §9.1)', () => {
  it('waits for risk.ltvBasis (no owed without it): nothing written, the MDs told, the outbox kept', async () => {
    await rate(6000);
    const r = await runRevaluation(t.db);
    expect(r).toMatchObject({ waitingForSettings: true, written: 0, processed: 0 });
    expect(await items('risk.settingsMissing')).toHaveLength(1);
    expect(await t.db.select().from(revaluationOutbox).where(isNull(revaluationOutbox.processedAt))).toHaveLength(1);
  });

  it('values the loan: 20 g of 916 × ₹6,000 = ₹1,20,000; ₹90,000 owed (principal only) → 7500 bps, Safe; processed once', async () => {
    await updateSetting(t.db, w.md.actor, 'ltv.bands', LTV_BAND_PRESETS.PO_FIVE);
    await updateSetting(t.db, w.md.actor, 'risk.ltvBasis', { owed: 'PRINCIPAL_ONLY', sellingDeductionBps: 0 });
    await updateSetting(t.db, w.md.actor, 'risk.ltvScope', 'EACH_LOAN');
    const r = await runRevaluation(t.db);
    expect(r).toMatchObject({ written: 1, processed: 1, waitingForSettings: false });
    expect(await latestRevaluation(t.db, loanId)).toMatchObject({ valueKnown: true, marketValuePaise: 12_000_000n, owedPaise: 9_000_000n, ltvBps: 7500, customerLtvBps: 7500, band: 0, trigger: 'RATE_APPROVED' });
    expect((await runRevaluation(t.db)).processed).toBe(0);
  });

  it('a fall to ₹4,800 → 9375 bps, Watch: a band task for the collection team', async () => {
    await rate(4800);
    await runRevaluation(t.db);
    expect(await latestRevaluation(t.db, loanId)).toMatchObject({ ltvBps: 9375, band: 1, previousBand: 0 });
    const [task] = await t.db.select().from(riskBandTasks).where(and(eq(riskBandTasks.loanId, loanId), isNull(riskBandTasks.closedAt)));
    expect(task).toMatchObject({ band: 1, ltvBps: 9375, subjectKind: 'LOAN' });
    expect((await items('risk.bandTask')).filter((i) => !i.doneAt)).toEqual([expect.objectContaining({ assigneeRole: 'COLLECTION', entityId: task!.id })]);
    expect(await items('risk.topBand')).toHaveLength(0);
  });

  it('a fall to ₹4,000 → 11 250 bps, the top band: the task is replaced; the OH and the MDs are told', async () => {
    await rate(4000);
    await runRevaluation(t.db);
    expect(await latestRevaluation(t.db, loanId)).toMatchObject({ ltvBps: 11_250, band: 4, previousBand: 1 });
    const tasks = await t.db.select().from(riskBandTasks).where(eq(riskBandTasks.loanId, loanId));
    expect(tasks.map((x) => [x.band, x.closeReason]).sort()).toEqual([[1, 'MOVED_UP'], [4, null]]);
    expect((await items('risk.topBand')).map((i) => i.assigneeRole).sort()).toEqual(['MD', 'OH']);
  });

  it('a rise to ₹7,000 → 6429 bps, Safe: the open task closes (MOVED_DOWN) with its item', async () => {
    await rate(7000);
    await runRevaluation(t.db);
    expect(await latestRevaluation(t.db, loanId)).toMatchObject({ ltvBps: 6429, band: 0 });
    expect(await t.db.select().from(riskBandTasks).where(and(eq(riskBandTasks.loanId, loanId), isNull(riskBandTasks.closedAt)))).toHaveLength(0);
    expect((await items('risk.bandTask')).every((i) => i.doneAt !== null)).toBe(true);
  });

  it('nightly: once per day and rate set; rows never change', async () => {
    expect((await runNightlyRevaluation(t.db)).written).toBe(1);
    expect((await runNightlyRevaluation(t.db)).skipped).toBe(1);
    await expect(t.db.execute(sql`UPDATE loan_revaluations SET owed_paise = 1 WHERE loan_id = ${loanId}`)).rejects.toThrow();
    await expect(t.db.execute(sql`DELETE FROM risk_band_tasks`)).rejects.toThrow();
  });

  it('screens: the band list and counts, the loan risk section, the customer LTV, the gold-fall test, the loan book', async () => {
    const list = await listBandLoans(t.db, w.md.actor);
    expect(list.counts).toEqual([1, 0, 0, 0, 0]);
    expect(list.settingsMissing).toEqual([]);
    expect(list.rows[0]).toMatchObject({ loanId, ltvBps: 6429, band: 0 });
    expect((await listBandLoans(t.db, w.md.actor, { band: 4 })).rows).toEqual([]);
    expect(await riskSectionForLoan(t.db, w.oh.actor, loanId)).toMatchObject({ ltvBps: 6429, bandLabel: 'Safe', openTask: false });
    expect(await worstLtvForCustomer(t.db, w.md.actor, w.customerId)).toMatchObject({ customerLtvBps: 6429, worstLtvBps: 6429, bandLabel: 'Safe' });
    // ₹90,000 on ₹1,40,000: a 40 % fall → ₹84,000 → 10 714 bps (Critical, not yet the top band); 45 % → 11 688 (top).
    expect(await runStressTest(t.db, w.md.actor, { fallBps: 4000 })).toMatchObject({ now: [1, 0, 0, 0, 0], after: [0, 0, 0, 1, 0], toTop: [] });
    expect((await runStressTest(t.db, w.md.actor, { fallBps: 4500 })).toTop).toEqual([expect.objectContaining({ loanId, stressedLtvBps: 11_688 })]);
    await expect(runStressTest(t.db, w.ops.actor, { fallBps: 1000 })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await loanBook(t.db, w.md.actor)).toEqual([expect.objectContaining({ concern: 'GRC', loanType: 'GOLD', principalPaise: 9_000_000n, loans: 1 })]);
  });

  it('revalue now (OH, MD): a pending rate is taken in at once; Operations may not', async () => {
    await expect(revalueNow(t.db, w.ops.actor, null)).rejects.toBeInstanceOf(ForbiddenError);
    await rate(5000);
    const r = await revalueNow(t.db, w.oh.actor, null);
    expect(r.written).toBe(1);
    expect(await latestRevaluation(t.db, loanId)).toMatchObject({ trigger: 'MANUAL', ltvBps: 9000, band: 1 });
    expect((await runRevaluation(t.db)).processed).toBe(0);
    expect((await revalueNow(t.db, w.md.actor, null)).skipped).toBe(1);
  });
});
