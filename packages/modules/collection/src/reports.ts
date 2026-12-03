// Stage 6 · F — collection reports (PDF §10.2): overdue ageing (each unpaid amount in its own age group, DV 6.208; one
// report with filters, DV 6.209) and collector performance — collected vs due (due = fell due in the period + arrears at
// its start, DV 6.212; collected = every payment on their loans, credited to the collector at payment time, DV 6.213 /
// 6.216), promises kept by count and amount (DV 6.214), days from joining the list to payment (DV 6.215), follow-ups logged
// and loans brought up to date (DV 6.211). Visibility: MD / OH / the collection head see all; a collector their own
// (DV 6.210, 6.221). Amounts from the engine only. Targets per collector per month (incentive money is Stage 9).
import { z } from 'zod';
import {
  and, desc, eq, inArray, ne, sql, collectionTargets, concerns, customers, loans, schemes, staff, type DbOrTx,
} from '@mmgc/db';
import { AGEING_BUCKETS, addDays, ageLoan, daysBetween, todayIST, type AgeingBucket } from '@mmgc/domain';
import { amountFallingDue, collectionFacts, overdueItems } from '@mmgc/lending';
import { ValidationError, assertCan, can, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { allCollectors, currentCollectors, isCollectionHead } from './lists';

async function seesAll(db: DbOrTx, actor: Actor): Promise<boolean> {
  return can(actor, 'collection.view.all') || (await isCollectionHead(db, actor.staffId));
}

// ------------------------------------------------------------------------------------------------ ageing

export interface AgeingFilters { concernId?: string; branchId?: string; loanType?: string; schemeId?: string; collectorStaffId?: string; band?: number }
export interface AgeingRow {
  loanId: string; loanNo: string; loanType: string; customerId: string; customerName: string; customerCid: string; concern: string; scheme: string | null;
  collectorName: string | null; band: number | null; buckets: Record<AgeingBucket, bigint>; totalPaise: bigint;
}

const uuidOpt = z.string().uuid().optional();
const ageingSchema = z.object({
  concernId: uuidOpt, branchId: uuidOpt, loanType: z.string().max(20).optional(), schemeId: uuidOpt, collectorStaffId: z.union([z.string().uuid(), z.literal('POOL')]).optional(),
  band: z.number().int().min(0).max(20).optional(),
}).strict();

/** collection.reports: the overdue ageing (a collector sees only their own customers' loans). */
export async function overdueAgeing(db: DbOrTx, actor: Actor, filters: AgeingFilters = {}, asOf = todayIST()): Promise<{
  asOf: string; rows: AgeingRow[]; totals: Record<AgeingBucket, bigint> & { total: bigint }; unreadable: number;
}> {
  assertCan(actor, 'collection.reports');
  const f = parseInput(ageingSchema, filters);
  const all = await seesAll(db, actor);
  const live = await db.select({
    id: loans.id, subHead: loans.subHead, type: loans.type, customerId: loans.customerId, name: customers.fullName, cid: customers.cid, branchId: customers.branchId,
    concernId: loans.concernId, concern: concerns.name, schemeId: loans.schemeId, scheme: schemes.name,
  }).from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).innerJoin(concerns, eq(concerns.id, loans.concernId)).leftJoin(schemes, eq(schemes.id, loans.schemeId))
    .where(and(
      ne(loans.status, 'CLOSED'),
      f.concernId ? eq(loans.concernId, f.concernId) : undefined, f.branchId ? eq(customers.branchId, f.branchId) : undefined,
      f.loanType ? sql`${loans.type}::text = ${f.loanType}` : undefined, f.schemeId ? eq(loans.schemeId, f.schemeId) : undefined,
    ));
  const collectors = await currentCollectors(db, [...new Set(live.map((l) => l.customerId))]);
  const names = new Map((await db.select({ id: staff.id, name: staff.name }).from(staff)).map((s) => [s.id, s.name]));
  const bands = new Map(((await db.execute(sql`SELECT DISTINCT ON (loan_id) loan_id, band FROM loan_revaluations ORDER BY loan_id, created_at DESC`)).rows as { loan_id: string; band: number | null }[]).map((r) => [r.loan_id, r.band]));
  const rows: AgeingRow[] = [];
  let unreadable = 0;
  for (const l of live) {
    const who = collectors.get(l.customerId) ?? null;
    if (!all && who !== actor.staffId) continue;
    if (f.collectorStaffId && (f.collectorStaffId === 'POOL' ? who !== null : who !== f.collectorStaffId)) continue;
    const band = bands.get(l.id) ?? null;
    if (f.band !== undefined && band !== f.band) continue;
    let items;
    try {
      items = (await overdueItems(db, l.id, asOf)).items;
    } catch {
      unreadable++;
      continue;
    }
    if (items.length === 0) continue;
    const buckets = ageLoan(items);
    rows.push({
      loanId: l.id, loanNo: l.subHead, loanType: l.type, customerId: l.customerId, customerName: l.name, customerCid: l.cid, concern: l.concern, scheme: l.scheme,
      collectorName: who ? names.get(who) ?? null : null, band, buckets, totalPaise: AGEING_BUCKETS.reduce((a, b) => a + buckets[b], 0n),
    });
  }
  rows.sort((a, b) => (b.buckets.D90_PLUS > a.buckets.D90_PLUS ? 1 : b.buckets.D90_PLUS < a.buckets.D90_PLUS ? -1 : b.totalPaise > a.totalPaise ? 1 : -1));
  const totals = { D0_30: 0n, D31_60: 0n, D61_90: 0n, D90_PLUS: 0n, total: 0n };
  for (const r of rows) {
    for (const b of AGEING_BUCKETS) totals[b] += r.buckets[b];
    totals.total += r.totalPaise;
  }
  return { asOf, rows, totals, unreadable };
}

