// Stage 8 · C — the daily close per branch (PDF §13.2; parent spec §4.3). A day ACCOUNTS_SIGNED or LOCKED refuses any
// posting dated on or before it for that branch (trigger ledger_transactions_closed_day) unless that very day is REOPENED
// by an MD. Signed by the Accounts Head, then the OH (different people — DB).
import { sql } from 'drizzle-orm';
import { bigint, check, date, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { ledgerAccounts } from './ledger';
import { branches, staff } from './org';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const dayCloses = pgTable(
  'day_closes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    status: text('status').notNull().default('PREPARED'),
    /** The checks as last prepared (CloseCheck[]). */
    checks: jsonb('checks').notNull(),
    preparedBy: uuid('prepared_by').references(() => staff.id),
    preparedAt: ts('prepared_at').notNull().defaultNow(),
    accountsSignedBy: uuid('accounts_signed_by').references(() => staff.id),
    accountsSignedAt: ts('accounts_signed_at'),
    ohSignedBy: uuid('oh_signed_by').references(() => staff.id),
    ohSignedAt: ts('oh_signed_at'),
    reopenedBy: uuid('reopened_by').references(() => staff.id),
    reopenedAt: ts('reopened_at'),
    reopenReason: text('reopen_reason'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('day_closes_branch_day').on(t.branchId, t.businessDate),
    check('day_closes_status', sql`${t.status} IN ('PREPARED', 'ACCOUNTS_SIGNED', 'LOCKED', 'REOPENED')`),
    check('day_closes_signers', sql`${t.ohSignedBy} IS NULL OR ${t.ohSignedBy} <> ${t.accountsSignedBy}`),
    check('day_closes_signed', sql`(${t.status} IN ('ACCOUNTS_SIGNED', 'LOCKED')) <= (${t.accountsSignedBy} IS NOT NULL) AND (${t.status} = 'LOCKED') <= (${t.ohSignedBy} IS NOT NULL)`),
    check('day_closes_reopen', sql`(${t.status} = 'REOPENED') <= (${t.reopenedBy} IS NOT NULL AND length(trim(coalesce(${t.reopenReason}, ''))) >= 3)`),
  ],
);

/** A difference explained before signing (reappears until the day is signed). Append-only. */
export const dayCloseExplanations = pgTable(
  'day_close_explanations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    closeId: uuid('close_id').notNull().references(() => dayCloses.id),
    code: text('code').notNull(),
    note: text('note').notNull(),
    clearsBy: date('clears_by', { mode: 'string' }),
    explainedBy: uuid('explained_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [check('day_close_explanations_note', sql`length(trim(${t.note})) >= 3`), index('day_close_explanations_close_idx').on(t.closeId)],
);

/**
 * A blind cash count of one cash account (DV 8.197–8.200): the counter enters notes and coins before seeing the books'
 * figure; a different person witnesses it on their own login. The latest count per account and day is the one used.
 */
export const cashCounts = pgTable(
  'cash_counts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    closeId: uuid('close_id').notNull().references(() => dayCloses.id),
    accountId: uuid('account_id').notNull().references(() => ledgerAccounts.id),
    denominations: jsonb('denominations').notNull(),
    totalPaise: bigint('total_paise', { mode: 'bigint' }).notNull(),
    countedBy: uuid('counted_by').notNull().references(() => staff.id),
    witnessBy: uuid('witness_by').references(() => staff.id),
    witnessedAt: ts('witnessed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('cash_counts_total', sql`${t.totalPaise} >= 0`),
    check('cash_counts_witness', sql`(${t.witnessBy} IS NULL) = (${t.witnessedAt} IS NULL) AND (${t.witnessBy} IS NULL OR ${t.witnessBy} <> ${t.countedBy})`),
    index('cash_counts_close_idx').on(t.closeId, t.accountId, t.createdAt),
  ],
);
