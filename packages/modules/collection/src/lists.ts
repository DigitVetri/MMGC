// Stage 6 · B — the collector's morning list (PDF §10.1 step 5). Each customer has one collector (all their loans together,
// DV 6.090; append-only history) or is in the pool. Each morning the build puts on a list every customer with a loan past
// its due date + grace + collection.list.joinAfterDueDays (EMI: emiJoinAfterDays after the instalment, DV 6.042) or an open
// band task; scores them by amount, days overdue and LTV (DV 6.094/6.095); yesterday's undone ones come first, flagged to
// the collection head (DV 6.105); past a collector's cap the rest go to the pool (DV 6.096).
import { z } from 'zod';
import {
  and, asc, desc, eq, inArray, isNull, ne, sql, collectionAssignments, collectionListItems, collectionListRuns, customerPhones, customers, loans,
  riskBandTasks, staff, type DbOrTx, type Tx,
} from '@mmgc/db';
import { UNREACHED_OUTCOMES, addDays, riskScores, todayIST, type ListReason } from '@mmgc/domain';
import { listSignals } from './followups';
import { collectionFacts } from '@mmgc/lending';
import {
  ForbiddenError, ValidationError, assertCan, can, createActionItem, getSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';

// ---------------------------------------------------------------- who collects

/** The customer's current collector (null = the pool). */
export async function currentCollector(db: DbOrTx, customerId: string): Promise<string | null> {
  const [r] = await db.select({ c: collectionAssignments.collectorStaffId }).from(collectionAssignments)
    .where(eq(collectionAssignments.customerId, customerId)).orderBy(desc(collectionAssignments.createdAt), desc(collectionAssignments.id)).limit(1);
  return r?.c ?? null;
}

/** Current collector of many customers at once. */
export async function currentCollectors(db: DbOrTx, customerIds: readonly string[]): Promise<Map<string, string | null>> {
  if (customerIds.length === 0) return new Map();
  const rows = (await db.execute(sql`
    SELECT DISTINCT ON (customer_id) customer_id, collector_staff_id FROM collection_assignments
     WHERE customer_id IN (${sql.join(customerIds.map((id) => sql`${id}::uuid`), sql`, `)})
     ORDER BY customer_id, created_at DESC, id DESC`)).rows as { customer_id: string; collector_staff_id: string | null }[];
  return new Map(rows.map((r) => [r.customer_id, r.collector_staff_id]));
}

/** The collection department head flag (spec §6: they see and assign like an OH). */
export async function isCollectionHead(db: DbOrTx, staffId: string): Promise<boolean> {
  const [r] = await db.select({ id: staff.id }).from(staff).where(and(eq(staff.id, staffId), eq(staff.department, 'COLLECTION'), eq(staff.isDepartmentHead, true), eq(staff.active, true)));
  return Boolean(r);
}

async function canManage(db: DbOrTx, actor: Actor, perm: 'collection.view.all' | 'collection.assign'): Promise<boolean> {
  return can(actor, perm) || (actor.roles.includes('COLLECTION') && (await isCollectionHead(db, actor.staffId)));
}

/** The active staff who can hold a list (role COLLECTION). */
export async function listCollectors(db: DbOrTx, actor: Actor): Promise<{ id: string; name: string; branchId: string | null }[]> {
  if (!(await canManage(db, actor, 'collection.view.all'))) throw new ForbiddenError('You cannot see the collectors.');
  return allCollectors(db);
}

/** Internal (no permission check): the active staff with the COLLECTION role. */
export async function allCollectors(db: DbOrTx): Promise<{ id: string; name: string; branchId: string | null }[]> {
  const rows = (await db.execute(sql`
    SELECT s.id, s.name, s.branch_id FROM staff s WHERE s.active AND EXISTS (SELECT 1 FROM staff_roles r WHERE r.staff_id = s.id AND r.role = 'COLLECTION') ORDER BY s.name`)).rows as { id: string; name: string; branch_id: string | null }[];
  return rows.map((r) => ({ id: r.id, name: r.name, branchId: r.branch_id }));
}

const assignSchema = z.object({
  customerIds: z.array(z.string().uuid()).min(1, 'Choose at least one customer').max(500),
  collectorStaffId: z.string().uuid().nullable(),
  reason: z.string().trim().max(300).optional(),
}).strict();

/** collection.assign (OH, the collection head): move customers to a collector, or to the pool (null). Audited. */
export async function assignCustomers(db: DbOrTx, actor: Actor, input: unknown): Promise<{ moved: number }> {
  if (!(await canManage(db, actor, 'collection.assign'))) throw new ForbiddenError('You cannot move customers between collectors.');
  const data = parseInput(assignSchema, input);
  if (data.collectorStaffId) {
    const [c] = (await db.execute(sql`SELECT 1 FROM staff s WHERE s.id = ${data.collectorStaffId} AND s.active AND EXISTS (SELECT 1 FROM staff_roles r WHERE r.staff_id = s.id AND r.role = 'COLLECTION')`)).rows;
    if (!c) throw new ValidationError('Choose an active collector.', { collectorStaffId: 'Choose an active collector' });
  }
  return db.transaction(async (tx) => {
    const current = await currentCollectors(tx, data.customerIds);
    let moved = 0;
    for (const customerId of new Set(data.customerIds)) {
      if ((current.get(customerId) ?? null) === data.collectorStaffId) continue;
      await tx.insert(collectionAssignments).values({ customerId, collectorStaffId: data.collectorStaffId, assignedBy: actor.staffId, reason: data.reason ?? null });
      moved++;
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'collection.assigned', entityType: 'collector', entityId: data.collectorStaffId ?? undefined,
      after: { customerIds: data.customerIds, collectorStaffId: data.collectorStaffId, moved }, reason: data.reason ?? null, ip: actor.ip,
    });
    return { moved };
  });
}

