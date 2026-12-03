// Stage 7 · B2d: the IPM member's statement of the pledges in their name (DV 7.037 / 7.039 — monthly on WhatsApp by
// default, signed back), the AI's read of an institution's pledge receipt (DV 7.104 fields; the Banker checks every
// figure before saving — nothing is saved from the read itself), and the dashboard's pledges-due tile.
import { z } from 'zod';
import {
  and, asc, eq, inArray, institutionBranches, institutions, ipmMemberStatements, ipmMembers, isNotNull, pledgeChanges, pledges, sql, type DbOrTx,
} from '@mmgc/db';
import { addDays, ipmStatementLineSchema, ipmStatementPeriod, type IpmStatementLine } from '@mmgc/domain';
import {
  NotFoundError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, createActionItem, filesBucket, getObjectBytes, getSetting, parseInput,
  recordAudit, sniffDocumentMime, type Actor,
} from '@mmgc/platform';
import { PLEDGE_FILE_KEY, currentTerms, istToday, owedWith, pledgeInterestPaid } from './pledges';

type S3Client = Parameters<typeof getObjectBytes>[0];

// ------------------------------------------------------------------------------------------------ AI receipt read

/** The minimal AI surface used here (the Stage 2 provider's extractDocument). */
export interface PledgeReceiptReader {
  extractDocument(input: { purpose: 'PLEDGE_RECEIPT'; images: { mediaType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf'; dataBase64: string }[]; schemaName: 'PLEDGE_RECEIPT' },
    ctx?: { staffId?: string | null; entityType?: string; entityId?: string }): Promise<{ fields: Record<string, { value: string | null; confidence: number }> }>;
}

/** The form's fields (as the Banker types them) with the AI's read and its confidence. */
export type PledgeReceiptSuggestion = Record<
  'institutionPledgeNo' | 'receiptDate' | 'dueDate' | 'received' | 'ratePct' | 'charges' | 'grossGrams' | 'netGrams' | 'valuation' | 'nameOnReceipt',
  { value: string | null; confidence: number }
>;

/** A read below this confidence is marked for the Banker to look at twice (engineering choice; every figure is checked). */
export const PLEDGE_RECEIPT_LOW_CONFIDENCE = 0.85;

const money = (v: string | null) => {
  if (v === null) return null;
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(v.replace(/[,\s₹]|Rs\.?/gi, ''));
  return m ? `${m[1]}.${(m[2] ?? '0').padEnd(2, '0')}` : null;
};
const decimal = (v: string | null, places: number) => {
  if (v === null) return null;
  const n = Number(v.replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n.toFixed(places) : null;
};
const isoDate = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

/**
 * pledges.manage — the AI reads the receipt photo already stored for this pledge (pledging.operations.aiReadReceipts
 * must be on, and the AI configured). Returns suggestions only: the Banker checks each figure and saves the form.
 */
export async function readPledgeReceipt(db: DbOrTx, s3: S3Client, actor: Actor, input: { pledgeId: string; fileKey: string }, ai: PledgeReceiptReader | null): Promise<PledgeReceiptSuggestion> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(z.object({ pledgeId: z.uuid(), fileKey: z.string().regex(PLEDGE_FILE_KEY) }), input);
  const [p] = await db.select({ id: pledges.id, branchId: pledges.branchId }).from(pledges).where(eq(pledges.id, inp.pledgeId));
  if (!p || !can(actor, 'pledges.manage', { branchId: p.branchId }) || PLEDGE_FILE_KEY.exec(inp.fileKey)![1] !== p.id) throw new NotFoundError('This pledge was not found.');
  if (!(await getSetting(db, 'pledging.operations')).aiReadReceipts) throw new ValidationError('The AI read of pledge receipts is off (Settings). Type the figures from the receipt.');
  if (!ai) throw new ValidationError('The AI is not set up on this server. Type the figures from the receipt.');
  const bytes = await getObjectBytes(s3, filesBucket(), inp.fileKey);
  const mime = sniffDocumentMime(bytes);
  if (!mime) throw new ValidationError('This file cannot be read. Type the figures from the receipt.');
  const r = await ai.extractDocument(
    { purpose: 'PLEDGE_RECEIPT', schemaName: 'PLEDGE_RECEIPT', images: [{ mediaType: mime, dataBase64: Buffer.from(bytes).toString('base64') }] },
    { staffId: actor.staffId, entityType: 'pledge', entityId: p.id },
  );
  const f = (k: string) => r.fields[k] ?? { value: null, confidence: 0 };
  const read = (k: string, clean: (v: string | null) => string | null) => {
    const v = clean(f(k).value);
    return { value: v, confidence: v === null ? 0 : f(k).confidence };
  };
  const text = (v: string | null) => (v && v.trim() ? v.trim().slice(0, 120) : null);
  return {
    institutionPledgeNo: read('pledgeNo', (v) => text(v)?.slice(0, 60) ?? null), receiptDate: read('receiptDate', isoDate), dueDate: read('dueDate', isoDate),
    received: read('amountRupees', money), ratePct: read('ratePercentPerYear', (v) => decimal(v, 2)), charges: read('chargesRupees', money),
    grossGrams: read('grossWeightGrams', (v) => decimal(v, 3)), netGrams: read('netWeightGrams', (v) => decimal(v, 3)), valuation: read('valuationRupees', money),
    nameOnReceipt: read('nameOnReceipt', text),
  };
}

// ------------------------------------------------------------------------------------------------ member statements

const statementItem = (m: { id: string; branchId: string; ref: string }, kind: string, role: 'BANKER' | 'MD', statementId: string, params: Record<string, unknown>) => ({
  kind, assigneeRole: role, branchId: m.branchId, entityType: 'ipm_member', entityId: m.id, href: `/funding/ipm-members/${m.id}#statements`,
  params: { ref: m.ref, ...params }, dedupeKey: `${kind}:${statementId}`,
});

/** The principal of a pledge as it stood at the end of `onDate` (the received amount, then each confirmed change). */
async function principalOn(db: DbOrTx, p: typeof pledges.$inferSelect, onDate: string): Promise<bigint> {
  const [c] = await db.select({ v: pledgeChanges.newPrincipalPaise }).from(pledgeChanges)
    .where(and(eq(pledgeChanges.pledgeId, p.id), isNotNull(pledgeChanges.confirmedAt), sql`${pledgeChanges.effectiveDate} <= ${onDate}`))
    .orderBy(sql`${pledgeChanges.effectiveDate} DESC`, sql`${pledgeChanges.confirmedAt} DESC`).limit(1);
  return c?.v ?? p.receivedPaise ?? p.amountPaise;
}

/**
 * Job (idempotent): on the first run of a period, one statement per IPM member who had money out in their name in the
 * period just ended (pledges whose money came in by its end and were not released before it began). The Banker sends it.
 */
export async function runIpmMemberStatements(db: DbOrTx, asOf: string = istToday()): Promise<{ statements: number; period: { from: string; to: string } | null }> {
  const every = (await getSetting(db, 'pledging.operations')).memberStatement;
  if (every === 'OFF') return { statements: 0, period: null };
  const period = ipmStatementPeriod(asOf, every);
  if (!period) return { statements: 0, period: null };
  const rows = await db.select({ p: pledges, inst: institutions.name, ib: institutionBranches.name }).from(pledges)
    .innerJoin(institutionBranches, eq(institutionBranches.id, pledges.institutionBranchId)).innerJoin(institutions, eq(institutions.id, institutionBranches.institutionId))
    .where(and(isNotNull(pledges.moneyInDate), sql`${pledges.moneyInDate} <= ${period.to}`,
      sql`(${pledges.releasedAt} IS NULL OR (${pledges.releasedAt} AT TIME ZONE 'Asia/Kolkata')::date >= ${period.from})`))
    .orderBy(asc(pledges.ref));
  const byMember = new Map<string, IpmStatementLine[]>();
  for (const r of rows) {
    const releasedBy = r.p.releasedAt && r.p.releasedAt.toISOString() <= `${period.to}T18:30:00.000Z`;
    const line = ipmStatementLineSchema.parse({
      pledgeId: r.p.id, ref: r.p.ref, institution: `${r.inst} · ${r.ib}`, institutionPledgeNo: r.p.institutionPledgeNo, receiptDate: r.p.receiptDate,
      principalPaise: String(releasedBy ? 0n : await principalOn(db, r.p, period.to)), dueDate: r.p.dueDate, status: releasedBy ? 'RELEASED' : 'OPEN',
    });
    byMember.set(r.p.memberId, [...(byMember.get(r.p.memberId) ?? []), line]);
  }
  if (byMember.size === 0) return { statements: 0, period };
  const members = await db.select().from(ipmMembers).where(inArray(ipmMembers.id, [...byMember.keys()]));
  let made = 0;
  for (const m of members) {
    const lines = byMember.get(m.id)!;
    const total = lines.reduce((a, l) => a + BigInt(l.principalPaise), 0n);
    const [s] = await db.insert(ipmMemberStatements).values({ memberId: m.id, periodFrom: period.from, periodTo: period.to, lines, totalPaise: total })
      .onConflictDoNothing().returning({ id: ipmMemberStatements.id });
    if (!s) continue;
    made += 1;
    await createActionItem(db, statementItem(m, 'funding.ipmStatementToSend', 'BANKER', s.id, { date: period.to }));
  }
  return { statements: made, period };
}

export interface IpmStatementView {
  id: string; memberId: string; periodFrom: string; periodTo: string; lines: IpmStatementLine[]; totalPaise: bigint; status: string;
  sentBy: string | null; sentAt: Date | null; answeredBy: string | null; answeredAt: Date | null; signedFileKey: string | null; note: string | null;
}
const view = (r: typeof ipmMemberStatements.$inferSelect): IpmStatementView => ({
  id: r.id, memberId: r.memberId, periodFrom: r.periodFrom, periodTo: r.periodTo, lines: z.array(ipmStatementLineSchema).parse(r.lines), totalPaise: r.totalPaise,
  status: r.status, sentBy: r.sentBy, sentAt: r.sentAt, answeredBy: r.answeredBy, answeredAt: r.answeredAt, signedFileKey: r.signedFileKey, note: r.note,
});

async function memberInScope(db: DbOrTx, actor: Actor, memberId: string, permission: 'ipm.view' | 'ipm.manage') {
  const [m] = await db.select().from(ipmMembers).where(eq(ipmMembers.id, memberId));
  if (!m || !can(actor, permission, { branchId: m.branchId })) throw new NotFoundError('This IPM member was not found.');
  return m;
}

/** ipm.view — a member's statements, newest first. */
export async function listIpmStatements(db: DbOrTx, actor: Actor, memberId: string): Promise<IpmStatementView[]> {
  assertCan(actor, 'ipm.view');
  if (!z.uuid().safeParse(memberId).success) throw new NotFoundError('This IPM member was not found.');
  await memberInScope(db, actor, memberId, 'ipm.view');
  const rows = await db.select().from(ipmMemberStatements).where(eq(ipmMemberStatements.memberId, memberId)).orderBy(sql`${ipmMemberStatements.periodFrom} DESC`);
  return rows.map(view);
}

/** ipm.view — one statement with its member (for the printable page and the WhatsApp text). */
export async function getIpmStatement(db: DbOrTx, actor: Actor, statementId: string) {
  assertCan(actor, 'ipm.view');
  if (!z.uuid().safeParse(statementId).success) throw new NotFoundError('This statement was not found.');
  const [r] = await db.select().from(ipmMemberStatements).where(eq(ipmMemberStatements.id, statementId));
  if (!r) throw new NotFoundError('This statement was not found.');
  const m = await memberInScope(db, actor, r.memberId, 'ipm.view').catch(() => { throw new NotFoundError('This statement was not found.'); });
  return { statement: view(r), member: { id: m.id, ref: m.ref, name: m.fullName, phone: m.phone } };
}

async function lockStatement(db: DbOrTx, actor: Actor, statementId: string) {
  if (!z.uuid().safeParse(statementId).success) throw new NotFoundError('This statement was not found.');
  const [r] = await db.select().from(ipmMemberStatements).where(eq(ipmMemberStatements.id, statementId)).for('update');
  if (!r) throw new NotFoundError('This statement was not found.');
  const m = await memberInScope(db, actor, r.memberId, 'ipm.manage').catch(() => { throw new NotFoundError('This statement was not found.'); });
  return { r, m };
}

/** ipm.manage — the Banker sent the statement to the member (WhatsApp). The signed copy is awaited next. */
export async function markIpmStatementSent(db: DbOrTx, actor: Actor, input: { statementId: string }): Promise<void> {
  assertCan(actor, 'ipm.manage');
  await db.transaction(async (tx) => {
    const { r, m } = await lockStatement(tx, actor, input.statementId);
    if (r.status !== 'TO_SEND') throw new ValidationError('This statement was already sent.');
    await tx.update(ipmMemberStatements).set({ status: 'SENT', sentBy: actor.staffId, sentAt: sql`now()` }).where(eq(ipmMemberStatements.id, r.id));
    await completeActionItemsByDedupeKey(tx, `funding.ipmStatementToSend:${r.id}`, actor.staffId);
    await createActionItem(tx, statementItem(m, 'funding.ipmStatementToConfirm', 'BANKER', r.id, { date: r.periodTo }));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'ipm.statement_sent', entityType: 'ipm_member_statement', entityId: r.id, after: { status: 'SENT' }, ip: actor.ip });
  });
}

