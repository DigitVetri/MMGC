// Stage 8 · B — bank statements and reconciliation (PDF §13.1 "bank statements are imported … and matched to recorded
// payments. Only unmatched lines need attention"). Excel / CSV imported by Accounts (no Account Aggregator — PO 3 Dec).
import { sql } from 'drizzle-orm';
import { bigint, check, date, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { ledgerAccounts, ledgerEntries } from './ledger';
import { staff } from './org';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const paise = (name: string) => bigint(name, { mode: 'bigint' });

/**
 * One imported statement for a BANK / IPM ledger account. The same file is never imported twice for an account; its
 * opening balance must equal the previous import's closing balance (trigger bank_statement_imports_continuity:
 * "add the missing statement first"). Never changed or deleted.
 */
export const bankStatementImports = pgTable(
  'bank_statement_imports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').notNull().references(() => ledgerAccounts.id),
    fileName: text('file_name').notNull(),
    fileSha256: text('file_sha256').notNull(),
    fromDate: date('from_date', { mode: 'string' }).notNull(),
    toDate: date('to_date', { mode: 'string' }).notNull(),
    openingPaise: paise('opening_paise').notNull(),
    closingPaise: paise('closing_paise').notNull(),
    lineCount: integer('line_count').notNull(),
    /** The column mapping used (header names) — the next import of this account starts from it. */
    mapping: jsonb('mapping').notNull(),
    importedBy: uuid('imported_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('bank_statement_imports_file').on(t.accountId, t.fileSha256),
    check('bank_statement_imports_dates', sql`${t.fromDate} <= ${t.toDate} AND ${t.lineCount} > 0`),
    index('bank_statement_imports_account_idx').on(t.accountId, t.toDate),
  ],
);

/** One statement line: amount signed (+ money in / credit, − money out / debit). A line (by its hash) is imported once per account. */
export const bankStatementLines = pgTable(
  'bank_statement_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    importId: uuid('import_id').notNull().references(() => bankStatementImports.id),
    accountId: uuid('account_id').notNull().references(() => ledgerAccounts.id),
    lineNo: integer('line_no').notNull(),
    txnDate: date('txn_date', { mode: 'string' }).notNull(),
    description: text('description').notNull(),
    /** UTR / cheque / bank reference, normalised (upper case, trimmed); null when the line has none. */
    reference: text('reference'),
    amountPaise: paise('amount_paise').notNull(),
    balancePaise: paise('balance_paise').notNull(),
    lineHash: text('line_hash').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('bank_statement_lines_hash').on(t.accountId, t.lineHash),
    check('bank_statement_lines_amount', sql`${t.amountPaise} <> 0`),
    index('bank_statement_lines_account_idx').on(t.accountId, t.txnDate),
  ],
);

/**
 * A statement line matched to one ledger entry on the same account. AUTO (equal amount + equal reference) is confirmed
 * at once; MANUAL is PROPOSED by one Accounts person and CONFIRMED by another; POSTED is a line posted from the statement
 * (bank charges / interest). UNMATCHED rows stay (with who and why). A line and an entry are in at most one live match.
 */
export const bankMatches = pgTable(
  'bank_matches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    lineId: uuid('line_id').notNull().references(() => bankStatementLines.id),
    entryId: uuid('entry_id').notNull().references(() => ledgerEntries.id),
    kind: text('kind').notNull(),
    status: text('status').notNull(),
    proposedBy: uuid('proposed_by').references(() => staff.id),
    confirmedBy: uuid('confirmed_by').references(() => staff.id),
    confirmedAt: ts('confirmed_at'),
    unmatchedBy: uuid('unmatched_by').references(() => staff.id),
    unmatchedAt: ts('unmatched_at'),
    unmatchReason: text('unmatch_reason'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('bank_matches_kind', sql`${t.kind} IN ('AUTO', 'MANUAL', 'POSTED') AND ${t.status} IN ('PROPOSED', 'CONFIRMED', 'UNMATCHED')`),
    check('bank_matches_two_person', sql`${t.kind} <> 'MANUAL' OR ${t.confirmedBy} IS NULL OR ${t.confirmedBy} <> ${t.proposedBy}`),
    check('bank_matches_proposed', sql`(${t.kind} = 'AUTO') = (${t.proposedBy} IS NULL)`),
    check('bank_matches_confirmed', sql`(${t.status} = 'PROPOSED') = (${t.confirmedAt} IS NULL) OR ${t.status} = 'UNMATCHED'`),
    check('bank_matches_unmatched', sql`(${t.status} = 'UNMATCHED') = (${t.unmatchedAt} IS NOT NULL AND ${t.unmatchedBy} IS NOT NULL AND ${t.unmatchReason} IS NOT NULL)`),
    uniqueIndex('bank_matches_line_live').on(t.lineId).where(sql`${t.status} <> 'UNMATCHED'`),
    uniqueIndex('bank_matches_entry_live').on(t.entryId).where(sql`${t.status} <> 'UNMATCHED'`),
  ],
);
