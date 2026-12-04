// Stage 8 · D — transfers, adjustments and manual journals (PDF §13.1: "Adjustments and internal transfers: recorded with
// two-person approval; amounts above a set limit also need the OH").
//   prepare → an Accounts person, with a reason and a document; Σ DR = Σ CR; never on an account kept by its own records
//             (loans, receivables, investors, pledges, stock, tax payable); a transfer moves only between cash, bank, IPM.
//   check   → another Accounts person (DB). At or below accounts.adjustmentApprovals it posts at once; above, it waits
//             for the OH (not the preparer), whose approval posts it.
import { z } from 'zod';
import { eq, inArray, ledgerAccounts, manualJournals, sql, type DbOrTx } from '@mmgc/db';
import { CONTROL_ACCOUNT_KINDS, JOURNAL_KINDS, MONEY_ACCOUNT_KINDS, formatINR, todayIST, type JournalKind } from '@mmgc/domain';
import { ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, getSetting, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { post } from './post';

const uuid = z.string().uuid();
export const JOURNAL_DOC_KEY = /^journals\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;
const lineSchema = z.object({ accountId: uuid, side: z.enum(['DR', 'CR']), amountPaise: z.union([z.string().regex(/^[1-9][0-9]{0,14}$/), z.bigint().positive()]).transform((v) => BigInt(v)) });
const prepareSchema = z.object({
  kind: z.enum(JOURNAL_KINDS), businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), branchId: uuid, reason: z.string().trim().min(3).max(1000),
  documentKey: z.string().regex(JOURNAL_DOC_KEY, 'Attach the supporting document'), lines: z.array(lineSchema).min(2).max(20),
});
type StoredLine = { accountId: string; side: 'DR' | 'CR'; amountPaise: string };
const TXN_KIND: Record<JournalKind, 'TRANSFER' | 'ADJUSTMENT' | 'JOURNAL'> = { TRANSFER: 'TRANSFER', ADJUSTMENT: 'ADJUSTMENT', JOURNAL: 'JOURNAL' };

/** journals.prepare — a transfer, adjustment or journal waiting for a second person. */
export async function prepareJournal(db: DbOrTx, actor: Actor, input: z.input<typeof prepareSchema>) {
  assertCan(actor, 'journals.prepare');
  const v = parseInput(prepareSchema, input);
  if (v.businessDate > todayIST()) throw new ValidationError('The date cannot be in the future.');
  const rules = await getSetting(db, 'accounts.adjustmentApprovals');
  if (!rules) throw new ValidationError('An MD must set above which amount a transfer, adjustment or journal also needs the OH, in Settings.');
  const dr = v.lines.filter((l) => l.side === 'DR').reduce((s, l) => s + l.amountPaise, 0n);
  const cr = v.lines.filter((l) => l.side === 'CR').reduce((s, l) => s + l.amountPaise, 0n);
  if (dr !== cr || dr === 0n) throw new ValidationError(`Debits (${formatINR(dr)}) and credits (${formatINR(cr)}) must be equal.`);
  if (!v.lines.some((l) => l.side === 'DR') || !v.lines.some((l) => l.side === 'CR')) throw new ValidationError('Enter at least one debit and one credit.');
  const ids = [...new Set(v.lines.map((l) => l.accountId))];
  const accts = await db.select().from(ledgerAccounts).where(inArray(ledgerAccounts.id, ids));
  if (accts.length !== ids.length || accts.some((a) => !a.active)) throw new ValidationError('Choose active accounts only.');
  const control = accts.find((a) => (CONTROL_ACCOUNT_KINDS as readonly string[]).includes(a.kind));
  if (control) throw new ValidationError(`${control.name} is kept by its own records (loans, receivables, investors, pledges, stock, tax); it cannot be changed by a journal.`);
  if (v.kind === 'TRANSFER' && accts.some((a) => !(MONEY_ACCOUNT_KINDS as readonly string[]).includes(a.kind))) throw new ValidationError('A transfer moves money between cash, bank and IPM accounts only.');
  const lines: StoredLine[] = v.lines.map((l) => ({ accountId: l.accountId, side: l.side, amountPaise: l.amountPaise.toString() }));
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(manualJournals).values({
      kind: v.kind, businessDate: v.businessDate, branchId: v.branchId, reason: v.reason, documentKey: v.documentKey, lines, totalPaise: dr,
      needsOh: dr > BigInt(rules.ohAbovePaise), preparedBy: actor.staffId,
    }).returning();
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'journal.prepared', entityType: 'manual_journal', entityId: row!.id, after: { kind: v.kind, totalPaise: dr.toString() }, ip: actor.ip });
    return { journalId: row!.id, needsOh: row!.needsOh };
  });
}