const answerSchema = z.discriminatedUnion('outcome', [
  z.object({ statementId: z.uuid(), outcome: z.literal('CONFIRMED'), signedFileKey: z.string().regex(/^ipm-members\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/), note: z.string().trim().max(500).optional() }),
  z.object({ statementId: z.uuid(), outcome: z.literal('DISPUTED'), note: z.string().trim().min(3, 'Say what the member disputes.').max(1000) }),
]);

/**
 * ipm.manage — the member's answer: CONFIRMED with the signed copy (stored under the member), or DISPUTED with what
 * they dispute (the MDs are told — a pledge in a member's name they do not recognise is a serious matter).
 */
export async function answerIpmStatement(db: DbOrTx, actor: Actor, input: z.input<typeof answerSchema>): Promise<void> {
  assertCan(actor, 'ipm.manage');
  const inp = parseInput(answerSchema, input);
  await db.transaction(async (tx) => {
    const { r, m } = await lockStatement(tx, actor, inp.statementId);
    if (r.status !== 'SENT') throw new ValidationError(r.status === 'TO_SEND' ? 'Send the statement to the member first.' : 'This statement was already answered.');
    if (inp.outcome === 'CONFIRMED' && !inp.signedFileKey.startsWith(`ipm-members/${m.id}/`)) throw new ValidationError('Upload the signed copy of this member\'s statement.');
    await tx.update(ipmMemberStatements).set({
      status: inp.outcome, answeredBy: actor.staffId, answeredAt: sql`now()`, signedFileKey: inp.outcome === 'CONFIRMED' ? inp.signedFileKey : null, note: inp.note ?? null,
    }).where(eq(ipmMemberStatements.id, r.id));
    await completeActionItemsByDedupeKey(tx, `funding.ipmStatementToConfirm:${r.id}`, actor.staffId);
    if (inp.outcome === 'DISPUTED') await createActionItem(tx, statementItem(m, 'funding.ipmStatementDisputed', 'MD', r.id, { date: r.periodTo }));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'ipm.statement_answered', entityType: 'ipm_member_statement', entityId: r.id, before: { status: 'SENT' }, after: { status: inp.outcome }, ip: actor.ip });
  });
}