// ------------------------------------------------------------------------------------------------ performance

export interface PerformanceRow {
  collectorStaffId: string; collectorName: string; duePaise: bigint; collectedPaise: bigint; collectedPct: number | null;
  promisesMade: number; promisesKept: number; promisedPaise: bigint; promisePaidPaise: bigint; avgDaysToCollect: number | null;
  followUps: number; broughtUpToDate: number; targetPaise: bigint | null;
}

const periodSchema = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict()
  .refine((p) => p.from <= p.to, 'The start must be before the end').refine((p) => daysBetween(p.from, p.to) <= 366, 'Choose a year or less');

/** The collector of each customer at a moment (DV 6.216: credit at payment time). */
async function collectorAt(db: DbOrTx, pairs: { customerId: string; at: Date }[]): Promise<(string | null)[]> {
  if (pairs.length === 0) return [];
  const hist = await db.execute(sql`SELECT customer_id, collector_staff_id, created_at FROM collection_assignments
    WHERE customer_id IN (${sql.join([...new Set(pairs.map((p) => p.customerId))].map((id) => sql`${id}::uuid`), sql`, `)}) ORDER BY created_at`);
  const by = new Map<string, { who: string | null; at: Date }[]>();
  for (const r of hist.rows as { customer_id: string; collector_staff_id: string | null; created_at: string | Date }[]) {
    const xs = by.get(r.customer_id) ?? [];
    xs.push({ who: r.collector_staff_id, at: new Date(r.created_at) });
    by.set(r.customer_id, xs);
  }
  return pairs.map((p) => {
    let who: string | null = null;
    for (const h of by.get(p.customerId) ?? []) if (h.at <= p.at) who = h.who;
    return who;
  });
}

