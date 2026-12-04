// Stage 10 · F — the morning brief (figures from the data; AI writes lines around placeholders; the verifier drops any line
// with a number not from a figure) and Ask MMGC-360 (AI only picks which read query answers the question; the query runs
// as the asker, inside their branch scope; the data never goes to AI).
import type { AiProvider } from '@mmgc/ai';
import { AiError } from '@mmgc/ai';
import { askQuestions, count, and, desc, eq, gte, morningBriefs, sql, type DbOrTx } from '@mmgc/db';
import { addDays, askRefusal, briefVerify, maskQuestion, plainBrief, todayIST, ASK_TOOLS, type AskTool, type BriefFigure } from '@mmgc/domain';
import { ConflictError, ForbiddenError, ValidationError, assertCan, branchScope, can, getSetting, type Actor, type Permission } from '@mmgc/platform';

const rs = (paise: string | number | bigint | null | undefined) => `₹${(Number(paise ?? 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const n = (x: number | string | null | undefined) => Number(x ?? 0).toLocaleString('en-IN');
const rows = async <T>(db: DbOrTx, q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];

/** Figures for a business date (about the day before). Each from one query; a failed one is left out and marked. */
export async function briefFigures(db: DbOrTx, day: string): Promise<{ figures: BriefFigure[]; failed: string[] }> {
  const y = addDays(day, -1);
  const q: [string, string, ReturnType<typeof sql>, (r: Record<string, string | number | null>) => string][] = [
    ['loansOpened', `Gold and EMI loans opened on ${y}`, sql`SELECT count(*)::int AS c, coalesce(sum(principal_paise), 0)::text AS s FROM loans WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date = ${y}::date`, (r) => `${n(r.c)} (${rs(r.s)})`],
    ['collected', `Collected on ${y}`, sql`SELECT coalesce(sum(amount_paise), 0)::text AS s, count(*)::int AS c FROM payments WHERE business_date = ${y}::date AND reversed_by_request_id IS NULL`, (r) => `${rs(r.s)} in ${n(r.c)} payments`],
    ['liveLoans', 'Live loans', sql`SELECT count(*)::int AS c, coalesce(sum(principal_paise), 0)::text AS s FROM loans WHERE status <> 'CLOSED'`, (r) => `${n(r.c)} (${rs(r.s)} lent)`],
    ['waiting', 'Requests waiting for a decision', sql`SELECT count(*)::int AS c FROM requests WHERE status = 'PENDING'`, (r) => n(r.c)],
    ['onList', 'Customers on today’s collection list', sql`SELECT count(*)::int AS c FROM collection_list_items WHERE business_date = ${day}::date`, (r) => n(r.c)],
    ['frozen', 'Gold lots frozen', sql`SELECT count(*)::int AS c FROM gold_lots WHERE frozen`, (r) => n(r.c)],
    ['signals', 'Open risk signals', sql`SELECT count(*)::int AS c FROM risk_signals WHERE status = 'OPEN'`, (r) => n(r.c)],
  ];
  const figures: BriefFigure[] = []; const failed: string[] = [];
  for (const [key, label, query, fmt] of q) {
    try { const [r] = await rows<Record<string, string | number | null>>(db, query); figures.push({ key, label, value: fmt(r!) }); } catch { failed.push(label); }
  }
  return { figures, failed };
}

/** Worker (07:00 IST) or an MD's "build now": once a day. */
export async function buildMorningBrief(db: DbOrTx, ai: AiProvider | null, now = new Date()): Promise<{ built: boolean }> {
  const day = todayIST(now);
  const [done] = await db.select({ id: morningBriefs.id }).from(morningBriefs).where(eq(morningBriefs.businessDate, day));
  if (done) return { built: false };
  const { figures, failed } = await briefFigures(db, day);
  let lines = plainBrief(figures); let dropped = 0; let source = 'PLAIN';
  if (ai) {
    try {
      const w = await ai.writeBrief({ figures: figures.map(({ key, label }) => ({ key, label })), date: day });
      const v = briefVerify(w.lines, figures);
      if (v.lines.length) { lines = v.lines; dropped = v.dropped; source = 'AI'; }
    } catch (e) { if (!(e instanceof AiError)) throw e; }
  }
  for (const f of failed) lines.push(`Not available today: ${f}.`);
  await db.insert(morningBriefs).values({ businessDate: day, figures, lines, dropped, source }).onConflictDoNothing();
  return { built: true };
}

/** brief.view: the latest brief, if this person is a recipient (MDs always; the OH when ai.morningBrief.recipients says so). */
export async function latestBrief(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'brief.view');
  const who = await getSetting(db, 'ai.morningBrief.recipients');
  const isMd = actor.roles.includes('MD');
  if (!isMd && who?.who !== 'MDS_AND_OH') return { brief: null, recipientsSet: !!who, allowed: false };
  const [b] = await db.select().from(morningBriefs).orderBy(desc(morningBriefs.businessDate)).limit(1);
  return { brief: b ?? null, recipientsSet: !!who, allowed: true };
}

// ---------------------------------------------------------------- Ask MMGC-360

const TOOLS: Record<AskTool, { description: string; args: string[]; permission: Permission }> = {
  OPEN_LOANS: { description: 'Live (not closed) loans, newest first, with amounts', args: [], permission: 'loans.view' },
  CUSTOMER_LOANS: { description: 'All loans of one customer by customer id like CID0901', args: ['cid'], permission: 'loans.view' },
  ON_COLLECTION_LIST: { description: 'Customers on today’s collection list (overdue, band, promises) with days overdue and amount due', args: [], permission: 'loans.view' },
  REQUESTS_WAITING: { description: 'Requests waiting for a decision (loans, top-ups, renewals, …), optionally of one type', args: ['type'], permission: 'requests.view' },
  COLLECTED_BETWEEN: { description: 'Payments taken between two dates (inclusive)', args: ['from', 'to'], permission: 'loans.view' },
  FROZEN_LOTS: { description: 'Gold lots that are frozen', args: [], permission: 'custody.view' },
};
export interface AskAnswer { tool: AskTool; title: string; summary: string; columns: string[]; rows: { cells: string[]; href: string | null }[] }

async function runTool(db: DbOrTx, actor: Actor, tool: AskTool, a: Record<string, string>): Promise<AskAnswer> {
  const t = TOOLS[tool];
  if (!can(actor, t.permission)) throw new ForbiddenError('You cannot see this list.');
  const b = branchScope(actor, t.permission);
  const inBranch = (col: string) => (b ? sql`AND ${sql.raw(col)} = ${b}::uuid` : sql``);
  const date = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
  switch (tool) {
    case 'OPEN_LOANS': case 'CUSTOMER_LOANS': {
      const cid = (a.cid ?? '').toUpperCase();
      if (tool === 'CUSTOMER_LOANS' && !/^CID\d+$/.test(cid)) throw new ValidationError('Say the customer id, like CID0901.');
      const r = await rows<{ id: string; sub_head: string; cid: string; status: string; p: string }>(db, sql`SELECT l.id, l.sub_head, c.cid, l.status::text AS status, l.principal_paise::text AS p
        FROM loans l JOIN customers c ON c.id = l.customer_id WHERE ${tool === 'OPEN_LOANS' ? sql`l.status <> 'CLOSED'` : sql`c.cid = ${cid}`} ${inBranch('c.branch_id')}
        ORDER BY l.created_at DESC LIMIT 200`);
      const total = r.reduce((s, x) => s + BigInt(x.p), 0n);
      return { tool, title: tool === 'OPEN_LOANS' ? 'Live loans' : `Loans of ${cid}`, summary: `${n(r.length)} loans, ${rs(total)} lent${r.length === 200 ? ' (first 200)' : ''}`,
        columns: ['Loan', 'Customer', 'Status', 'Amount'], rows: r.map((x) => ({ cells: [x.sub_head, x.cid, x.status, rs(x.p)], href: `/loans/${x.id}` })) };
    }
    case 'ON_COLLECTION_LIST': {
      const r = await rows<{ cid: string; reason: string; d: number; due: string }>(db, sql`SELECT c.cid, i.reason::text AS reason, i.days_overdue AS d, i.due_paise::text AS due
        FROM collection_list_items i JOIN customers c ON c.id = i.customer_id WHERE i.business_date = ${todayIST()}::date ${inBranch('c.branch_id')} ORDER BY i.days_overdue DESC LIMIT 200`);
      return { tool, title: 'Today’s collection list', summary: `${n(r.length)} customers`, columns: ['Customer', 'Why', 'Days overdue', 'Due'],
        rows: r.map((x) => ({ cells: [x.cid, x.reason, String(x.d), rs(x.due)], href: `/customers/${x.cid}` })) };
    }
    case 'REQUESTS_WAITING': {
      const type = (a.type ?? '').toUpperCase().replace(/[^A-Z_]/g, '');
      const r = await rows<{ id: string; ref: string; type: string; cid: string | null; amt: string | null }>(db, sql`SELECT r.id, r.ref, r.type, c.cid, r.amount_paise::text AS amt
        FROM requests r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.status = 'PENDING' ${type ? sql`AND r.type = ${type}` : sql``} ${inBranch('r.branch_id')}
        ORDER BY r.raised_at LIMIT 200`);
      return { tool, title: 'Requests waiting', summary: `${n(r.length)} waiting`, columns: ['Request', 'Type', 'Customer', 'Amount'],
        rows: r.map((x) => ({ cells: [x.ref, x.type, x.cid ?? '—', x.amt ? rs(x.amt) : '—'], href: `/approvals?view=open&open=${x.id}` })) };
    }
    case 'COLLECTED_BETWEEN': {
      const from = date(a.from); const to = date(a.to) ?? from;
      if (!from || !to) throw new ValidationError('Say the dates, like “from 1 December to 3 December”.');
      const r = await rows<{ receipt: string; cid: string; d: string; amt: string }>(db, sql`SELECT p.receipt_no AS receipt, c.cid, p.business_date::text AS d, p.amount_paise::text AS amt
        FROM payments p JOIN customers c ON c.id = p.customer_id WHERE p.business_date BETWEEN ${from}::date AND ${to}::date AND p.reversed_by_request_id IS NULL ${inBranch('p.branch_id')}
        ORDER BY p.business_date, p.receipt_no LIMIT 500`);
      const total = r.reduce((s, x) => s + BigInt(x.amt), 0n);
      return { tool, title: `Collected ${from} to ${to}`, summary: `${rs(total)} in ${n(r.length)} payments`, columns: ['Receipt', 'Customer', 'Date', 'Amount'],
        rows: r.map((x) => ({ cells: [x.receipt, x.cid, x.d, rs(x.amt)], href: `/customers/${x.cid}` })) };
    }
    case 'FROZEN_LOTS': {
      const r = await rows<{ id: string; lot_no: string }>(db, sql`SELECT g.id, g.lot_no FROM gold_lots g WHERE g.frozen ${inBranch('g.branch_id')} ORDER BY g.lot_no LIMIT 200`);
      return { tool, title: 'Frozen gold lots', summary: `${n(r.length)} frozen`, columns: ['Lot'], rows: r.map((x) => ({ cells: [x.lot_no], href: `/custody/lots/${x.id}` })) };
    }
  }
}

export type AskResult = { kind: 'ANSWER'; answer: AskAnswer } | { kind: 'REFUSED'; why: 'PAY' | 'PERMISSIONS' | 'IDENTITY' } | { kind: 'UNKNOWN'; reason: string };

/** ask.use: answer a plain question from live data, within the asker's permissions. */
export async function askMmgc(db: DbOrTx, ai: AiProvider | null, actor: Actor, question: string): Promise<AskResult> {
  assertCan(actor, 'ask.use');
  const q = question.trim();
  if (q.length < 3 || q.length > 500) throw new ValidationError('Ask a question of up to 500 characters.');
  if (!actor.roles.includes('MD')) {
    const { perDay } = (await getSetting(db, 'ai.ask'))!;
    const [{ c } = { c: 0 }] = await db.select({ c: count() }).from(askQuestions)
      .where(and(eq(askQuestions.staffId, actor.staffId), gte(askQuestions.createdAt, sql`(${todayIST()}::date AT TIME ZONE 'Asia/Kolkata')`)));
    if (c >= perDay) throw new ConflictError(`You have asked ${perDay} questions today. Ask again tomorrow.`);
  }
  const refused = askRefusal(q);
  if (refused) {
    await db.insert(askQuestions).values({ staffId: actor.staffId, question: q, refused });
    return { kind: 'REFUSED', why: refused };
  }
  if (!ai) throw new ValidationError('Ask MMGC-360 needs AI, which is not switched on.');
  const visible = ASK_TOOLS.filter((t) => can(actor, TOOLS[t].permission));
  const route = await ai.routeQuestion({ question: maskQuestion(q), today: todayIST(), tools: visible.map((t) => ({ name: t, description: TOOLS[t].description, args: TOOLS[t].args })) },
    { actorStaffId: actor.staffId, entityType: null, entityId: null });
  const tool = visible.find((t) => t === route.tool);
  if (!tool) {
    await db.insert(askQuestions).values({ staffId: actor.staffId, question: q, refused: 'UNKNOWN' });
    return { kind: 'UNKNOWN', reason: route.reason };
  }
  const answer = await runTool(db, actor, tool, route.args);
  await db.insert(askQuestions).values({ staffId: actor.staffId, question: q, tool, args: route.args, rowCount: answer.rows.length });
  return { kind: 'ANSWER', answer };
}

/** ask.use: my questions; MDs see everyone's. */
export async function askHistory(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'ask.use');
  const all = actor.roles.includes('MD');
  return db.select().from(askQuestions).where(all ? undefined : eq(askQuestions.staffId, actor.staffId)).orderBy(desc(askQuestions.createdAt)).limit(200);
}
