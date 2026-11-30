// Owner: 3a track D. Imported loans' opening balances in bulk ("Post opening balances").
// I-3: the MD's click only queues a run (a system_job_runs row, in the action's short keyed transaction). The worker job
// then posts each loan in its own short transaction (postLoanOpeningBalance: per-loan advisory lock, posting, audit),
// saves its progress on the run row after every loan, and writes the totals audit last, in its own transaction. No
// transaction is ever held across the book, so the company-wide audit-chain lock is only held for one loan at a time.
import { randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, isNull, loanEvents, loans, sql, staff, systemJobRuns, type Db, type DbOrTx } from '@mmgc/db';
import { ConflictError, NotFoundError, assertCan, can, getStaff, recordAudit, type Actor } from '@mmgc/platform';
import { postLoanOpeningBalance } from './post';

/** system_job_runs.job of a "Post opening balances" run. */
export const OPENING_BALANCES_RUN_JOB = 'ledger.openingBalances';

export type OpeningRunStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'STOPPED';
export interface OpeningRunTotals { posted: number; skipped: number; failed: number }
/** Where a run is in the book: the last loan it handled, in (created_at, id) order. `at` is Postgres' own text of created_at. */
interface Cursor { at: string; id: string }
/** system_job_runs.info of a run (ids and counts only). */
interface RunInfo extends OpeningRunTotals {
  status: OpeningRunStatus;
  /** The MD who started it: the run posts as them (permission re-checked when the worker picks it up). */
  requestedBy: string;
  pendingAtStart: number;
  cursor: Cursor | null;
  /** Set while a worker holds the run; its progress writes must carry it. */
  claimToken: string | null;
  heartbeatAt: string | null;
  stopReason?: string;
}

// I-2: an opening-balance event is consumed once any posting came from it (reversed or not).
const consumed = sql`EXISTS (SELECT 1 FROM ledger_transactions o
  WHERE o.loan_id = ${loans.id} AND o.source_type = 'loan_event' AND o.source_id = ${loanEvents.id}::text)`;
const pendingWhere = sql`(${loanEvents.principalPaise} + ${loanEvents.interestPaise}) > 0 AND NOT ${consumed}`;
/** Every posting from the event was reversed (a corrected figure is needed; a run never posts the same figures again). */
const reversedWhere = sql`${consumed} AND NOT EXISTS (SELECT 1 FROM ledger_transactions o
  WHERE o.loan_id = ${loans.id} AND o.source_type = 'loan_event' AND o.source_id = ${loanEvents.id}::text
    AND NOT EXISTS (SELECT 1 FROM ledger_transactions r WHERE r.reverses_id = o.id))`;

const openingLoans = (db: DbOrTx) =>
  db.select({ n: count() }).from(loans).innerJoin(loanEvents, and(eq(loanEvents.loanId, loans.id), eq(loanEvents.kind, 'OPENING_BALANCE')));

async function countPending(db: DbOrTx): Promise<number> {
  const [c] = await openingLoans(db).where(pendingWhere);
  return Number(c?.n ?? 0);
}

/** How many imported loans still have an opening balance to post (for the ledger page). ledger.view. */
export async function countPendingOpeningBalances(db: DbOrTx, actor: Actor): Promise<number> {
  assertCan(actor, 'ledger.view');
  return countPending(db);
}

/** I-2: imported loans whose opening-balance posting was reversed — they need a corrected figure, not a re-post. ledger.view. */
export async function countReversedOpeningBalances(db: DbOrTx, actor: Actor): Promise<number> {
  assertCan(actor, 'ledger.view');
  const [c] = await openingLoans(db).where(reversedWhere);
  return Number(c?.n ?? 0);
}

/** The next pending loans after `after`, in (created_at, id) order (a stable order: one import's loans share created_at). */
async function nextPending(db: DbOrTx, after: Cursor | null, limit: number): Promise<Cursor[]> {
  return db
    .select({ id: loans.id, at: sql<string>`${loans.createdAt}::text` })
    .from(loans)
    .innerJoin(loanEvents, and(eq(loanEvents.loanId, loans.id), eq(loanEvents.kind, 'OPENING_BALANCE')))
    .where(and(pendingWhere, after ? sql`(${loans.createdAt}, ${loans.id}) > (${after.at}::timestamptz, ${after.id}::uuid)` : undefined))
    .orderBy(asc(loans.createdAt), asc(loans.id))
    .limit(limit);
}

/** One loan in its own transaction; a failure is logged by id and error name only (no PII) and counted. */
async function postOne(db: Db, actor: Actor, loanId: string): Promise<keyof OpeningRunTotals> {
  try {
    return (await postLoanOpeningBalance(db, actor, loanId)) ? 'posted' : 'skipped';
  } catch (e) {
    console.error('[ledger] opening balance not posted', { loanId, name: e instanceof Error ? e.name : typeof e });
    return 'failed';
  }
}

const BATCH = 200;

