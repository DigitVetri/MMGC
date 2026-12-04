// Stage 8 · B — bank statements and reconciliation (PDF §13.1, §13.2; DV 8.123–8.134). Accounts imports an Excel / CSV
// statement (parsed by the web layer with the importer's reader and a column mapping); the lines are kept as imported;
// a line matches a ledger entry on that account automatically only when the amount AND the reference are equal (DV
// 8.126); any other match is proposed by one Accounts person and confirmed by another (DV 8.125); bank charges and
// interest are posted from their line (DV 8.131). statementFigure gives the daily close (C) the bank's balance.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  and, asc, bankMatches, bankStatementImports, bankStatementLines, desc, eq, inArray, ledgerAccounts, ledgerEntries, sql, type DbOrTx,
} from '@mmgc/db';
import { formatINR, normalisePaymentReference } from '@mmgc/domain';
import { ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { ensureAccount, post } from './post';

export const bankMappingSchema = z.object({
  date: z.string().trim().min(1, 'Name the date column'),
  description: z.string().trim().min(1, 'Name the description column'),
  reference: z.string().trim().nullable(),
  /** Either one signed amount column, or a debit (money out) and a credit (money in) column. */
  amount: z.string().trim().nullable(),
  debit: z.string().trim().nullable(),
  credit: z.string().trim().nullable(),
  balance: z.string().trim().min(1, 'Name the balance column'),
}).strict().refine((m) => (m.amount ? !m.debit && !m.credit : !!m.debit && !!m.credit), { message: 'Name one amount column, or a debit and a credit column', path: ['amount'] });
export type BankMapping = z.infer<typeof bankMappingSchema>;

export interface ParsedStatementLine { txnDate: string; description: string; reference: string | null; amountPaise: bigint; balancePaise: bigint }

const importSchema = z.object({
  accountId: z.uuid(), fileName: z.string().trim().min(1).max(200), fileSha256: z.string().regex(/^[0-9a-f]{64}$/), mapping: bankMappingSchema,
  lines: z.array(z.object({ txnDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), description: z.string(), reference: z.string().nullable(), amountPaise: z.bigint(), balancePaise: z.bigint() })).min(1, 'The statement has no lines').max(20000),
});

const lineHash = (accountId: string, l: ParsedStatementLine) =>
  createHash('sha256').update([accountId, l.txnDate, l.amountPaise.toString(), l.balancePaise.toString(), l.reference ?? '', l.description].join('|')).digest('hex');

async function bankAccount(db: DbOrTx, accountId: string) {
  const [a] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, accountId));
  if (!a || (a.kind !== 'BANK' && a.kind !== 'IPM')) throw new NotFoundError('This bank account was not found.');
  return a;
}

/** Each line's balance must follow from the one before (opening = first balance − first amount). */
export function checkStatementBalances(lines: ParsedStatementLine[]): { openingPaise: bigint; closingPaise: bigint } {
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.amountPaise === 0n) throw new ValidationError(`Line ${i + 1}: the amount is zero.`);
    if (i > 0 && lines[i - 1]!.balancePaise + lines[i]!.amountPaise !== lines[i]!.balancePaise) {
      throw new ValidationError(`Line ${i + 1}: the balance does not add up (${formatINR(lines[i - 1]!.balancePaise)} + ${formatINR(lines[i]!.amountPaise)} ≠ ${formatINR(lines[i]!.balancePaise)}). Check the file and the columns chosen.`);
    }
  }
  return { openingPaise: lines[0]!.balancePaise - lines[0]!.amountPaise, closingPaise: lines.at(-1)!.balancePaise };
}

