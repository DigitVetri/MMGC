// I-3: "Post opening balances" runs outside the keyed action transaction — the MD's click queues a run
// (system_job_runs), the worker posts each loan in its own short transaction, and the totals audit is written last.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  and, asc, auditLog, concerns, count, customers, eq, importBatches, inArray, ledgerTransactions, loanEvents, loans, sql, staff, systemJobRuns,
} from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ConflictError, ForbiddenError } from '@mmgc/platform';
import { makeStaff, seedConcern, type TestStaff } from '@mmgc/platform/testing';
import {
  OPENING_BALANCES_RUN_JOB, ensureAccount, openingBalancesStatus, postPendingOpeningBalances, requestOpeningBalancesRun, runOpeningBalancesJob,
} from './index';

const OB_PAYLOAD = { monthsDue: null, lastPaidDate: null, lastPaidPaise: null };
let t: TestDb;
let md: TestStaff;
let md2: TestStaff;
let acc: TestStaff;
let concernId: string;
let badConcernId: string;
let customerId: string;
let batchId: string;
let seq = 0;

/** An imported loan with an opening balance of `paise` principal (in its own statement, so created_at differs). */
async function mkLoan(concern = concernId, paise = 500n): Promise<string> {
  seq++;
  const [l] = await t.db.insert(loans).values({
    customerId, concernId: concern, type: 'GOLD', subHead: `RUN ${seq}`, principalPaise: paise, source: 'IMPORT', importBatchId: batchId,
  }).returning();
  await t.db.insert(loanEvents).values({
    loanId: l!.id, seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-04-01', principalPaise: paise, payload: OB_PAYLOAD, importBatchId: batchId,
  });
  return l!.id;
}
const postingsOf = async (ids: string[]) => {
  const rows = await t.db.select({ loanId: ledgerTransactions.loanId, n: count() }).from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.kind, 'OPENING_BALANCE'), inArray(ledgerTransactions.loanId, ids))).groupBy(ledgerTransactions.loanId);
  return Object.fromEntries(ids.map((id) => [id, Number(rows.find((r) => r.loanId === id)?.n ?? 0)]));
};
const runs = () => t.db.select().from(systemJobRuns).where(eq(systemJobRuns.job, OPENING_BALANCES_RUN_JOB)).orderBy(asc(systemJobRuns.startedAt));
/** Posts every loan still pending (and leaves no run open) so each test starts from a clean book. */
async function clearBook() {
  await t.db.execute(sql`UPDATE system_job_runs SET finished_at = now(), ok = false WHERE job = ${OPENING_BALANCES_RUN_JOB} AND finished_at IS NULL`);
  // Loan events are immutable: a loan that failed in an earlier test is moved to the good concern and posted here.
  await t.db.update(loans).set({ concernId }).where(eq(loans.concernId, badConcernId));
  await postPendingOpeningBalances(t.db, md.actor);
}

beforeAll(async () => {
  t = await createTestDb();
  concernId = (await seedConcern(t.db)).id;
  [md, md2, acc] = await Promise.all([makeStaff(t.db, { roles: ['MD'] }), makeStaff(t.db, { roles: ['MD'] }), makeStaff(t.db, { roles: ['ACCOUNTS'] })]);
  const [bad] = await t.db.insert(concerns).values({ code: 'BADR', name: 'Bad concern' }).returning();
  badConcernId = bad!.id;
  // An account with the opening-equity code but another type makes ensureAccount refuse this concern's loans.
  await ensureAccount(t.db, { code: 'OPENING_EQUITY:BADR', name: 'Wrong', type: 'ASSET', kind: 'OTHER', concernId: badConcernId });
  const [cust] = await t.db.insert(customers).values({ cid: 'CID9101', branchId: md.actor.branchId, fullName: 'Imported', nameNormalised: 'imported' }).returning();
  customerId = cust!.id;
  const [batch] = await t.db.insert(importBatches).values({
    fileName: 'x.xlsx', fileSha256: 'e'.repeat(64), s3Key: 'imports/y', mime: 'application/vnd.ms-excel', sizeBytes: 1, uploadedBy: md.id,
  }).returning();
  batchId = batch!.id;
});
afterAll(async () => { await t.drop(); });
beforeEach(async () => { await clearBook(); });