/**
 * ledger.openingBalances.post (D-2: MD): posts every pending imported loan now, from the pool (`Db`, never a
 * transaction). Each loan commits in its own short transaction (posting + its audit), in (created_at, id) order; a loan
 * that fails is counted and the run goes on. The totals are audited ('ledger.opening_balances_posted') last, in their
 * own transaction, even when the run stops part-way. skipped = posted by someone else meanwhile.
 * The ledger page queues a run for the worker instead (requestOpeningBalancesRun); this is for scripts and tests.
 * `afterLoan` runs after each loan (tests).
 */
export async function postPendingOpeningBalances(
  db: Db,
  actor: Actor,
  opts: { afterLoan?: (loanId: string, totals: OpeningRunTotals) => Promise<void> } = {},
): Promise<OpeningRunTotals> {
  assertCan(actor, 'ledger.openingBalances.post');
  const totals: OpeningRunTotals = { posted: 0, skipped: 0, failed: 0 };
  try {
    let cursor: Cursor | null = null;
    for (;;) {
      const batch = await nextPending(db, cursor, BATCH);
      if (batch.length === 0) break;
      for (const p of batch) {
        totals[await postOne(db, actor, p.id)]++;
        cursor = p;
        await opts.afterLoan?.(p.id, { ...totals });
      }
    }
  } finally {
    await recordAudit(db, {
      actorStaffId: actor.staffId, action: 'ledger.opening_balances_posted', entityType: 'ledger', entityId: null, after: { ...totals }, ip: actor.ip,
    });
  }
  return totals;
}

/**
 * ledger.openingBalances.post (D-2: MD): queues a "Post opening balances" run for the worker (job
 * 'ledger.opening-balances') and audits who started it ('ledger.opening_balances_requested'). Short: safe inside the
 * keyed action transaction. While a run is open, a second request returns it (alreadyQueued) instead of opening another;
 * with nothing to post it is refused (ConflictError).
 */