/** bank.reconcile — import one statement; then the exact matches are made. */
export async function importBankStatement(db: DbOrTx, actor: Actor, input: unknown): Promise<{ importId: string; lines: number; autoMatched: number }> {
  assertCan(actor, 'bank.reconcile');
  const v = parseInput(importSchema, input);
  const lines = v.lines.map((l) => ({ ...l, reference: l.reference?.trim() ? normalisePaymentReference(l.reference) : null }));
  const { openingPaise, closingPaise } = checkStatementBalances(lines);
  const dates = lines.map((l) => l.txnDate).sort();
  return db.transaction(async (tx) => {
    await bankAccount(tx, v.accountId);
    const [dupFile] = await tx.select({ id: bankStatementImports.id }).from(bankStatementImports).where(and(eq(bankStatementImports.accountId, v.accountId), eq(bankStatementImports.fileSha256, v.fileSha256)));
    if (dupFile) throw new ConflictError('This file was imported before for this account.');
    const hashes = lines.map((l) => lineHash(v.accountId, l));
    if (new Set(hashes).size !== hashes.length) throw new ValidationError('The file has the same line twice. Check it with the bank.');
    const seen = await tx.select({ n: sql<number>`count(*)::int` }).from(bankStatementLines).where(and(eq(bankStatementLines.accountId, v.accountId), inArray(bankStatementLines.lineHash, hashes)));
    if (seen[0]!.n > 0) throw new ConflictError(`${seen[0]!.n} of these lines were imported before. Import only the period after the last statement.`);
    const [imp] = await tx.insert(bankStatementImports).values({
      accountId: v.accountId, fileName: v.fileName, fileSha256: v.fileSha256, fromDate: dates[0]!, toDate: dates.at(-1)!, openingPaise, closingPaise,
      lineCount: lines.length, mapping: v.mapping, importedBy: actor.staffId,
    }).returning({ id: bankStatementImports.id });
    await tx.insert(bankStatementLines).values(lines.map((l, i) => ({ importId: imp!.id, accountId: v.accountId, lineNo: i + 1, ...l, lineHash: hashes[i]! })));
    const autoMatched = await runAutoMatch(tx, imp!.id);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'bank.statement_imported', entityType: 'bank_statement_import', entityId: imp!.id, after: { accountId: v.accountId, lines: lines.length, autoMatched }, ip: actor.ip });
    return { importId: imp!.id, lines: lines.length, autoMatched };
  });
}

/** Entries on the account not in a live match, with their reference (the UTR of the payment, payout, investment or investor payout) and date. */
async function openEntries(db: DbOrTx, accountId: string) {
  return (await db.execute(sql`
    SELECT e.id, e.side::text AS side, e.amount_paise::text AS amount, t.business_date::text AS date, t.narration,
      upper(trim(coalesce(p.reference, po.reference, iv.payment_ref, ip.payment_ref))) AS reference
    FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
    LEFT JOIN payments p ON t.source_type = 'payment' AND p.id::text = t.source_id
    LEFT JOIN payouts po ON t.source_type = 'payout' AND po.id::text = t.source_id
    LEFT JOIN investments iv ON t.source_type = 'investment' AND iv.id::text = t.source_id
    LEFT JOIN investor_payouts ip ON t.source_type = 'investor_payout' AND ip.id::text = t.source_id
    WHERE e.account_id = ${accountId} AND NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.entry_id = e.id AND m.status <> 'UNMATCHED')`)).rows as { id: string; side: 'DR' | 'CR'; amount: string; date: string; narration: string; reference: string | null }[];
}
/** Money in on the statement (+) is a debit to MMGC's bank account; money out (−) a credit. */
const sideFor = (amountPaise: bigint) => (amountPaise > 0n ? 'DR' : 'CR');
const abs = (p: bigint) => (p < 0n ? -p : p);

/** Exact matches for an import's unmatched lines: equal amount and equal reference, one candidate only. */
export async function runAutoMatch(tx: DbOrTx, importId: string): Promise<number> {
  const lines = await tx.select().from(bankStatementLines).where(eq(bankStatementLines.importId, importId)).orderBy(asc(bankStatementLines.lineNo));
  if (lines.length === 0) return 0;
  const entries = await openEntries(tx, lines[0]!.accountId);
  const used = new Set<string>();
  let n = 0;
  for (const l of lines) {
    if (!l.reference) continue;
    const c = entries.filter((e) => !used.has(e.id) && e.side === sideFor(l.amountPaise) && BigInt(e.amount) === abs(l.amountPaise) && e.reference === l.reference);
    if (c.length !== 1) continue;
    used.add(c[0]!.id);
    await tx.insert(bankMatches).values({ lineId: l.id, entryId: c[0]!.id, kind: 'AUTO', status: 'CONFIRMED', confirmedAt: new Date() });
    n += 1;
  }
  return n;
}