/** collection.reports: per collector for [from, to] (weekly or monthly on the screen). A collector sees their own row. */
export async function collectorPerformance(db: DbOrTx, actor: Actor, period: { from: string; to: string }): Promise<{ from: string; to: string; rows: PerformanceRow[]; unreadable: number }> {
  assertCan(actor, 'collection.reports');
  const p = parseInput(periodSchema, period);
  const all = await seesAll(db, actor);
  const collectors = (await allCollectors(db)).filter((c) => all || c.id === actor.staffId);
  if (collectors.length === 0) return { ...p, rows: [], unreadable: 0 };
  const ids = collectors.map((c) => c.id);
  const start = new Date(`${p.from}T00:00:00+05:30`);
  const end = new Date(`${addDays(p.to, 1)}T00:00:00+05:30`);

  // Collected: every payment in the period, credited to the collector at payment time.
  const pays = (await db.execute(sql`SELECT p.loan_id, p.customer_id, p.amount_paise::text AS amount, p.received_at, p.business_date FROM payments p
    WHERE p.reversed_at IS NULL AND p.received_at >= ${start} AND p.received_at < ${end}`)).rows as { loan_id: string; customer_id: string; amount: string; received_at: string | Date; business_date: string }[];
  const credited = await collectorAt(db, pays.map((x) => ({ customerId: x.customer_id, at: new Date(x.received_at) })));
  // Due: what fell due in the period + arrears at its start, on the loans each collector holds at the end of the period.
  const live = await db.select({ id: loans.id, customerId: loans.customerId }).from(loans).where(ne(loans.status, 'CLOSED'));
  const holders = await collectorAt(db, live.map((l) => ({ customerId: l.customerId, at: end })));
  const rows = new Map<string, PerformanceRow>(collectors.map((c) => [c.id, {
    collectorStaffId: c.id, collectorName: c.name, duePaise: 0n, collectedPaise: 0n, collectedPct: null, promisesMade: 0, promisesKept: 0, promisedPaise: 0n,
    promisePaidPaise: 0n, avgDaysToCollect: null, followUps: 0, broughtUpToDate: 0, targetPaise: null,
  }]));
  let unreadable = 0;
  const listed = new Set(((await db.execute(sql`SELECT DISTINCT unnest(ARRAY(SELECT jsonb_array_elements_text(loan_ids))) AS loan_id FROM collection_list_items
    WHERE business_date BETWEEN ${p.from} AND ${p.to} AND collector_staff_id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`)).rows as { loan_id: string }[]).map((r) => r.loan_id));
  for (const [i, l] of live.entries()) {
    const who = holders[i];
    const row = who ? rows.get(who) : undefined;
    if (!row) continue;
    try {
      // Arrears at the start (unpaid then) + everything that fell due in the period (paid or not).
      const arrears = (await overdueItems(db, l.id, p.from)).items.reduce((a, x) => a + x.unpaidPaise, 0n);
      row.duePaise += arrears + (await amountFallingDue(db, l.id, p.from, p.to));
      if (listed.has(l.id) && (await collectionFacts(db, l.id, p.to)).duePaise === 0n) row.broughtUpToDate++;
    } catch {
      unreadable++;
    }
  }
  const daysToCollect = new Map<string, number[]>();
  for (const [i, x] of pays.entries()) {
    const who = credited[i];
    const row = who ? rows.get(who) : undefined;
    if (!row) continue;
    const amt = BigInt(x.amount);
    row.collectedPaise += amt;
    // DV 6.215: from the day the customer joined this collector's list (this run) to the payment.
    const [j] = (await db.execute(sql`SELECT min(business_date)::text AS d FROM collection_list_items WHERE customer_id = ${x.customer_id}
      AND business_date <= ${x.business_date} AND business_date > ${addDays(x.business_date, -120)}
      AND business_date > COALESCE((SELECT max(business_date) FROM payments WHERE customer_id = ${x.customer_id} AND reversed_at IS NULL AND business_date < ${x.business_date}), '1900-01-01')`)).rows as { d: string | null }[];
    if (j?.d) daysToCollect.set(who!, [...(daysToCollect.get(who!) ?? []), daysBetween(j.d, x.business_date)]);
  }
  for (const [who, ds] of daysToCollect) rows.get(who)!.avgDaysToCollect = Math.round((ds.reduce((a, d) => a + d, 0) / ds.length) * 10) / 10;
  const pr = (await db.execute(sql`SELECT created_by, count(*)::int AS made, count(*) FILTER (WHERE status = 'KEPT')::int AS kept,
      COALESCE(sum(amount_paise), 0)::text AS promised, COALESCE(sum(LEAST(paid_paise, amount_paise)), 0)::text AS paid
      FROM promises WHERE created_at >= ${start} AND created_at < ${end} AND created_by IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}) GROUP BY created_by`)).rows as { created_by: string; made: number; kept: number; promised: string; paid: string }[];
  for (const r of pr) Object.assign(rows.get(r.created_by)!, { promisesMade: r.made, promisesKept: r.kept, promisedPaise: BigInt(r.promised), promisePaidPaise: BigInt(r.paid) });
  const fu = (await db.execute(sql`SELECT staff_id, count(*)::int AS n FROM follow_ups WHERE business_date BETWEEN ${p.from} AND ${p.to}
      AND staff_id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}) GROUP BY staff_id`)).rows as { staff_id: string; n: number }[];
  for (const r of fu) rows.get(r.staff_id)!.followUps = r.n;
  // Targets: for a period inside one month, that month's latest target.
  if (p.from.slice(0, 7) === p.to.slice(0, 7)) {
    const t = await db.select().from(collectionTargets).where(and(eq(collectionTargets.month, p.from.slice(0, 7)), inArray(collectionTargets.collectorStaffId, ids)))
      .orderBy(desc(collectionTargets.createdAt));
    for (const x of t) if (rows.get(x.collectorStaffId)!.targetPaise === null) rows.get(x.collectorStaffId)!.targetPaise = x.amountPaise;
  }
  for (const r of rows.values()) r.collectedPct = r.duePaise > 0n ? Number((r.collectedPaise * 10000n) / r.duePaise) / 100 : null;
  return { ...p, rows: [...rows.values()].sort((a, b) => a.collectorName.localeCompare(b.collectorName)), unreadable };
}

