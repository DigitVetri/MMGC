// Stage 8 · C — the daily close per branch (PDF §13.2: "At the end of every day the system prepares the close and shows
// only what does not match … The Accounts Head and the OH sign the close. A closed day is locked; any change to it needs
// MD approval and is recorded").
//   prepare  → checks: each cash account of the branch (books vs the blind count), payouts prepared and not yet checked,
//              suspense not cleared. Re-run whenever something changes; a signed day is never re-prepared.
//   count    → notes and coins entered before the books' figure is shown (the figure is withheld until a count exists);
//              a different person witnesses it.
//   explain  → a difference needs a note (and when it should clear) before signing.
//   sign     → the Accounts Head first, then the OH (a different person — DB). Locked: the DB refuses any posting dated on
//              or before the day for that branch.
//   reopen   → an MD, with a reason; the day accepts postings again until it is re-prepared and re-signed.
import { z } from 'zod';
import { and, cashCounts, dayCloseExplanations, dayCloses, desc, eq, sql, type DbOrTx } from '@mmgc/db';
import { denominationTotal, denominationsSchema, formatINR, type CloseCheck, type DayCloseStatus } from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, can, assertDifferentPeople, completeActionItemsByDedupeKey, createActionItem, getSetting, isAccountsHead,
  parseInput, recordAudit, type Actor,
} from '@mmgc/platform';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

interface CashRow { id: string; name: string; book: string }
interface CountRow { account_id: string; total: string; witnessed: boolean }

/** Work out every check for a branch and day (nothing is written). */
export async function computeCloseChecks(db: DbOrTx, branchId: string, businessDate: string, closeId: string | null): Promise<CloseCheck[]> {
  const checks: CloseCheck[] = [];
  const cash = (await db.execute(sql`
    SELECT a.id, a.name, coalesce((SELECT sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END) FROM ledger_entries e
      JOIN ledger_transactions t ON t.id = e.transaction_id WHERE e.account_id = a.id AND t.business_date <= ${businessDate}), 0)::text AS book
    FROM ledger_accounts a WHERE a.kind = 'CASH' AND a.branch_id = ${branchId} AND a.active ORDER BY a.code`)).rows as unknown as CashRow[];
  const counts = closeId === null ? [] : (await db.execute(sql`
    SELECT DISTINCT ON (account_id) account_id, total_paise::text AS total, witness_by IS NOT NULL AS witnessed
    FROM cash_counts WHERE close_id = ${closeId} ORDER BY account_id, created_at DESC`)).rows as unknown as CountRow[];
  for (const a of cash) {
    const c = counts.find((x) => x.account_id === a.id);
    const book = BigInt(a.book);
    if (!c) {
      checks.push({ code: `CASH:${a.id}`, kind: 'CASH', label: a.name, state: 'PENDING', bookPaise: book.toString(), foundPaise: null, differencePaise: null, detail: 'notCounted' });
      continue;
    }
    const diff = BigInt(c.total) - book;
    checks.push({
      code: `CASH:${a.id}`, kind: 'CASH', label: a.name, state: !c.witnessed ? 'PENDING' : diff === 0n ? 'OK' : 'DIFFERENCE',
      bookPaise: book.toString(), foundPaise: c.total, differencePaise: diff.toString(), detail: c.witnessed ? null : 'notWitnessed',
    });
  }
  const [w] = (await db.execute(sql`SELECT count(*)::int AS n, coalesce(sum(amount_paise), 0)::text AS amt FROM payouts
    WHERE branch_id = ${branchId} AND status = 'PREPARED' AND created_at < (${businessDate}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`)).rows as { n: number; amt: string }[];
  checks.push({
    code: 'PAYOUTS_WAITING', kind: 'PAYOUTS_WAITING', label: 'Payouts prepared, not yet checked', state: w!.n === 0 ? 'OK' : 'DIFFERENCE',
    bookPaise: null, foundPaise: w!.amt, differencePaise: null, detail: w!.n === 0 ? null : String(w!.n),
  });
  const [s] = (await db.execute(sql`SELECT coalesce(sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END), 0)::text AS bal
    FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id JOIN ledger_accounts a ON a.id = e.account_id
    WHERE a.kind = 'SUSPENSE' AND t.branch_id = ${branchId} AND t.business_date <= ${businessDate}`)).rows as { bal: string }[];
  checks.push({
    code: 'SUSPENSE', kind: 'SUSPENSE', label: 'Suspense not cleared', state: BigInt(s!.bal) === 0n ? 'OK' : 'DIFFERENCE',
    bookPaise: s!.bal, foundPaise: null, differencePaise: null, detail: null,
  });
  return checks;
}