async function lockLine(tx: DbOrTx, lineId: string) {
  const [l] = await tx.select().from(bankStatementLines).where(eq(bankStatementLines.id, lineId)).for('update');
  if (!l) throw new NotFoundError('This statement line was not found.');
  const [live] = await tx.select({ id: bankMatches.id }).from(bankMatches).where(and(eq(bankMatches.lineId, lineId), sql`${bankMatches.status} <> 'UNMATCHED'`));
  return { line: l, matched: !!live };
}

/** bank.reconcile — entries that could be this line: same side and amount, not matched, within 7 days. */
export async function matchCandidates(db: DbOrTx, actor: Actor, lineId: string) {
  assertCan(actor, 'bank.reconcile');
  const [l] = await db.select().from(bankStatementLines).where(eq(bankStatementLines.id, lineId));
  if (!l) throw new NotFoundError('This statement line was not found.');
  const day = (d: string) => Date.parse(d) / 864e5;
  return (await openEntries(db, l.accountId))
    .filter((e) => e.side === sideFor(l.amountPaise) && BigInt(e.amount) === abs(l.amountPaise) && Math.abs(day(e.date) - day(l.txnDate)) <= 7)
    .map((e) => ({ entryId: e.id, date: e.date, narration: e.narration, reference: e.reference, sameReference: !!l.reference && e.reference === l.reference }));
}

const pairSchema = z.object({ lineId: z.uuid(), entryId: z.uuid() });
/** bank.reconcile — one person proposes a match; another confirms it. */
export async function proposeBankMatch(db: DbOrTx, actor: Actor, input: unknown): Promise<{ matchId: string }> {
  assertCan(actor, 'bank.reconcile');
  const v = parseInput(pairSchema, input);
  return db.transaction(async (tx) => {
    const { line, matched } = await lockLine(tx, v.lineId);
    if (matched) throw new ConflictError('This line is already matched.');
    const [e] = await tx.select({ id: ledgerEntries.id, side: ledgerEntries.side, amount: ledgerEntries.amountPaise, accountId: ledgerEntries.accountId }).from(ledgerEntries).where(eq(ledgerEntries.id, v.entryId)).for('update');
    if (!e || e.accountId !== line.accountId) throw new NotFoundError('This entry is not on the statement\'s account.');
    if (e.side !== sideFor(line.amountPaise) || e.amount !== abs(line.amountPaise)) throw new ValidationError('The amount or direction does not match the line. Use a group match (not built yet) or post the difference.');
    const [m] = await tx.insert(bankMatches).values({ lineId: line.id, entryId: e.id, kind: 'MANUAL', status: 'PROPOSED', proposedBy: actor.staffId })
      .onConflictDoNothing().returning({ id: bankMatches.id });
    if (!m) throw new ConflictError('This entry is already matched to another line.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'bank.match_proposed', entityType: 'bank_match', entityId: m.id, after: v, ip: actor.ip });
    return { matchId: m.id };
  });
}

/** bank.reconcile — a second Accounts person confirms a proposed match (never the proposer). */
export async function confirmBankMatch(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'bank.reconcile');
  const v = parseInput(z.object({ matchId: z.uuid() }), input);
  await db.transaction(async (tx) => {
    const [m] = await tx.select().from(bankMatches).where(eq(bankMatches.id, v.matchId)).for('update');
    if (!m) throw new NotFoundError('This match was not found.');
    if (m.status !== 'PROPOSED') throw new ConflictError('This match is not waiting to be confirmed.');
    assertDifferentPeople(m.proposedBy, actor.staffId, 'propose and confirm the same bank match');
    await tx.update(bankMatches).set({ status: 'CONFIRMED', confirmedBy: actor.staffId, confirmedAt: new Date() }).where(eq(bankMatches.id, m.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'bank.match_confirmed', entityType: 'bank_match', entityId: m.id, ip: actor.ip });
  });
}