describe('postPendingOpeningBalances (the whole book, from the pool)', () => {
  it('each loan commits on its own: a failing loan N leaves loans 1..N-1 (and the rest) posted; the totals audit is written last', async () => {
    const a = await mkLoan();
    const b = await mkLoan();
    const bad = await mkLoan(badConcernId);
    const d = await mkLoan();
    const seen: Record<string, number>[] = [];
    const r = await postPendingOpeningBalances(t.db, md.actor, {
      // Read from another pool connection while the run is still going: the earlier loans are already committed.
      afterLoan: async () => { seen.push(await postingsOf([a, b, d])); },
    });
    expect(r).toEqual({ posted: 3, skipped: 0, failed: 1 });
    expect(seen[0]).toEqual({ [a]: 1, [b]: 0, [d]: 0 });
    expect(seen[1]).toEqual({ [a]: 1, [b]: 1, [d]: 0 });
    expect(await postingsOf([a, b, bad, d])).toEqual({ [a]: 1, [b]: 1, [bad]: 0, [d]: 1 });
    const [last] = await t.db.select().from(auditLog).orderBy(sql`${auditLog.seq} DESC`).limit(1);
    expect(last).toMatchObject({ action: 'ledger.opening_balances_posted', actorStaffId: md.id, after: { posted: 3, skipped: 0, failed: 1 } });
  });

  it('a run that stops part-way keeps what it posted and still writes the totals audit', async () => {
    const a = await mkLoan();
    const b = await mkLoan();
    const c = await mkLoan();
    let n = 0;
    await expect(postPendingOpeningBalances(t.db, md.actor, {
      afterLoan: async () => { if (++n === 2) throw new Error('process stopped'); },
    })).rejects.toThrow('process stopped');
    expect(await postingsOf([a, b, c])).toEqual({ [a]: 1, [b]: 1, [c]: 0 });
    const [last] = await t.db.select().from(auditLog).orderBy(sql`${auditLog.seq} DESC`).limit(1);
    expect(last).toMatchObject({ action: 'ledger.opening_balances_posted', after: { posted: 2, skipped: 0, failed: 0 } });
  });

  it('two runs at once post each loan exactly once and do not deadlock', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push(await mkLoan());
    const [r1, r2] = await Promise.all([postPendingOpeningBalances(t.db, md.actor), postPendingOpeningBalances(t.db, md2.actor)]);
    expect(r1.failed + r2.failed).toBe(0);
    expect(r1.posted + r2.posted).toBe(12);
    expect(Object.values(await postingsOf(ids)).every((v) => v === 1)).toBe(true);
  });
});