async function postJournal(tx: DbOrTx, actor: Actor, j: typeof manualJournals.$inferSelect) {
  const lines = j.lines as StoredLine[];
  const codes = new Map((await tx.select({ id: ledgerAccounts.id, code: ledgerAccounts.code }).from(ledgerAccounts).where(inArray(ledgerAccounts.id, lines.map((l) => l.accountId)))).map((a) => [a.id, a.code]));
  const { transactionId } = await post(tx, actor, {
    kind: TXN_KIND[j.kind as JournalKind], businessDate: j.businessDate, branchId: j.branchId, source: { type: 'manual_journal', id: j.id }, narration: j.reason.slice(0, 200),
    entries: lines.map((l) => ({ accountCode: codes.get(l.accountId)!, side: l.side, amountPaise: BigInt(l.amountPaise) })),
  } as never);
  return transactionId;
}

/**
 * journals.check — the second person: an Accounts person checks a PREPARED entry (posted at once unless it needs the OH);
 * the OH approves a CHECKED one (posted). Neither may be the preparer (DB).
 */
export async function approveJournal(db: DbOrTx, actor: Actor, input: { journalId: string }) {
  assertCan(actor, 'journals.check');
  const v = parseInput(z.object({ journalId: uuid }), input);
  return db.transaction(async (tx) => {
    const [j] = await tx.select().from(manualJournals).where(eq(manualJournals.id, v.journalId)).for('update');
    if (!j) throw new NotFoundError('This entry was not found.');
    assertDifferentPeople(j.preparedBy, actor.staffId, 'preparing and approving a transfer, adjustment or journal');
    if (j.status === 'PREPARED') {
      if (!actor.roles.includes('ACCOUNTS')) throw new ValidationError('Another Accounts person checks it first.');
      if (!j.needsOh) {
        const transactionId = await postJournal(tx, actor, j);
        await tx.update(manualJournals).set({ status: 'POSTED', checkedBy: actor.staffId, checkedAt: new Date(), ledgerTransactionId: transactionId }).where(eq(manualJournals.id, j.id));
        await recordAudit(tx, { actorStaffId: actor.staffId, action: 'journal.posted', entityType: 'manual_journal', entityId: j.id, after: { transactionId }, ip: actor.ip });
        return { status: 'POSTED' as const };
      }
      await tx.update(manualJournals).set({ status: 'CHECKED', checkedBy: actor.staffId, checkedAt: new Date() }).where(eq(manualJournals.id, j.id));
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'journal.checked', entityType: 'manual_journal', entityId: j.id, after: {}, ip: actor.ip });
      return { status: 'CHECKED' as const };
    }
    if (j.status === 'CHECKED') {
      if (!actor.roles.includes('OH')) throw new ValidationError(`Above the limit the OH also approves (${formatINR(j.totalPaise)}).`);
      const transactionId = await postJournal(tx, actor, j);
      await tx.update(manualJournals).set({ status: 'POSTED', ohApprovedBy: actor.staffId, ohApprovedAt: new Date(), ledgerTransactionId: transactionId }).where(eq(manualJournals.id, j.id));
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'journal.posted', entityType: 'manual_journal', entityId: j.id, after: { transactionId, oh: true }, ip: actor.ip });
      return { status: 'POSTED' as const };
    }
    throw new ConflictError('This entry is already decided.');
  });
}