/** bank.reconcile — undo a match with a reason (the row stays, UNMATCHED). */
export async function unmatchBankLine(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'bank.reconcile');
  const v = parseInput(z.object({ matchId: z.uuid(), reason: z.string().trim().min(3, 'Say why') }), input);
  await db.transaction(async (tx) => {
    const [m] = await tx.select().from(bankMatches).where(eq(bankMatches.id, v.matchId)).for('update');
    if (!m || m.status === 'UNMATCHED') throw new ConflictError('This match is not live.');
    if (m.kind === 'POSTED') throw new ValidationError('A line posted from the statement is undone by reversing its posting.');
    await tx.update(bankMatches).set({ status: 'UNMATCHED', unmatchedBy: actor.staffId, unmatchedAt: new Date(), unmatchReason: v.reason }).where(eq(bankMatches.id, m.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'bank.unmatched', entityType: 'bank_match', entityId: m.id, after: { reason: v.reason }, ip: actor.ip });
  });
}

const postLineSchema = z.object({ lineId: z.uuid(), kind: z.enum(['CHARGE', 'INTEREST']), branchId: z.uuid('Choose the branch the cost or income belongs to') });
/** bank.reconcile — post a bank charge (money out) or interest credited (money in) from its line; it is matched at once. */
export async function postBankLine(db: DbOrTx, actor: Actor, input: unknown): Promise<{ transactionId: string }> {
  assertCan(actor, 'bank.reconcile');
  const v = parseInput(postLineSchema, input);
  return db.transaction(async (tx) => {
    const { line, matched } = await lockLine(tx, v.lineId);
    if (matched) throw new ConflictError('This line is already matched.');
    if ((v.kind === 'CHARGE') !== (line.amountPaise < 0n)) throw new ValidationError(v.kind === 'CHARGE' ? 'A bank charge is money out of the account.' : 'Interest credited is money into the account.');
    const acc = await bankAccount(tx, line.accountId);
    const other = v.kind === 'CHARGE' ? { code: 'BANK_CHARGES', name: 'Bank charges', type: 'EXPENSE' as const } : { code: 'BANK_INTEREST_INCOME', name: 'Interest from banks', type: 'INCOME' as const };
    await ensureAccount(tx, { ...other, kind: 'OTHER' });
    const amt = abs(line.amountPaise);
    const t = await post(tx, actor, {
      kind: v.kind === 'CHARGE' ? 'BANK_CHARGE' : 'BANK_INTEREST', businessDate: line.txnDate, branchId: v.branchId, source: { type: 'bank_statement_line', id: line.id },
      narration: `${v.kind === 'CHARGE' ? 'Bank charge' : 'Interest credited'} · ${acc.name} · ${line.description}`.slice(0, 500),
      entries: v.kind === 'CHARGE'
        ? [{ accountCode: other.code, side: 'DR', amountPaise: amt }, { accountCode: acc.code, side: 'CR', amountPaise: amt }]
        : [{ accountCode: acc.code, side: 'DR', amountPaise: amt }, { accountCode: other.code, side: 'CR', amountPaise: amt }],
    });
    const [e] = await tx.select({ id: ledgerEntries.id }).from(ledgerEntries).where(and(eq(ledgerEntries.transactionId, t.transactionId), eq(ledgerEntries.accountId, acc.id)));
    await tx.insert(bankMatches).values({ lineId: line.id, entryId: e!.id, kind: 'POSTED', status: 'CONFIRMED', proposedBy: actor.staffId, confirmedBy: actor.staffId, confirmedAt: new Date() });
    return { transactionId: t.transactionId };
  });
}