/** Stage 7's forecast: collected ÷ due over the last N whole months (all collectors; null when nothing fell due). */
export async function collectionRate(db: DbOrTx, actor: Actor, months: number, today = todayIST()): Promise<number | null> {
  if (months < 1 || months > 24) throw new ValidationError('Choose 1 to 24 months.');
  const firstOfThis = `${today.slice(0, 7)}-01`;
  const from = new Date(`${firstOfThis}T00:00:00Z`);
  from.setUTCMonth(from.getUTCMonth() - months);
  const r = await collectorPerformance(db, actor, { from: from.toISOString().slice(0, 10), to: addDays(firstOfThis, -1) });
  const due = r.rows.reduce((a, x) => a + x.duePaise, 0n);
  return due > 0n ? Number((r.rows.reduce((a, x) => a + x.collectedPaise, 0n) * 10000n) / due) / 10000 : null;
}

// ------------------------------------------------------------------------------------------------ targets

export async function setTarget(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'collection.targets');
  const v = parseInput(z.object({ collectorStaffId: z.string().uuid(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month'), amountPaise: z.string().regex(/^\d+$/, 'Enter the amount') }).strict(), input);
  const [c] = (await allCollectors(db)).filter((x) => x.id === v.collectorStaffId);
  if (!c) throw new ValidationError('Choose a collector.', { collectorStaffId: 'Choose a collector' });
  await db.transaction(async (tx) => {
    const [row] = await tx.insert(collectionTargets).values({ collectorStaffId: v.collectorStaffId, month: v.month, amountPaise: BigInt(v.amountPaise), setBy: actor.staffId }).returning({ id: collectionTargets.id });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'collection.target', entityType: 'collection_target', entityId: row!.id, after: { collector: v.collectorStaffId, month: v.month, amountPaise: v.amountPaise }, ip: actor.ip });
  });
}

// ------------------------------------------------------------------------------------------------ exports

export interface ReportLabels { sheet: string; columns: Record<string, string>; buckets: Record<AgeingBucket, string>; total: string }

/** collection.reports: the ageing or the performance report as .xlsx — scoped like the screen, audited. */
export async function exportCollectionReport(db: DbOrTx, actor: Actor, q: { kind: 'AGEING' | 'PERFORMANCE'; filters?: AgeingFilters; from?: string; to?: string; labels: ReportLabels }): Promise<{ fileName: string; bytes: Uint8Array }> {
  assertCan(actor, 'collection.reports');
  const L = q.labels;
  const txt = (v: string | null, bold = false) => (v === null ? null : { value: v, type: String, fontWeight: bold ? 'bold' : undefined });
  const rupees = (p: bigint | null, bold = false) => (p === null ? null : { value: Number(p) / 100, type: Number, format: '#,##0.00', fontWeight: bold ? 'bold' : undefined });
  let data: unknown[][];
  let fileName: string;
  if (q.kind === 'AGEING') {
    const r = await overdueAgeing(db, actor, q.filters ?? {});
    const head = ['loanNo', 'customer', 'cid', 'type', 'concern', 'scheme', 'collector', 'band'].map((k) => txt(L.columns[k] ?? k, true));
    data = [
      [...head, ...[...AGEING_BUCKETS].map((b) => txt(L.buckets[b], true)), txt(L.total, true)],
      ...r.rows.map((x) => [txt(x.loanNo), txt(x.customerName), txt(x.customerCid), txt(x.loanType), txt(x.concern), txt(x.scheme), txt(x.collectorName), txt(x.band === null ? null : String(x.band + 1)),
        ...AGEING_BUCKETS.map((b) => rupees(x.buckets[b])), rupees(x.totalPaise)]),
      [txt(L.total, true), null, null, null, null, null, null, null, ...AGEING_BUCKETS.map((b) => rupees(r.totals[b], true)), rupees(r.totals.total, true)],
    ];
    fileName = `overdue-ageing-${r.asOf}.xlsx`;
  } else {
    const r = await collectorPerformance(db, actor, { from: q.from ?? '', to: q.to ?? '' });
    const cols = ['collector', 'due', 'collected', 'collectedPct', 'target', 'promisesMade', 'promisesKept', 'promised', 'promisePaid', 'avgDays', 'followUps', 'upToDate'];
    data = [
      cols.map((k) => txt(L.columns[k] ?? k, true)),
      ...r.rows.map((x) => [txt(x.collectorName), rupees(x.duePaise), rupees(x.collectedPaise), x.collectedPct === null ? null : { value: x.collectedPct, type: Number },
        rupees(x.targetPaise), { value: x.promisesMade, type: Number }, { value: x.promisesKept, type: Number }, rupees(x.promisedPaise), rupees(x.promisePaidPaise),
        x.avgDaysToCollect === null ? null : { value: x.avgDaysToCollect, type: Number }, { value: x.followUps, type: Number }, { value: x.broughtUpToDate, type: Number }]),
    ];
    fileName = `collector-performance-${r.from}-to-${r.to}.xlsx`;
  }
  const { default: writeXlsxFile } = await import('write-excel-file/node');
  const buffer = await writeXlsxFile(data as never, { sheet: L.sheet.slice(0, 31), stickyRowsCount: 1 } as never).toBuffer();
  await recordAudit(db, { actorStaffId: actor.staffId, action: 'collection.reportExported', entityType: 'report', entityId: q.kind, after: { kind: q.kind, filters: q.filters ?? null, from: q.from ?? null, to: q.to ?? null }, ip: actor.ip });
  return { fileName, bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) };
}