/** journals.check — refuse with a reason (not the preparer). */
export async function rejectJournal(db: DbOrTx, actor: Actor, input: { journalId: string; reason: string }) {
  assertCan(actor, 'journals.check');
  const v = parseInput(z.object({ journalId: uuid, reason: z.string().trim().min(3).max(1000) }), input);
  return db.transaction(async (tx) => {
    const [j] = await tx.select().from(manualJournals).where(eq(manualJournals.id, v.journalId)).for('update');
    if (!j) throw new NotFoundError('This entry was not found.');
    if (j.status !== 'PREPARED' && j.status !== 'CHECKED') throw new ConflictError('This entry is already decided.');
    assertDifferentPeople(j.preparedBy, actor.staffId, 'preparing and refusing a transfer, adjustment or journal');
    await tx.update(manualJournals).set({ status: 'REJECTED', rejectedBy: actor.staffId, rejectReason: v.reason }).where(eq(manualJournals.id, j.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'journal.rejected', entityType: 'manual_journal', entityId: j.id, after: { reason: v.reason }, ip: actor.ip });
  });
}

export interface JournalRow {
  id: string; kind: JournalKind; status: string; business_date: string; branch: string; reason: string; total: string; needs_oh: boolean;
  prepared_by: string; preparer: string; checker: string | null; oh: string | null; reject_reason: string | null; lines: { account: string; side: 'DR' | 'CR'; amount: string }[];
}

/** journals.view — transfers, adjustments and journals, newest first. */
export async function listJournals(db: DbOrTx, actor: Actor): Promise<JournalRow[]> {
  assertCan(actor, 'journals.view');
  return (await db.execute(sql`SELECT j.id, j.kind, j.status, j.business_date::text, b.name AS branch, j.reason, j.total_paise::text AS total, j.needs_oh,
      j.prepared_by, p.name AS preparer, c.name AS checker, o.name AS oh, j.reject_reason,
      (SELECT json_agg(json_build_object('account', a.name, 'side', l->>'side', 'amount', l->>'amountPaise')) FROM jsonb_array_elements(j.lines) l JOIN ledger_accounts a ON a.id = (l->>'accountId')::uuid) AS lines
    FROM manual_journals j JOIN branches b ON b.id = j.branch_id JOIN staff p ON p.id = j.prepared_by LEFT JOIN staff c ON c.id = j.checked_by LEFT JOIN staff o ON o.id = j.oh_approved_by
    ORDER BY j.created_at DESC LIMIT 200`)).rows as unknown as JournalRow[];
}

/** Accounts a journal may use (not kept by their own records), for the form. */
export async function journalAccounts(db: DbOrTx): Promise<{ id: string; name: string; code: string; kind: string }[]> {
  return (await db.execute(sql`SELECT id, name, code, kind::text AS kind FROM ledger_accounts WHERE active AND kind::text NOT IN (${sql.join(CONTROL_ACCOUNT_KINDS.map((k) => sql`${k}`), sql`, `)}) ORDER BY kind, name`)).rows as never;
}

/** journals.view — the supporting document. */
export async function locateJournalDocument(db: DbOrTx, actor: Actor, journalId: string): Promise<{ s3Key: string; mime: string; fileName: string }> {
  assertCan(actor, 'journals.view');
  const [j] = await db.select({ key: manualJournals.documentKey }).from(manualJournals).where(eq(manualJournals.id, journalId));
  if (!j) throw new NotFoundError('This entry was not found.');
  const ext = j.key.split('.').pop()!;
  return { s3Key: j.key, mime: ({ jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' } as Record<string, string>)[ext]!, fileName: `document.${ext}` };
}