describe('the queued run (MD click → worker job)', () => {
  it('request: MD only; queues one run and audits who started it; a second click while it is open is harmless', async () => {
    await mkLoan();
    await mkLoan();
    await expect(requestOpeningBalancesRun(t.db, acc.actor)).rejects.toBeInstanceOf(ForbiddenError);
    const before = (await runs()).length;
    // A double-click (two requests at once) opens one run.
    const [x, y] = await Promise.all([requestOpeningBalancesRun(t.db, md.actor), requestOpeningBalancesRun(t.db, md2.actor)]);
    expect(x.runId).toBe(y.runId);
    expect([x.alreadyQueued, y.alreadyQueued].sort()).toEqual([false, true]);
    const all = await runs();
    expect(all).toHaveLength(before + 1);
    const run = all.at(-1)!;
    expect(run.finishedAt).toBeNull();
    const starter = x.alreadyQueued ? md2 : md;
    expect(run.info).toMatchObject({ status: 'QUEUED', requestedBy: starter.id, pendingAtStart: 2, posted: 0, skipped: 0, failed: 0 });
    const audits = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'ledger.opening_balances_requested'), eq(auditLog.entityId, run.id)));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorStaffId: starter.id, entityType: 'system_job_run', after: { pendingAtStart: 2 } });
    // Nothing was posted by the click itself.
    const status = await openingBalancesStatus(t.db, md.actor);
    expect(status).toMatchObject({ pending: 2, run: { id: run.id, status: 'QUEUED', posted: 0, failed: 0, requestedByName: expect.any(String) } });
  });

  it('request with nothing to post is refused (no run, no audit)', async () => {
    const before = (await runs()).length;
    await expect(requestOpeningBalancesRun(t.db, md.actor)).rejects.toBeInstanceOf(ConflictError);
    expect(await runs()).toHaveLength(before);
  });

  it('the job posts every loan in its own transaction, records progress, and writes the totals audit (as the MD who started it) last', async () => {
    const a = await mkLoan();
    const bad = await mkLoan(badConcernId);
    const c = await mkLoan();
    const { runId } = await requestOpeningBalancesRun(t.db, md.actor);
    // A time budget of 0: one loan per tick, each committed, the run handed back with its place kept.
    expect(await runOpeningBalancesJob(t.db, { budgetMs: 0 })).toMatchObject({ runId, done: false });
    expect(await postingsOf([a, bad, c])).toEqual({ [a]: 1, [bad]: 0, [c]: 0 });
    let [row] = await t.db.select().from(systemJobRuns).where(eq(systemJobRuns.id, runId));
    expect(row!.info).toMatchObject({ status: 'QUEUED', posted: 1, failed: 0 });
    expect(await runOpeningBalancesJob(t.db, { budgetMs: 0 })).toMatchObject({ runId, done: false });
    [row] = await t.db.select().from(systemJobRuns).where(eq(systemJobRuns.id, runId));
    expect(row!.info).toMatchObject({ status: 'QUEUED', posted: 1, failed: 1 });
    // The failed loan is not tried again in the same run (the run's place moved past it).
    expect(await runOpeningBalancesJob(t.db)).toMatchObject({ runId, done: true });
    expect(await postingsOf([a, bad, c])).toEqual({ [a]: 1, [bad]: 0, [c]: 1 });
    [row] = await t.db.select().from(systemJobRuns).where(eq(systemJobRuns.id, runId));
    expect(row).toMatchObject({ ok: false, finishedAt: expect.any(Date), info: expect.objectContaining({ status: 'DONE', posted: 2, skipped: 0, failed: 1 }) });
    const totals = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'ledger.opening_balances_posted'), eq(auditLog.entityId, runId)));
    expect(totals).toHaveLength(1);
    expect(totals[0]).toMatchObject({ actorStaffId: md.id, after: { posted: 2, skipped: 0, failed: 1 } });
    // The per-loan audits came before the totals.
    const perLoan = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'ledger.opening_balance_posted'), inArray(auditLog.entityId, [a, c])));
    expect(perLoan.every((p) => p.seq < totals[0]!.seq)).toBe(true);
    // Nothing open: the next tick does nothing.
    expect(await runOpeningBalancesJob(t.db)).toBeNull();
    expect(await openingBalancesStatus(t.db, md.actor)).toMatchObject({ pending: 1, run: { id: runId, status: 'DONE', posted: 2, failed: 1 } });
  });

  it('two workers at once: one takes the run, the other leaves it; each loan is posted once', async () => {
    const ids = [await mkLoan(), await mkLoan(), await mkLoan()];
    const { runId } = await requestOpeningBalancesRun(t.db, md.actor);
    const [r1, r2] = await Promise.all([runOpeningBalancesJob(t.db), runOpeningBalancesJob(t.db)]);
    expect([r1, r2].filter((r) => r?.done)).toHaveLength(1);
    expect([r1, r2].filter((r) => r === null)).toHaveLength(1);
    expect(Object.values(await postingsOf(ids))).toEqual([1, 1, 1]);
    const totals = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'ledger.opening_balances_posted'), eq(auditLog.entityId, runId)));
    expect(totals).toHaveLength(1);
  });

  it('a run whose worker stopped (no heartbeat for the stale time) is taken over and finished', async () => {
    const ids = [await mkLoan(), await mkLoan()];
    const { runId } = await requestOpeningBalancesRun(t.db, md.actor);
    await t.db.execute(sql`UPDATE system_job_runs SET info = info || jsonb_build_object('status', 'RUNNING', 'claimToken', 'dead',
      'heartbeatAt', now() - interval '1 hour') WHERE id = ${runId}`);
    expect(await runOpeningBalancesJob(t.db, { staleMs: 60 * 60 * 1000 * 2 })).toBeNull(); // still fresh enough
    expect(await runOpeningBalancesJob(t.db, { staleMs: 60_000 })).toMatchObject({ runId, done: true });
    expect(Object.values(await postingsOf(ids))).toEqual([1, 1]);
  });

  it('a starter who is no longer allowed to post: the run stops, nothing is posted, the stop is audited', async () => {
    const id = await mkLoan();
    const gone = await makeStaff(t.db, { roles: ['MD'] });
    const { runId } = await requestOpeningBalancesRun(t.db, gone.actor);
    await t.db.update(staff).set({ active: false }).where(eq(staff.id, gone.id));
    expect(await runOpeningBalancesJob(t.db)).toMatchObject({ runId, done: true });
    expect(await postingsOf([id])).toEqual({ [id]: 0 });
    const [row] = await t.db.select().from(systemJobRuns).where(eq(systemJobRuns.id, runId));
    expect(row).toMatchObject({ ok: false, info: expect.objectContaining({ status: 'STOPPED', stopReason: 'STARTER_NOT_ALLOWED' }) });
    const totals = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'ledger.opening_balances_posted'), eq(auditLog.entityId, runId)));
    expect(totals[0]).toMatchObject({ actorStaffId: gone.id, after: { posted: 0, skipped: 0, failed: 0, stopReason: 'STARTER_NOT_ALLOWED' } });
  });
});