// ---------------------------------------------------------------- the morning build

interface Candidate {
  customerId: string; branchId: string; loanIds: string[]; duePaise: bigint; daysOverdue: number; ltvBps: number | null; band: number | null;
  reason: ListReason; carried: boolean; visitDue: boolean;
}

/** C: which reason names the row (the most pressing first). */
const PRIORITY: Record<ListReason, number> = { BROKEN: 5, PROMISE: 4, CALL_BACK: 3, OVERDUE: 2, BAND: 1, DUE: 0 };

/**
 * Worker (DV 6.092, by collection.list.readyBy): builds today's list once (collection_list_runs). Loans the engine cannot
 * read are left out (they are on their own 3b alerts).
 */
export async function buildMorningList(db: DbOrTx, now = new Date()): Promise<{ built: boolean; items: number; carried: number }> {
  const today = todayIST(now);
  const [done] = await db.select().from(collectionListRuns).where(eq(collectionListRuns.businessDate, today));
  if (done) return { built: false, items: done.itemCount, carried: 0 };
  const cfg = await getSetting(db, 'collection.list');

  // 1. Loans past due + grace + join days.
  const live = await db.select({ id: loans.id, type: loans.type, customerId: loans.customerId, branchId: customers.branchId })
    .from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).where(ne(loans.status, 'CLOSED')).orderBy(asc(loans.id));
  const byCustomer = new Map<string, Candidate>();
  const add = (c: { customerId: string; branchId: string }, loanId: string, reason: ListReason, due: bigint, days: number) => {
    const x = byCustomer.get(c.customerId) ?? { customerId: c.customerId, branchId: c.branchId, loanIds: [], duePaise: 0n, daysOverdue: 0, ltvBps: null, band: null, reason, carried: false, visitDue: false };
    if (!x.loanIds.includes(loanId)) x.loanIds.push(loanId);
    x.duePaise += due;
    x.daysOverdue = Math.max(x.daysOverdue, days);
    if (PRIORITY[reason] > PRIORITY[x.reason]) x.reason = reason;
    byCustomer.set(c.customerId, x);
  };
  for (const l of live) {
    let f;
    try {
      f = await collectionFacts(db, l.id, today);
    } catch {
      continue;
    }
    if (!f.oldestUnpaidDueDate || f.duePaise <= 0n) continue;
    const joinAt = l.type === 'GOLD' ? f.graceDays + cfg.joinAfterDueDays : cfg.emiJoinAfterDays;
    if (f.daysOverdue >= joinAt) add(l, l.id, 'OVERDUE', f.duePaise, f.daysOverdue);
  }
  // 2. Customers with an open band task (DV 6.016: the collection team calls them).
  const tasks = await db.select({ customerId: riskBandTasks.customerId, branchId: riskBandTasks.branchId, loanId: riskBandTasks.loanId })
    .from(riskBandTasks).where(isNull(riskBandTasks.closedAt));
  for (const t of tasks) {
    const loanIds = t.loanId ? [t.loanId] : live.filter((l) => l.customerId === t.customerId && l.type === 'GOLD').map((l) => l.id);
    for (const id of loanIds) add(t, id, 'BAND', 0n, 0);
  }
  // 2b. C: a promise due today, a broken promise not yet followed up, a call-back due (DV 6.064, 6.130, 6.101).
  const pcfg = await getSetting(db, 'collection.promises');
  const sig = await listSignals(db, today, pcfg.followUpHours, now);
  const branchOf = new Map<string, string>();
  const sigCustomers = [...new Set([...sig.promised.keys(), ...sig.broken.keys(), ...sig.callBack.keys()])];
  if (sigCustomers.length > 0) {
    for (const r of await db.select({ id: customers.id, b: customers.branchId }).from(customers).where(inArray(customers.id, sigCustomers))) branchOf.set(r.id, r.b);
  }
  const liveIds = new Set(live.map((l) => l.id));
  for (const [map, reason] of [[sig.promised, 'PROMISE'], [sig.broken, 'BROKEN'], [sig.callBack, 'CALL_BACK']] as const) {
    for (const [customerId, loanIds] of map) {
      const open = loanIds.filter((id) => liveIds.has(id));
      if (open.length === 0) continue;
      for (const id of open) add({ customerId, branchId: branchOf.get(customerId)! }, id, reason, 0n, 0);
    }
  }
  // 2c. C: an overdue-only customer reached within contactEveryDays, or whose payment Accounts are tracing (DV 6.103), waits.
  for (const [customerId, c] of byCustomer) {
    if (c.reason !== 'OVERDUE') continue;
    const lc = sig.lastContact.get(customerId);
    const reachedRecently = lc?.reachedAt && now.getTime() - lc.reachedAt.getTime() < cfg.contactEveryDays * 86_400_000;
    if (sig.tracing.has(customerId) || reachedRecently) byCustomer.delete(customerId);
  }
  // 2d. DV 6.098: a home visit after N unanswered calls in a row, or after M days without reaching them.
  for (const [customerId, c] of byCustomer) {
    const lc = sig.lastContact.get(customerId);
    const lastN = lc?.recentOutcomes.slice(0, cfg.visitAfterCalls) ?? [];
    const unanswered = lastN.length >= cfg.visitAfterCalls && lastN.every((o) => UNREACHED_OUTCOMES.includes(o));
    const longAgo = c.daysOverdue >= cfg.visitAfterDays && (!lc?.reachedAt || now.getTime() - lc.reachedAt.getTime() >= cfg.visitAfterDays * 86_400_000);
    c.visitDue = unanswered || longAgo;
  }
  // 3. LTV and band from the latest revaluations (worst loan).
  const ids = [...byCustomer.keys()];
  if (ids.length > 0) {
    const risk = (await db.execute(sql`
      SELECT DISTINCT ON (r.loan_id) r.customer_id, r.ltv_bps, r.customer_ltv_bps, r.band FROM loan_revaluations r JOIN loans l ON l.id = r.loan_id
       WHERE l.status::text <> 'CLOSED' AND r.customer_id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
       ORDER BY r.loan_id, r.created_at DESC`)).rows as { customer_id: string; ltv_bps: number | null; customer_ltv_bps: number | null; band: number | null }[];
    for (const r of risk) {
      const c = byCustomer.get(r.customer_id)!;
      const ltv = r.customer_ltv_bps ?? r.ltv_bps;
      if (ltv !== null && (c.ltvBps === null || ltv > c.ltvBps)) c.ltvBps = ltv;
      if (r.band !== null && (c.band === null || r.band > c.band)) c.band = r.band;
    }
  }
  // 4. Yesterday's undone items still on the list today come first (DV 6.105).
  const yesterday = addDays(today, -1);
  const undone = await db.select({ customerId: collectionListItems.customerId, collector: collectionListItems.collectorStaffId })
    .from(collectionListItems).where(and(eq(collectionListItems.businessDate, yesterday), isNull(collectionListItems.doneAt)));
  for (const u of undone) {
    const c = byCustomer.get(u.customerId);
    if (c) c.carried = true;
  }

  // 5. Score, assign, cap, rank.
  const cands = [...byCustomer.values()];
  const scores = riskScores(cands.map((c) => ({ key: c.customerId, amountPaise: c.duePaise, daysOverdue: c.daysOverdue, ltvBps: c.ltvBps })), cfg.weights);
  const collectors = await currentCollectors(db, ids);
  const active = new Set(((await db.execute(sql`SELECT s.id FROM staff s WHERE s.active AND EXISTS (SELECT 1 FROM staff_roles r WHERE r.staff_id = s.id AND r.role = 'COLLECTION')`)).rows as { id: string }[]).map((r) => r.id));
  const urgent = (c: Candidate) => (PRIORITY[c.reason] >= PRIORITY.CALL_BACK ? PRIORITY[c.reason] : 0);
  const order = (a: Candidate, b: Candidate) => Number(b.carried) - Number(a.carried) || urgent(b) - urgent(a) || scores.get(b.customerId)!.scoreBps - scores.get(a.customerId)!.scoreBps
    || b.daysOverdue - a.daysOverdue || a.customerId.localeCompare(b.customerId);
  cands.sort(order);
  const perCollector = new Map<string | null, number>();
  const rows: (typeof collectionListItems.$inferInsert)[] = [];
  for (const c of cands) {
    const own = collectors.get(c.customerId) ?? null;
    const holder = own && active.has(own) ? own : null;
    const n = perCollector.get(holder) ?? 0;
    const overflow = holder !== null && n >= cfg.capPerCollector;
    const listOf = overflow ? null : holder;
    const rank = (perCollector.get(listOf) ?? 0) + 1;
    perCollector.set(listOf, rank);
    const sc = scores.get(c.customerId)!;
    rows.push({
      businessDate: today, customerId: c.customerId, collectorStaffId: listOf, overflowFromStaffId: overflow ? holder : null, branchId: c.branchId,
      loanIds: c.loanIds, reason: c.reason, carried: c.carried, duePaise: c.duePaise, daysOverdue: c.daysOverdue, ltvBps: c.ltvBps, band: c.band,
      scoreBps: sc.scoreBps, scoreParts: sc, rank, visitDue: c.visitDue,
    });
  }
  await db.transaction(async (tx: Tx) => {
    const [run] = await tx.insert(collectionListRuns).values({ businessDate: today, itemCount: rows.length }).onConflictDoNothing().returning();
    if (!run) return;
    for (let i = 0; i < rows.length; i += 200) await tx.insert(collectionListItems).values(rows.slice(i, i + 200));
    // DV 6.105: the collection head hears how many were not reached yesterday.
    if (undone.length > 0) {
      const heads = await tx.select({ id: staff.id }).from(staff).where(and(eq(staff.department, 'COLLECTION'), eq(staff.isDepartmentHead, true), eq(staff.active, true)));
      for (const h of heads) {
        await createActionItem(tx, { kind: 'collection.carriedOver', assigneeStaffId: h.id, entityType: 'report', href: '/collection?carried=1', params: { count: undone.length }, dedupeKey: `collection.carriedOver:${today}:${h.id}` });
      }
    }
  });
  return { built: true, items: rows.length, carried: rows.filter((r) => r.carried).length };
}

