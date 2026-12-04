import { sql } from 'drizzle-orm';
import {
  bigint, bigserial, boolean, check, customType, date, index, integer, pgEnum, pgTable, pgView, text, timestamp, unique, uniqueIndex, uuid, type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { ACCOUNT_KINDS, ACCOUNT_TYPES, LEDGER_SIDES, LEDGER_TXN_KINDS } from '@mmgc/domain';
import { loanTypeEnum } from './lending';
import { takeovers } from './takeovers';
import { loans } from './loans';
import { branches, concerns, staff } from './org';

export const accountTypeEnum = pgEnum('account_type', ACCOUNT_TYPES);
export const accountKindEnum = pgEnum('account_kind', ACCOUNT_KINDS);
export const ledgerSideEnum = pgEnum('ledger_side', LEDGER_SIDES);
export const ledgerTxnKindEnum = pgEnum('ledger_txn_kind', LEDGER_TXN_KINDS);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
/** Postgres xid8 (a 64-bit transaction id), read as decimal text. */
const xid8 = customType<{ data: string; driverData: string }>({ dataType: () => 'xid8' });

/**
 * Chart of accounts. `code` is built by domain `accountCode` (CASH:HO, LOAN_PRINCIPAL:GRC:GOLD …) so posting rules
 * are pure. code / type / kind never change and accounts are never deleted (DB guard); name and active may change.
 * Bank accounts keep only the last 4 digits here.
 */
export const ledgerAccounts = pgTable(
  'ledger_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    type: accountTypeEnum('type').notNull(),
    kind: accountKindEnum('kind').notNull(),
    concernId: uuid('concern_id').references(() => concerns.id),
    branchId: uuid('branch_id').references(() => branches.id),
    loanType: loanTypeEnum('loan_type'),
    bankName: text('bank_name'),
    bankAccountLast4: text('bank_account_last4'),
    active: boolean('active').notNull().default(true),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    /**
     * Stage 5 (PO, v6 stage5 Q1): a frozen / unusable MMGC bank account. Never offered on a payout; the DB refuses a
     * payout prepared from it or marked PAID from it. Set and cleared by Accounts with a reason (audited).
     */
    unavailable: boolean('unavailable').notNull().default(false),
    unavailableReason: text('unavailable_reason'),
    unavailableBy: uuid('unavailable_by').references(() => staff.id),
    unavailableAt: ts('unavailable_at'),
  },
  (t) => [
    check('ledger_accounts_code', sql`${t.code} ~ '^[A-Z_]+(:[A-Za-z0-9_-]+)*$'`),
    check('ledger_accounts_name', sql`length(trim(${t.name})) > 0`),
    // = domain ACCOUNT_KIND_TYPES (tested). kind::text so the CHECK may name enum values added in the same migration.
    check('ledger_accounts_kind_type', sql`${t.kind}::text = 'OTHER'
      OR (${t.kind}::text IN ('CASH', 'BANK', 'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'STOCK_GOLD', 'PENAL_RECEIVABLE', 'FEE_RECEIVABLE', 'TAKEOVER_RECEIVABLE') AND ${t.type}::text = 'ASSET')
      OR (${t.kind}::text IN ('IPM', 'SUSPENSE') AND ${t.type}::text IN ('ASSET', 'LIABILITY'))
      OR (${t.kind}::text IN ('INTEREST_INCOME', 'PENAL_INCOME', 'FEE_INCOME', 'INTEREST_WAIVED') AND ${t.type}::text = 'INCOME')
      OR (${t.kind}::text IN ('CUSTOMER_PAYABLE', 'GST_PAYABLE', 'PLEDGE_LOAN', 'INTEREST_PAYABLE', 'INVESTOR_DEPOSIT', 'TDS_PAYABLE') AND ${t.type}::text = 'LIABILITY')
      OR (${t.kind}::text = 'INTEREST_EXPENSE' AND ${t.type}::text = 'EXPENSE')
      OR (${t.kind}::text = 'ROUNDING' AND ${t.type}::text IN ('INCOME', 'EXPENSE'))`),
    check('ledger_accounts_cash_branch', sql`${t.kind} <> 'CASH' OR ${t.branchId} IS NOT NULL`),
    check('ledger_accounts_loan_dims', sql`${t.kind}::text NOT IN ('LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'INTEREST_INCOME', 'PENAL_INCOME', 'PENAL_RECEIVABLE', 'FEE_RECEIVABLE', 'INTEREST_WAIVED')
      OR (${t.concernId} IS NOT NULL AND ${t.loanType} IS NOT NULL)`),
    check('ledger_accounts_bank_last4', sql`${t.bankAccountLast4} IS NULL OR ${t.bankAccountLast4} ~ '^[0-9]{4}$'`),
    check('ledger_accounts_unavailable', sql`(${t.unavailable} = (${t.unavailableBy} IS NOT NULL AND ${t.unavailableAt} IS NOT NULL
      AND length(trim(coalesce(${t.unavailableReason}, ''))) >= 3)) AND (NOT ${t.unavailable} OR ${t.kind}::text IN ('BANK', 'CASH'))`),
  ],
);

/**
 * One balanced posting (append-only). A deferred constraint trigger checks at COMMIT that it has ≥ 2 entries and
 * debits = credits. Corrections are a new REVERSAL transaction referencing the original (one reversal per original).
 * Lines can only be added in the database transaction that created it (created_txid, trigger-owned; savepoints
 * count as the same transaction), so a committed posting can never gain lines later.
 */
