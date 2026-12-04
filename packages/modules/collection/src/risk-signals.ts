// Stage 10 · B — risk signals (PDF §15 row 8: "Highlights customers likely to fall overdue and unusual patterns such as
// reused payment proofs or custody moves at odd hours"). Runs nightly only while the MD has turned ai.riskSignals on.
// Each finding is stored once (fingerprint), routed to a role, and dismissed with a reason. Signals only flag.
import { addDays, aiRiskSignalRulesSchema, callEarlyScore, isOddHour, todayIST, RISK_SIGNAL_ROUTE, type RiskSignalKind } from '@mmgc/domain';
import { and, desc, eq, inArray, riskSignals, sql, type DbOrTx } from '@mmgc/db';
import { collectionFacts } from '@mmgc/lending';
import { ConflictError, ForbiddenError, NotFoundError, assertCan, can, createActionItem, getSetting, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { z } from 'zod';

type Rules = z.infer<typeof aiRiskSignalRulesSchema>;
type Found = { kind: RiskSignalKind; customerId: string | null; fingerprint: string; details: Record<string, unknown> };
const rows = async <T>(db: DbOrTx, q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];

async function callEarly(db: DbOrTx, today: string, rules: Rules): Promise<Found[]> {
  const live = await rows<{ id: string; customer_id: string; ref: string }>(db, sql`SELECT l.id, l.customer_id, l.sub_head AS ref FROM loans l WHERE l.status <> 'CLOSED' ORDER BY l.id`);
  const soon = addDays(today, rules.callEarlyDays);
  const out: Found[] = [];
  for (const l of live) {
    let now; let later;
    try { now = await collectionFacts(db, l.id, today); later = await collectionFacts(db, l.id, soon); } catch { continue; }
    if (now.duePaise > 0n || !later.oldestUnpaidDueDate || later.oldestUnpaidDueDate <= today) continue;
    const since = addDays(today, -180);
    const [f] = await rows<{ listed: boolean; broken: boolean; band: boolean; paid: boolean; old: boolean }>(db, sql`SELECT
      EXISTS (SELECT 1 FROM collection_list_items i WHERE i.customer_id = ${l.customer_id} AND i.business_date >= ${since}) AS listed,
      EXISTS (SELECT 1 FROM promises p WHERE p.customer_id = ${l.customer_id} AND p.status = 'BROKEN' AND p.created_at >= ${since}::date) AS broken,
      EXISTS (SELECT 1 FROM risk_band_tasks t WHERE t.customer_id = ${l.customer_id} AND t.closed_at IS NULL) AS band,
      EXISTS (SELECT 1 FROM payments p WHERE p.loan_id = ${l.id} AND p.business_date >= ${addDays(today, -60)}) AS paid,
      (SELECT min(business_date) FROM payments p WHERE p.loan_id = ${l.id}) IS NOT NULL OR EXISTS (SELECT 1 FROM loans x WHERE x.id = ${l.id} AND x.created_at < now() - interval '60 days') AS old`);
    const s = callEarlyScore({ ON_LIST_BEFORE: f!.listed, BROKEN_PROMISE: f!.broken, RISK_BAND: f!.band, NO_RECENT_PAYMENT: f!.old && !f!.paid });
    if (s.list) out.push({ kind: 'CALL_EARLY', customerId: l.customer_id, fingerprint: `CALL_EARLY:${l.id}:${later.oldestUnpaidDueDate}`, details: { loanId: l.id, loan: l.ref, dueDate: later.oldestUnpaidDueDate, duePaise: String(later.duePaise), factors: s.factors } });
  }
  return out;
}

async function shared(db: DbOrTx): Promise<Found[]> {
  const out: Found[] = [];
  const add = (kind: RiskSignalKind, list: { ids: string[]; cids: string[] }[]) => {
    for (const g of list) out.push({ kind, customerId: null, fingerprint: `${kind}:${[...g.ids].sort().join(',')}`, details: { customers: g.cids } });
  };
  add('SHARED_PHONE', await rows(db, sql`SELECT array_agg(DISTINCT c.id ORDER BY c.id) AS ids, array_agg(DISTINCT c.cid ORDER BY c.cid) AS cids
    FROM customer_phones p JOIN customers c ON c.id = p.customer_id GROUP BY p.phone_hash HAVING count(DISTINCT c.id) > 1`));
  add('SHARED_BANK', await rows(db, sql`SELECT array_agg(DISTINCT c.id ORDER BY c.id) AS ids, array_agg(DISTINCT c.cid ORDER BY c.cid) AS cids
    FROM kyc_secrets k JOIN customers c ON c.id = k.customer_id WHERE k.kind = 'BANK_ACCOUNT' AND k.superseded_at IS NULL GROUP BY k.lookup_hash HAVING count(DISTINCT c.id) > 1`));
  return out;
}

async function topUps(db: DbOrTx, today: string, rules: Rules): Promise<Found[]> {
  const r = await rows<{ customer_id: string; cid: string; n: number; refs: string[] }>(db, sql`SELECT r.customer_id, c.cid, count(*)::int AS n, array_agg(r.ref ORDER BY r.ref) AS refs
    FROM requests r JOIN customers c ON c.id = r.customer_id WHERE r.type = 'LOAN_TOPUP' AND r.status = 'COMPLETED' AND r.raised_at >= ${addDays(today, -90)}::date
    GROUP BY r.customer_id, c.cid HAVING count(*) > ${rules.topUpsIn90Days}`);
  return r.map((x) => ({ kind: 'MANY_TOPUPS', customerId: x.customer_id, fingerprint: `MANY_TOPUPS:${x.customer_id}:${x.refs.join(',')}`, details: { cid: x.cid, count: x.n, requests: x.refs } }));
}

async function oddHours(db: DbOrTx, today: string, rules: Rules): Promise<Found[]> {
  const since = addDays(today, -2);
  const ev = await rows<{ id: string; customer_id: string | null; hhmm: string; kind: string; by: string; at: string }>(db, sql`SELECT e.id, g.customer_id, to_char(e.created_at AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') AS hhmm,
    e.kind::text AS kind, s.name AS by, to_char(e.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS at
    FROM custody_events e JOIN gold_lots g ON g.id = e.lot_id JOIN staff s ON s.id = e.recorded_by WHERE e.created_at >= ${since}::date`);
  const pay = await rows<{ id: string; customer_id: string; hhmm: string; receipt: string; at: string }>(db, sql`SELECT p.id, p.customer_id, to_char(p.created_at AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') AS hhmm,
    p.receipt_no AS receipt, to_char(p.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS at FROM payments p WHERE p.created_at >= ${since}::date`);
  return [
    ...ev.filter((e) => isOddHour(e.hhmm, rules.oddFrom, rules.oddTo)).map((e): Found => ({ kind: 'ODD_HOURS_CUSTODY', customerId: e.customer_id, fingerprint: `ODD_HOURS_CUSTODY:${e.id}`, details: { event: e.kind, by: e.by, at: e.at } })),
    ...pay.filter((p) => isOddHour(p.hhmm, rules.oddFrom, rules.oddTo)).map((p): Found => ({ kind: 'ODD_HOURS_PAYMENT', customerId: p.customer_id, fingerprint: `ODD_HOURS_PAYMENT:${p.id}`, details: { receipt: p.receipt, at: p.at } })),
  ];
}

/** Worker (nightly): find and store new signals; one item per role that has new ones. Off (does nothing) until the MD turns it on. */
export async function scanRiskSignals(db: DbOrTx, now = new Date()): Promise<{ enabled: boolean; added: number }> {
  const on = await getSetting(db, 'ai.riskSignals');
  if (!on?.enabled) return { enabled: false, added: 0 };
  const rules = (await getSetting(db, 'ai.riskSignalRules'))!;
  const today = todayIST(now);
  const found = [...await callEarly(db, today, rules), ...await shared(db), ...await topUps(db, today, rules), ...await oddHours(db, today, rules)];
  let added = 0; const roles = new Map<string, number>();
  for (const f of found) {
    const route = RISK_SIGNAL_ROUTE[f.kind];
    const ins = await db.insert(riskSignals).values({ kind: f.kind, routeRole: route, customerId: f.customerId, fingerprint: f.fingerprint, details: f.details }).onConflictDoNothing().returning({ id: riskSignals.id });
    if (ins.length) { added += 1; roles.set(route, (roles.get(route) ?? 0) + 1); }
  }
  for (const [role, count] of roles) {
    await createActionItem(db, { kind: 'ai.newSignals', assigneeRole: role as 'COMPLIANCE', entityType: 'risk_signals', entityId: null, href: '/signals', params: { count, date: today }, dedupeKey: `ai.newSignals:${role}:${today}` });
  }
  return { enabled: true, added };
}

/** The signals this person may see: MDs see all; others only their role's route. */
const routesFor = (actor: Actor) => (can(actor, 'signals.scan') ? null : (['COLLECTION', 'COMPLIANCE', 'OH'] as const).filter((r) => actor.roles.includes(r)));

export async function listRiskSignals(db: DbOrTx, actor: Actor, q: { status?: 'OPEN' | 'DISMISSED' } = {}) {
  assertCan(actor, 'signals.view');
  const routes = routesFor(actor);
  if (routes && routes.length === 0) return [];
  return db.select().from(riskSignals)
    .where(and(eq(riskSignals.status, q.status ?? 'OPEN'), routes ? inArray(riskSignals.routeRole, routes) : undefined))
    .orderBy(desc(riskSignals.createdAt)).limit(300);
}

const dismissInput = z.object({ id: z.uuid(), reason: z.string().trim().min(5, 'Say why this is fine.').max(500) }).strict();
export async function dismissRiskSignal(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'signals.view');
  const v = parseInput(dismissInput, input);
  await db.transaction(async (tx) => {
    const [s] = await tx.select().from(riskSignals).where(eq(riskSignals.id, v.id)).for('update');
    if (!s) throw new NotFoundError('This signal was not found.');
    const routes = routesFor(actor);
    if (routes && !routes.includes(s.routeRole as 'OH')) throw new ForbiddenError('This signal goes to another team.');
    if (s.status !== 'OPEN') throw new ConflictError('This signal was already dismissed.');
    await tx.update(riskSignals).set({ status: 'DISMISSED', dismissedBy: actor.staffId, dismissedAt: new Date(), dismissReason: v.reason }).where(eq(riskSignals.id, s.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'signals.dismissed', entityType: 'risk_signal', entityId: s.id, reason: v.reason, after: { kind: s.kind }, ip: actor.ip });
  });
}