/** The worker's slot: builds once a day, from two hours before collection.list.readyBy. */
export async function buildMorningListIfDue(db: DbOrTx, now = new Date()): Promise<{ built: boolean; items: number; carried: number } | null> {
  const cfg = await getSetting(db, 'collection.list');
  const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
  const [h, m] = cfg.readyBy.split(':').map(Number) as [number, number];
  const start = `${String(Math.max(0, h - 2)).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  if (hhmm < start) return null;
  return buildMorningList(db, now);
}

// ---------------------------------------------------------------- reading the list

export interface ListItemRow {
  id: string; customerId: string; customerName: string; customerCid: string; mobile: string | null; branchId: string;
  collectorStaffId: string | null; collectorName: string | null; overflow: boolean;
  loans: { id: string; subHead: string; type: string }[]; reason: ListReason; carried: boolean;
  duePaise: bigint; daysOverdue: number; ltvBps: number | null; band: number | null; scoreBps: number; rank: number; done: boolean; visitDue: boolean;
}

const listQuery = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Managers: a collector's list, or 'POOL'. Collectors always get their own. */
  who: z.union([z.string().uuid(), z.literal('POOL'), z.literal('ALL')]).optional(),
  tab: z.enum(['TODO', 'DONE']).optional(),
  band: z.number().int().min(0).max(4).optional(),
  minDays: z.number().int().min(0).optional(),
  carried: z.boolean().optional(),
}).strict();

/** collection.view.own (a collector's own list) / collection.view.all (MD, OH, the collection head: any list, the pool). */
export async function collectionList(db: DbOrTx, actor: Actor, input: unknown, now = new Date()): Promise<{
  date: string; built: boolean; manager: boolean; canAssign: boolean; rows: ListItemRow[]; counts: { todo: number; done: number };
}> {
  const q = parseInput(listQuery, input);
  const manager = await canManage(db, actor, 'collection.view.all');
  if (!manager) assertCan(actor, 'collection.view.own');
  const date = q.date ?? todayIST(now);
  const [run] = await db.select().from(collectionListRuns).where(eq(collectionListRuns.businessDate, date));
  const who = manager ? (q.who ?? 'ALL') : actor.staffId;
  const conds = [eq(collectionListItems.businessDate, date)];
  if (who === 'POOL') conds.push(isNull(collectionListItems.collectorStaffId));
  else if (who !== 'ALL') conds.push(eq(collectionListItems.collectorStaffId, who));
  if (q.band !== undefined) conds.push(eq(collectionListItems.band, q.band));
  if (q.minDays !== undefined) conds.push(sql`${collectionListItems.daysOverdue} >= ${q.minDays}`);
  if (q.carried) conds.push(eq(collectionListItems.carried, true));
  const all = await db.select({
    i: collectionListItems, name: customers.fullName, cid: customers.cid, mobile: customerPhones.phone, collectorName: staff.name,
  }).from(collectionListItems).innerJoin(customers, eq(customers.id, collectionListItems.customerId))
    // DV 6.054: the main number only.
    .leftJoin(customerPhones, and(eq(customerPhones.customerId, customers.id), eq(customerPhones.isPrimary, true)))
    .leftJoin(staff, eq(staff.id, collectionListItems.collectorStaffId))
    .where(and(...conds)).orderBy(asc(collectionListItems.collectorStaffId), asc(collectionListItems.rank));
  // OH: their branches only (an MD or the collection head: all).
  const visible = all.filter((r) => !manager || !actor.roles.includes('OH') || actor.roles.includes('MD') || can(actor, 'collection.view.all', { branchId: r.i.branchId }));
  const loanIds = [...new Set(visible.flatMap((r) => r.i.loanIds))];
  const loanRows = loanIds.length === 0 ? [] : await db.select({ id: loans.id, subHead: loans.subHead, type: loans.type }).from(loans).where(inArray(loans.id, loanIds));
  const loanOf = new Map(loanRows.map((l) => [l.id, l]));
  const counts = { todo: visible.filter((r) => !r.i.doneAt).length, done: visible.filter((r) => r.i.doneAt).length };
  const tab = q.tab ?? 'TODO';
  return {
    date, built: Boolean(run), manager, counts, canAssign: await canManage(db, actor, 'collection.assign'),
    rows: visible.filter((r) => (tab === 'DONE') === (r.i.doneAt !== null)).map(({ i, name, cid, mobile, collectorName }) => ({
      id: i.id, customerId: i.customerId, customerName: name, customerCid: cid, mobile, branchId: i.branchId,
      collectorStaffId: i.collectorStaffId, collectorName, overflow: i.overflowFromStaffId !== null,
      loans: i.loanIds.map((id) => loanOf.get(id)).filter((l): l is { id: string; subHead: string; type: typeof loans.$inferSelect.type } => Boolean(l)),
      reason: i.reason, carried: i.carried, duePaise: i.duePaise, daysOverdue: i.daysOverdue, ltvBps: i.ltvBps, band: i.band, scoreBps: i.scoreBps, rank: i.rank,
      done: i.doneAt !== null, visitDue: i.visitDue,
    })),
  };
}

/** Managers' assign screen: customers with live loans and their collector (null = pool), branch-scoped for an OH. */
export async function assignableCustomers(db: DbOrTx, actor: Actor, input: { collector?: string | 'POOL' } = {}): Promise<{
  customerId: string; name: string; cid: string; branchId: string; liveLoans: number; collectorStaffId: string | null;
}[]> {
  if (!(await canManage(db, actor, 'collection.assign'))) throw new ForbiddenError('You cannot move customers between collectors.');
  const rows = (await db.execute(sql`
    SELECT c.id, c.full_name, c.cid, c.branch_id, count(l.id)::int AS live,
           (SELECT a.collector_staff_id FROM collection_assignments a WHERE a.customer_id = c.id ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS collector
      FROM customers c JOIN loans l ON l.customer_id = c.id AND l.status::text <> 'CLOSED'
     GROUP BY c.id ORDER BY c.full_name LIMIT 2000`)).rows as { id: string; full_name: string; cid: string; branch_id: string; live: number; collector: string | null }[];
  return rows
    .filter((r) => !actor.roles.includes('OH') || actor.roles.includes('MD') || can(actor, 'collection.assign', { branchId: r.branch_id }))
    .filter((r) => input.collector === undefined || (input.collector === 'POOL' ? r.collector === null : r.collector === input.collector))
    .map((r) => ({ customerId: r.id, name: r.full_name, cid: r.cid, branchId: r.branch_id, liveLoans: r.live, collectorStaffId: r.collector }));
}