export const ledgerTransactions = pgTable(
  'ledger_transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Posting order, for statements. */
    txnNo: bigserial('txn_no', { mode: 'number' }).notNull().unique(),
    kind: ledgerTxnKindEnum('kind').notNull(),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    narration: text('narration').notNull(),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    concernId: uuid('concern_id').references(() => concerns.id),
    loanId: uuid('loan_id').references(() => loans.id),
    /** What caused it (e.g. 'payout' + payout id). No FK; for drill-down. */
    sourceType: text('source_type'),
    sourceId: text('source_id'),
    reversesId: uuid('reverses_id').unique().references((): AnyPgColumn => ledgerTransactions.id),
    reason: text('reason'),
    /**
     * Stage 5: the takeover this posting belongs to. Required for the TAKEOVER_* kinds and for any posting touching a
     * TAKEOVER_RECEIVABLE account (DB); a REVERSAL inherits it from the posting it reverses. TAKEOVER_RECEIVABLE per
     * takeover = Σ DR − Σ CR on TAKEOVER_RECEIVABLE accounts of its postings (takeover_receivable_paise()).
     */
    takeoverId: uuid('takeover_id').references((): AnyPgColumn => takeovers.id),
    /** null = the system. */
    postedBy: uuid('posted_by').references(() => staff.id),
    postedAt: ts('posted_at').notNull().defaultNow(),
    /** pg_current_xact_id() of the creating transaction — forced by trigger ledger_transactions_txid (the app's value is overwritten). */
    createdTxid: xid8('created_txid').notNull().default(sql`pg_current_xact_id()`),
  },
  (t) => [
    check('ledger_transactions_reversal', sql`(${t.kind} = 'REVERSAL') = (${t.reversesId} IS NOT NULL)`),
    check('ledger_transactions_reversal_reason', sql`${t.kind} <> 'REVERSAL' OR length(trim(coalesce(${t.reason}, ''))) > 0`),
    check('ledger_transactions_source', sql`(${t.sourceType} IS NULL) = (${t.sourceId} IS NULL)`),
    check('ledger_transactions_narration', sql`length(trim(${t.narration})) > 0`),
    // A disbursal's business reference: one DISBURSAL posting per source payout.
    uniqueIndex('ledger_transactions_one_disbursal_per_source').on(t.sourceType, t.sourceId).where(sql`${t.kind} = 'DISBURSAL'`),
    // Money I-2: one opening-balance posting per loan event, reversed or not (a reversal is a new REVERSAL posting).
    uniqueIndex('ledger_transactions_one_opening_per_source').on(t.sourceType, t.sourceId).where(sql`${t.kind} = 'OPENING_BALANCE'`),
    // Stage 3b: one posting per (kind, business reference) for the servicing kinds (LEDGER_TXN_KINDS_ONE_PER_SOURCE). Written
    // as "not one of the kinds that may repeat", because the predicate cannot name REFUND / FEE_CHARGE (added in the same
    // migration). DISBURSAL / OPENING_BALANCE have their own indexes; REVERSAL is unique per reversed posting.
    uniqueIndex('ledger_transactions_one_posting_per_source').on(t.kind, t.sourceType, t.sourceId)
      .where(sql`${t.sourceId} IS NOT NULL AND ${t.kind} NOT IN ('DISBURSAL', 'REVERSAL', 'ADJUSTMENT', 'OPENING_BALANCE')`),
    check('ledger_transactions_takeover_kinds', sql`${t.kind}::text NOT IN ('TAKEOVER_PAYOUT', 'TAKEOVER_CONVERSION', 'TAKEOVER_FUNDING_REPAYMENT', 'TAKEOVER_LOSS') OR ${t.takeoverId} IS NOT NULL`),
    index('ledger_transactions_loan_idx').on(t.loanId),
    index('ledger_transactions_takeover_idx').on(t.takeoverId),
    index('ledger_transactions_date_idx').on(t.businessDate),
  ],
);

/** Append-only lines. amount > 0, side DR/CR; balance per transaction is a deferred constraint trigger. */
export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    transactionId: uuid('transaction_id').notNull().references(() => ledgerTransactions.id),
    lineNo: integer('line_no').notNull(),
    accountId: uuid('account_id').notNull().references(() => ledgerAccounts.id),
    side: ledgerSideEnum('side').notNull(),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    loanId: uuid('loan_id').references(() => loans.id),
    memo: text('memo'),
  },
  (t) => [
    unique('ledger_entries_line').on(t.transactionId, t.lineNo),
    check('ledger_entries_amount', sql`${t.amountPaise} > 0`),
    check('ledger_entries_line_positive', sql`${t.lineNo} >= 1`),
    index('ledger_entries_account_idx').on(t.accountId),
    index('ledger_entries_loan_idx').on(t.loanId),
  ],
);

/** Derived balances (always rebuildable — a plain view over ledger_entries). balance sign is by account type in the service. */
export const ledgerAccountBalances = pgView('ledger_account_balances', {
  accountId: uuid('account_id').notNull(),
  debitPaise: bigint('debit_paise', { mode: 'bigint' }).notNull(),
  creditPaise: bigint('credit_paise', { mode: 'bigint' }).notNull(),
}).as(sql`SELECT a.id AS account_id,
  COALESCE(SUM(e.amount_paise) FILTER (WHERE e.side = 'DR'), 0)::bigint AS debit_paise,
  COALESCE(SUM(e.amount_paise) FILTER (WHERE e.side = 'CR'), 0)::bigint AS credit_paise
  FROM ledger_accounts a LEFT JOIN ledger_entries e ON e.account_id = a.id GROUP BY a.id`);