export async function requestOpeningBalancesRun(db: DbOrTx, actor: Actor): Promise<{ runId: string; alreadyQueued: boolean }> {
  assertCan(actor, 'ledger.openingBalances.post');
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('ledger.opening:run', 0))`);
    const [open] = await tx
      .select({ id: systemJobRuns.id })
      .from(systemJobRuns)
      .where(and(eq(systemJobRuns.job, OPENING_BALANCES_RUN_JOB), isNull(systemJobRuns.finishedAt)))
      .limit(1);
    if (open) return { runId: open.id, alreadyQueued: true };
    const pendingAtStart = await countPending(tx);
    if (pendingAtStart === 0) throw new ConflictError('Every imported loan’s opening balance is already posted.');
    const info: RunInfo = {
      status: 'QUEUED', requestedBy: actor.staffId, pendingAtStart, posted: 0, skipped: 0, failed: 0, cursor: null, claimToken: null, heartbeatAt: null,
    };
    const [row] = await tx.insert(systemJobRuns).values({ job: OPENING_BALANCES_RUN_JOB, info }).returning({ id: systemJobRuns.id });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'ledger.opening_balances_requested', entityType: 'system_job_run', entityId: row!.id,
      after: { pendingAtStart }, ip: actor.ip,
    });
    return { runId: row!.id, alreadyQueued: false };
  });
}

/** Writes progress (and a heartbeat) while this worker still holds the run; false when it no longer does. */
async function saveRun(db: DbOrTx, runId: string, token: string, patch: Partial<RunInfo>): Promise<boolean> {
  const r = await db.execute(sql`UPDATE system_job_runs SET info = info || ${JSON.stringify(patch)}::jsonb || jsonb_build_object('heartbeatAt', now())
    WHERE id = ${runId} AND finished_at IS NULL AND info->>'claimToken' = ${token} RETURNING id`);
  return r.rows.length > 0;
}

/** Closes the run and writes its totals audit, together, in one short transaction (the audit row last). */
async function finishRun(db: Db, runId: string, token: string, info: RunInfo, totals: OpeningRunTotals, stopReason?: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const status: OpeningRunStatus = stopReason ? 'STOPPED' : 'DONE';
    const ok = !stopReason && totals.failed === 0;
    const patch = JSON.stringify({ ...totals, status, claimToken: null, ...(stopReason ? { stopReason } : {}) });
    const r = await tx.execute(sql`UPDATE system_job_runs SET finished_at = now(), ok = ${ok}, info = info || ${patch}::jsonb
      WHERE id = ${runId} AND finished_at IS NULL AND info->>'claimToken' = ${token} RETURNING id`);
    if (r.rows.length === 0) return false;
    await recordAudit(tx, {
      actorStaffId: info.requestedBy, action: 'ledger.opening_balances_posted', entityType: 'system_job_run', entityId: runId,
      after: { ...totals, ...(stopReason ? { stopReason } : {}) }, ip: null,
    });
    return true;
  });
}

/** The starter as an actor (worker side: no IP), or null when they are gone, inactive or no longer allowed to post. */
async function starterActor(db: DbOrTx, staffId: string): Promise<Actor | null> {
  try {
    const s = await getStaff(db, staffId);
    const actor: Actor = { staffId: s.id, roles: s.roles, branchId: s.branchId, ip: null };
    return s.active && can(actor, 'ledger.openingBalances.post') ? actor : null;
  } catch (e) {
    if (e instanceof NotFoundError) return null;
    throw e;
  }
}

export interface OpeningRunTickResult extends OpeningRunTotals { runId: string; done: boolean }

/**
 * The worker job ('ledger.opening-balances', every minute): takes the oldest open run (a run another worker holds is
 * left alone until its heartbeat is older than `staleMs`, then taken over), posts its pending loans one by one from
 * where it stopped, saving progress after each, for at most `budgetMs`; then hands the run back (status QUEUED) for
 * the next tick, or, when no pending loan is left, closes it with the totals audit. Returns null when there is no run
 * to work on. A loan that failed is not tried again in the same run (the cursor moves past it); the next run tries it.
 */
export async function runOpeningBalancesJob(
  db: Db,
  opts: { budgetMs?: number; staleMs?: number } = {},
): Promise<OpeningRunTickResult | null> {
  const budgetMs = opts.budgetMs ?? 50_000;
  const staleSecs = (opts.staleMs ?? 5 * 60_000) / 1000;
  const token = randomUUID();
  const claimed = await db.transaction(async (tx) => {
    const [r] = await tx
      .select({
        id: systemJobRuns.id, info: systemJobRuns.info,
        busy: sql<boolean>`coalesce(${systemJobRuns.info}->>'status' = 'RUNNING'
          AND (${systemJobRuns.info}->>'heartbeatAt')::timestamptz > now() - make_interval(secs => ${staleSecs}), false)`,
      })
      .from(systemJobRuns)
      .where(and(eq(systemJobRuns.job, OPENING_BALANCES_RUN_JOB), isNull(systemJobRuns.finishedAt)))
      .orderBy(asc(systemJobRuns.startedAt), asc(systemJobRuns.id))
      .limit(1)
      .for('update', { skipLocked: true });
    // Held by a live worker: leave it. Otherwise (QUEUED, or a stale holder) take it; a stale holder's writes now miss.
    if (!r || r.busy) return null;
    await tx.execute(sql`UPDATE system_job_runs SET info = info || jsonb_build_object('status', 'RUNNING', 'claimToken', ${token}::text,
      'heartbeatAt', now()) WHERE id = ${r.id}`);
    return { id: r.id, info: r.info as RunInfo };
  });
  if (!claimed) return null;
  const { id: runId, info } = claimed;
  const totals: OpeningRunTotals = { posted: info.posted, skipped: info.skipped, failed: info.failed };
  const result = (done: boolean): OpeningRunTickResult => ({ runId, done, ...totals });

  const actor = await starterActor(db, info.requestedBy);
  if (!actor) return result(await finishRun(db, runId, token, info, totals, 'STARTER_NOT_ALLOWED'));
  const started = Date.now();
  let cursor = info.cursor;
  for (;;) {
    const batch = await nextPending(db, cursor, BATCH);
    if (batch.length === 0) break;
    for (const p of batch) {
      totals[await postOne(db, actor, p.id)]++;
      cursor = p;
      const outOfTime = Date.now() - started >= budgetMs;
      const patch: Partial<RunInfo> = outOfTime ? { ...totals, cursor, status: 'QUEUED', claimToken: null } : { ...totals, cursor };
      // Lost the run (taken over as stale): stop here; the new holder goes on from the saved place.
      if (!(await saveRun(db, runId, token, patch))) return result(false);
      if (outOfTime) return result(false);
    }
  }
  // false = the run was taken over meanwhile (stale heartbeat); the new holder closes it.
  return result(await finishRun(db, runId, token, info, totals));
}

export interface OpeningRunView extends OpeningRunTotals {
  id: string;
  status: OpeningRunStatus;
  startedAt: Date;
  finishedAt: Date | null;
  requestedByName: string | null;
  pendingAtStart: number;
  stopReason: string | null;
}

/** For the ledger page (ledger.view): loans still to post, reversed ones needing a corrected figure, and the latest run. */
export async function openingBalancesStatus(db: DbOrTx, actor: Actor): Promise<{ pending: number; reversed: number; run: OpeningRunView | null }> {
  const pending = await countPendingOpeningBalances(db, actor);
  const reversed = await countReversedOpeningBalances(db, actor);
  const [r] = await db
    .select({ id: systemJobRuns.id, startedAt: systemJobRuns.startedAt, finishedAt: systemJobRuns.finishedAt, info: systemJobRuns.info, name: staff.name })
    .from(systemJobRuns)
    .leftJoin(staff, sql`${staff.id}::text = ${systemJobRuns.info}->>'requestedBy'`)
    .where(eq(systemJobRuns.job, OPENING_BALANCES_RUN_JOB))
    .orderBy(desc(systemJobRuns.startedAt), desc(systemJobRuns.id))
    .limit(1);
  if (!r) return { pending, reversed, run: null };
  const info = r.info as RunInfo;
  return {
    pending,
    reversed,
    run: {
      id: r.id, status: info.status, startedAt: r.startedAt, finishedAt: r.finishedAt, requestedByName: r.name, pendingAtStart: info.pendingAtStart,
      posted: info.posted, skipped: info.skipped, failed: info.failed, stopReason: info.stopReason ?? null,
    },
  };
}