// ------------------------------------------------------------------------------------------------ dashboard tile

export interface PledgesDueTile {
  /** Live pledges (money in, not released) in the actor's branches. */
  count: number;
  borrowedPaise: bigint;
  interestOwedPaise: bigint;
  overdue: { count: number; paise: bigint };
  within7: { count: number; paise: bigint };
  within30: { count: number; paise: bigint };
  next: { id: string; ref: string; dueDate: string; principalPaise: bigint }[];
}

/** pledges.view — what MMGC owes institutions now and what falls due soon (by the institution's due date). */
export async function pledgesDueTile(db: DbOrTx, actor: Actor, today: string = istToday()): Promise<PledgesDueTile> {
  assertCan(actor, 'pledges.view');
  const live = (await db.select().from(pledges).where(inArray(pledges.status, ['ACTIVE', 'RELEASING'])))
    .filter((p) => p.moneyInDate && can(actor, 'pledges.view', { branchId: p.branchId }));
  const tile: PledgesDueTile = { count: 0, borrowedPaise: 0n, interestOwedPaise: 0n, overdue: { count: 0, paise: 0n }, within7: { count: 0, paise: 0n }, within30: { count: 0, paise: 0n }, next: [] };
  const dated: PledgesDueTile['next'] = [];
  for (const p of live) {
    const ct = await currentTerms(db, p);
    const paid = await pledgeInterestPaid(db, p.id);
    tile.count += 1;
    tile.borrowedPaise += ct.principalPaise;
    const owed = owedWith(ct, today) - paid;
    tile.interestOwedPaise += owed > 0n ? owed : 0n;
    if (!p.dueDate) continue;
    const band = p.dueDate < today ? tile.overdue : p.dueDate <= addDays(today, 7) ? tile.within7 : p.dueDate <= addDays(today, 30) ? tile.within30 : null;
    if (band) { band.count += 1; band.paise += ct.principalPaise; }
    dated.push({ id: p.id, ref: p.ref, dueDate: p.dueDate, principalPaise: ct.principalPaise });
  }
  tile.next = dated.sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 5);
  return tile;
}