/** bank.view — each BANK / IPM account: book balance, last statement, lines left to match, matches to confirm. */
export async function bankAccountsOverview(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'bank.view');
  return (await db.execute(sql`
    SELECT a.id, a.name, a.kind::text AS kind,
      coalesce((SELECT sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END) FROM ledger_entries e WHERE e.account_id = a.id), 0)::text AS book,
      (SELECT i.to_date::text FROM bank_statement_imports i WHERE i.account_id = a.id ORDER BY i.to_date DESC LIMIT 1) AS last_to,
      (SELECT i.closing_paise::text FROM bank_statement_imports i WHERE i.account_id = a.id ORDER BY i.to_date DESC LIMIT 1) AS last_closing,
      (SELECT count(*)::int FROM bank_statement_lines l WHERE l.account_id = a.id AND NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.line_id = l.id AND m.status <> 'UNMATCHED')) AS unmatched,
      (SELECT count(*)::int FROM bank_matches m JOIN bank_statement_lines l ON l.id = m.line_id WHERE l.account_id = a.id AND m.status = 'PROPOSED') AS proposed
    FROM ledger_accounts a WHERE a.kind IN ('BANK', 'IPM') AND a.active ORDER BY a.kind, a.name`)).rows as { id: string; name: string; kind: string; book: string; last_to: string | null; last_closing: string | null; unmatched: number; proposed: number }[];
}

/** bank.view — one account: its imports, lines not matched, matches waiting for a second person, the last mapping. */
export async function bankAccountDetail(db: DbOrTx, actor: Actor, accountId: string) {
  assertCan(actor, 'bank.view');
  const account = await bankAccount(db, accountId);
  const imports = await db.select().from(bankStatementImports).where(eq(bankStatementImports.accountId, accountId)).orderBy(desc(bankStatementImports.toDate)).limit(24);
  const unmatched = await db.select().from(bankStatementLines)
    .where(and(eq(bankStatementLines.accountId, accountId), sql`NOT EXISTS (SELECT 1 FROM bank_matches m WHERE m.line_id = ${bankStatementLines.id} AND m.status <> 'UNMATCHED')`))
    .orderBy(asc(bankStatementLines.txnDate), asc(bankStatementLines.lineNo)).limit(200);
  const proposed = (await db.execute(sql`
    SELECT m.id, m.proposed_by, s.name AS proposer, l.txn_date::text AS date, l.description, l.amount_paise::text AS amount, t.narration
    FROM bank_matches m JOIN bank_statement_lines l ON l.id = m.line_id JOIN staff s ON s.id = m.proposed_by
    JOIN ledger_entries e ON e.id = m.entry_id JOIN ledger_transactions t ON t.id = e.transaction_id
    WHERE l.account_id = ${accountId} AND m.status = 'PROPOSED' ORDER BY l.txn_date`)).rows as { id: string; proposed_by: string; proposer: string; date: string; description: string; amount: string; narration: string }[];
  return { account, imports, unmatched, proposed, lastMapping: (imports[0]?.mapping ?? null) as BankMapping | null };
}

/** For the daily close (C): the bank's closing balance on `date` from the statements, or PENDING when none covers it. */
export async function statementFigure(db: DbOrTx, accountId: string, date: string): Promise<{ closingPaise: bigint } | 'PENDING'> {
  const [cover] = await db.select({ id: bankStatementImports.id }).from(bankStatementImports)
    .where(and(eq(bankStatementImports.accountId, accountId), sql`${bankStatementImports.toDate} >= ${date}`)).limit(1);
  if (!cover) return 'PENDING';
  const [l] = await db.select({ b: bankStatementLines.balancePaise }).from(bankStatementLines)
    .where(and(eq(bankStatementLines.accountId, accountId), sql`${bankStatementLines.txnDate} <= ${date}`)).orderBy(desc(bankStatementLines.txnDate), desc(bankStatementLines.createdAt), desc(bankStatementLines.lineNo)).limit(1);
  if (l) return { closingPaise: l.b };
  const [first] = await db.select({ o: bankStatementImports.openingPaise }).from(bankStatementImports).where(eq(bankStatementImports.accountId, accountId)).orderBy(asc(bankStatementImports.fromDate)).limit(1);
  return { closingPaise: first!.o };
}