async function lockBranchDay(tx: DbOrTx, branchId: string, businessDate: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`day-close:${branchId}:${businessDate}`}, 0))`);
}

async function upsertPrepared(tx: DbOrTx, actorId: string | null, branchId: string, businessDate: string) {
  await lockBranchDay(tx, branchId, businessDate);
  const [cur] = await tx.select().from(dayCloses).where(and(eq(dayCloses.branchId, branchId), eq(dayCloses.businessDate, businessDate))).for('update');
  if (cur && (cur.status === 'ACCOUNTS_SIGNED' || cur.status === 'LOCKED')) return cur;
  const checks = await computeCloseChecks(tx, branchId, businessDate, cur?.id ?? null);
  if (!cur) {
    const [row] = await tx.insert(dayCloses).values({ branchId, businessDate, checks, preparedBy: actorId }).returning();
    return row!;
  }
  const [row] = await tx.update(dayCloses).set({
    status: 'PREPARED', checks, preparedBy: actorId, preparedAt: new Date(), version: cur.version + 1,
    ...(cur.status === 'REOPENED' ? { accountsSignedBy: null, accountsSignedAt: null, ohSignedBy: null, ohSignedAt: null } : {}),
  }).where(eq(dayCloses.id, cur.id)).returning();
  return row!;
}

/** close.count — prepare (or refresh) the close of a branch for a day. A signed day is returned unchanged. */
export async function prepareDayClose(db: DbOrTx, actor: Actor, input: { branchId: string; businessDate: string }) {
  assertCan(actor, 'close.count');
  const v = parseInput(z.object({ branchId: uuid, businessDate: isoDate }), input);
  return db.transaction(async (tx) => upsertPrepared(tx, actor.staffId, v.branchId, v.businessDate));
}

/** The 18:00 job: prepare today's close for every active branch (a signed day is left alone). */
export async function runDayClosePrepare(db: DbOrTx, businessDate: string): Promise<{ prepared: number }> {
  const branches = (await db.execute(sql`SELECT id FROM branches WHERE active`)).rows as { id: string }[];
  for (const b of branches) await db.transaction(async (tx) => upsertPrepared(tx, null, b.id, businessDate));
  return { prepared: branches.length };
}

async function openClose(tx: DbOrTx, closeId: string) {
  const [c] = await tx.select().from(dayCloses).where(eq(dayCloses.id, closeId)).for('update');
  if (!c) throw new NotFoundError('This day close was not found.');
  return c;
}

/** close.count — a blind count of one cash account (notes and coins). The books' figure is shown only after it is saved. */
export async function recordCashCount(db: DbOrTx, actor: Actor, input: { closeId: string; accountId: string; denominations: unknown }) {
  assertCan(actor, 'close.count');
  const v = parseInput(z.object({ closeId: uuid, accountId: uuid, denominations: denominationsSchema }), input);
  return db.transaction(async (tx) => {
    const c = await openClose(tx, v.closeId);
    if (c.status !== 'PREPARED') throw new ConflictError('This day is signed. An MD must reopen it before cash is counted again.');
    const [acc] = (await tx.execute(sql`SELECT 1 FROM ledger_accounts WHERE id = ${v.accountId} AND kind = 'CASH' AND branch_id = ${c.branchId}`)).rows;
    if (!acc) throw new ValidationError('This is not a cash account of the branch.');
    const total = denominationTotal(v.denominations);
    const [row] = await tx.insert(cashCounts).values({ closeId: c.id, accountId: v.accountId, denominations: v.denominations, totalPaise: total, countedBy: actor.staffId }).returning();
    await upsertPrepared(tx, actor.staffId, c.branchId, c.businessDate);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'close.cash_counted', entityType: 'day_close', entityId: c.id, after: { accountId: v.accountId, totalPaise: total.toString() }, ip: actor.ip });
    return { countId: row!.id, totalPaise: total };
  });
}

/** close.count — a different person witnesses a count (on their own login). */
export async function witnessCashCount(db: DbOrTx, actor: Actor, input: { countId: string }) {
  assertCan(actor, 'close.count');
  const v = parseInput(z.object({ countId: uuid }), input);
  return db.transaction(async (tx) => {
    const [n] = await tx.select().from(cashCounts).where(eq(cashCounts.id, v.countId)).for('update');
    if (!n) throw new NotFoundError('This count was not found.');
    if (n.witnessBy) throw new ConflictError('This count is already witnessed.');
    assertDifferentPeople(n.countedBy, actor.staffId, 'counting and witnessing the cash');
    const c = await openClose(tx, n.closeId);
    if (c.status !== 'PREPARED') throw new ConflictError('This day is signed.');
    const [latest] = await tx.select({ id: cashCounts.id }).from(cashCounts).where(and(eq(cashCounts.closeId, n.closeId), eq(cashCounts.accountId, n.accountId))).orderBy(desc(cashCounts.createdAt)).limit(1);
    if (latest!.id !== n.id) throw new ConflictError('A newer count of this cash exists; witness that one.');
    await tx.update(cashCounts).set({ witnessBy: actor.staffId, witnessedAt: new Date() }).where(eq(cashCounts.id, n.id));
    await upsertPrepared(tx, actor.staffId, c.branchId, c.businessDate);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'close.cash_witnessed', entityType: 'day_close', entityId: c.id, after: { countId: n.id }, ip: actor.ip });
  });
}

/** close.count / close.sign — explain a difference before signing. */
export async function explainCloseDifference(db: DbOrTx, actor: Actor, input: { closeId: string; code: string; note: string; clearsBy?: string | null }) {
  if (!can(actor, 'close.sign')) assertCan(actor, 'close.count');
  const v = parseInput(z.object({ closeId: uuid, code: z.string().min(1).max(80), note: z.string().trim().min(3).max(1000), clearsBy: isoDate.nullish() }), input);
  return db.transaction(async (tx) => {
    const c = await openClose(tx, v.closeId);
    if (c.status !== 'PREPARED') throw new ConflictError('This day is signed.');
    if (!(c.checks as CloseCheck[]).some((k) => k.code === v.code)) throw new ValidationError('This check is not on the day.');
    await tx.insert(dayCloseExplanations).values({ closeId: c.id, code: v.code, note: v.note, clearsBy: v.clearsBy ?? null, explainedBy: actor.staffId });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'close.explained', entityType: 'day_close', entityId: c.id, after: { code: v.code, note: v.note }, ip: actor.ip });
  });
}

/** Why the day cannot be signed yet (empty = it can). */
async function signBlockers(tx: DbOrTx, closeId: string, checks: CloseCheck[]): Promise<string[]> {
  const explained = new Set(((await tx.execute(sql`SELECT DISTINCT code FROM day_close_explanations WHERE close_id = ${closeId}`)).rows as { code: string }[]).map((r) => r.code));
  const out: string[] = [];
  const diff = await getSetting(tx, 'cash.differences');
  for (const k of checks) {
    if (k.state === 'BLOCKING') out.push(`${k.label}: this cannot be signed until it matches.`);
    else if (k.state === 'PENDING') out.push(`${k.label}: ${k.detail === 'notWitnessed' ? 'the count is not witnessed yet' : 'not counted yet'}.`);
    else if (k.state === 'DIFFERENCE') {
      if (!explained.has(k.code)) out.push(`${k.label}: explain the difference first.`);
      if (k.kind === 'CASH') {
        const d = BigInt(k.differencePaise ?? '0'); const abs = d < 0n ? -d : d;
        if (!diff) out.push('An MD must set up to what amount a counted cash difference may be accepted with an explanation, in Settings.');
        else if (abs > BigInt(diff.acceptUpToPaise)) out.push(`${k.label}: the difference of ${formatINR(abs)} is above ${formatINR(BigInt(diff.acceptUpToPaise))}; recount or deal with it before signing.`);
      }
    }
  }
  return [...new Set(out)];
}

/** close.sign — the Accounts Head signs first, then the OH (a different person). The OH's signature locks the day. */
export async function signDayClose(db: DbOrTx, actor: Actor, input: { closeId: string }) {
  assertCan(actor, 'close.sign');
  const v = parseInput(z.object({ closeId: uuid }), input);
  return db.transaction(async (tx) => {
    const first = await openClose(tx, v.closeId);
    if (first.status === 'PREPARED') {
      if (!(await isAccountsHead(tx, actor.staffId))) throw new ValidationError('The Accounts Head signs the day first.');
      const c = await upsertPrepared(tx, actor.staffId, first.branchId, first.businessDate); // fresh checks, under the lock
      const blockers = await signBlockers(tx, c.id, c.checks as CloseCheck[]);
      if (blockers.length) throw new ValidationError(`The day cannot be signed yet: ${blockers.join(' ')}`);
      await tx.update(dayCloses).set({ status: 'ACCOUNTS_SIGNED', accountsSignedBy: actor.staffId, accountsSignedAt: new Date() }).where(eq(dayCloses.id, c.id));
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'close.accounts_signed', entityType: 'day_close', entityId: c.id, after: { businessDate: c.businessDate }, ip: actor.ip });
      return { status: 'ACCOUNTS_SIGNED' as DayCloseStatus };
    }
    if (first.status === 'ACCOUNTS_SIGNED') {
      if (!actor.roles.includes('OH')) throw new ValidationError('The OH signs after the Accounts Head.');
      assertDifferentPeople(first.accountsSignedBy, actor.staffId, 'the two signatures on the day close');
      await tx.update(dayCloses).set({ status: 'LOCKED', ohSignedBy: actor.staffId, ohSignedAt: new Date() }).where(eq(dayCloses.id, first.id));
      await completeActionItemsByDedupeKey(tx, `close.reopened:${first.id}`);
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'close.locked', entityType: 'day_close', entityId: first.id, after: { businessDate: first.businessDate }, ip: actor.ip });
      return { status: 'LOCKED' as DayCloseStatus };
    }
    throw new ConflictError(first.status === 'LOCKED' ? 'This day is already closed.' : 'Prepare the day again before signing.');
  });
}

/** close.reopen — an MD reopens a locked day with a reason; Accounts are asked to correct and re-sign it. */
export async function reopenDayClose(db: DbOrTx, actor: Actor, input: { closeId: string; reason: string }) {
  assertCan(actor, 'close.reopen');
  const v = parseInput(z.object({ closeId: uuid, reason: z.string().trim().min(3).max(1000) }), input);
  return db.transaction(async (tx) => {
    const c = await openClose(tx, v.closeId);
    if (c.status !== 'LOCKED') throw new ConflictError('Only a closed day can be reopened.');
    await tx.update(dayCloses).set({ status: 'REOPENED', reopenedBy: actor.staffId, reopenedAt: new Date(), reopenReason: v.reason }).where(eq(dayCloses.id, c.id));
    await createActionItem(tx, {
      kind: 'close.reopened', assigneeRole: 'ACCOUNTS', branchId: c.branchId, entityType: 'day_close', entityId: c.id, href: `/accounts/close/${c.id}`,
      params: { date: c.businessDate }, dedupeKey: `close.reopened:${c.id}`,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'close.reopened', entityType: 'day_close', entityId: c.id, after: { reason: v.reason }, ip: actor.ip });
  });
}

export interface DayCloseRow { id: string; branch_id: string; branch_name: string; business_date: string; status: DayCloseStatus; version: number }

/** close.view — the latest closes per branch (newest first). */
export async function listDayCloses(db: DbOrTx, actor: Actor, limit = 60): Promise<DayCloseRow[]> {
  assertCan(actor, 'close.view');
  return (await db.execute(sql`SELECT c.id, c.branch_id, b.name AS branch_name, c.business_date::text, c.status, c.version
    FROM day_closes c JOIN branches b ON b.id = c.branch_id ORDER BY c.business_date DESC, b.name LIMIT ${limit}`)).rows as unknown as DayCloseRow[];
}

/** close.view — one day: checks (a cash account's books figure is withheld until it is counted), counts, explanations, what blocks signing. */
export async function dayCloseDetail(db: DbOrTx, actor: Actor, closeId: string) {
  assertCan(actor, 'close.view');
  const [c] = await db.select().from(dayCloses).where(eq(dayCloses.id, closeId));
  if (!c) throw new NotFoundError('This day close was not found.');
  const checks = (c.checks as CloseCheck[]).map((k) => (k.kind === 'CASH' && k.foundPaise === null ? { ...k, bookPaise: null } : k));
  const counts = (await db.execute(sql`SELECT n.id, n.account_id, n.total_paise::text AS total, n.counted_by, cs.name AS counter, ws.name AS witness, n.created_at
    FROM cash_counts n JOIN staff cs ON cs.id = n.counted_by LEFT JOIN staff ws ON ws.id = n.witness_by WHERE n.close_id = ${closeId} ORDER BY n.created_at DESC`)).rows as {
    id: string; account_id: string; total: string; counted_by: string; counter: string; witness: string | null; created_at: string;
  }[];
  const explanations = (await db.execute(sql`SELECT x.code, x.note, x.clears_by::text AS clears_by, s.name AS by FROM day_close_explanations x JOIN staff s ON s.id = x.explained_by
    WHERE x.close_id = ${closeId} ORDER BY x.created_at`)).rows as { code: string; note: string; clears_by: string | null; by: string }[];
  const [b] = (await db.execute(sql`SELECT name FROM branches WHERE id = ${c.branchId}`)).rows as { name: string }[];
  const blockers = c.status === 'PREPARED' ? await signBlockers(db, c.id, c.checks as CloseCheck[]) : [];
  return { close: c, branchName: b?.name ?? '', checks, counts, explanations, blockers };
}
