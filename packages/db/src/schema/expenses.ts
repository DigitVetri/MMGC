// Stage 8 · D — vendors, expenses and manual journals (transfers, adjustments, journals). Every approval is a second
// person (DB); rows move forward only (trigger expenses_journals_guard).
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { ledgerAccounts, ledgerTransactions } from './ledger';
import { branches, concerns, staff } from './org';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** A supplier MMGC pays. Added by one Accounts person, verified by another (DB). */
export const vendors = pgTable(
  'vendors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    pan: text('pan'),
    gstin: text('gstin'),
    phone: text('phone'),
    /** Stage 8 · E: the TDS section deducted on this vendor's payments (tds.payments); null = no TDS. */
    tdsSection: text('tds_section'),
    addedBy: uuid('added_by').notNull().references(() => staff.id),
    verifiedBy: uuid('verified_by').references(() => staff.id),
    verifiedAt: ts('verified_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('vendors_verifier', sql`(${t.verifiedBy} IS NULL) = (${t.verifiedAt} IS NULL) AND (${t.verifiedBy} IS NULL OR ${t.verifiedBy} <> ${t.addedBy})`),
    check('vendors_name', sql`length(trim(${t.name})) >= 2`),
    uniqueIndex('vendors_name_uq').on(sql`lower(trim(${t.name}))`),
  ],
);

/** An expense with its bill: submitted, approved at the level its amount needs (not by the submitter), then paid. */
export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorId: uuid('vendor_id').references(() => vendors.id),
    headAccountId: uuid('head_account_id').notNull().references(() => ledgerAccounts.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    concernId: uuid('concern_id').references(() => concerns.id),
    billNo: text('bill_no'),
    billDate: date('bill_date', { mode: 'string' }).notNull(),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    description: text('description').notNull(),
    billFileKey: text('bill_file_key').notNull(),
    status: text('status').notNull().default('SUBMITTED'),
    approverLevel: text('approver_level').notNull(),
    submittedBy: uuid('submitted_by').notNull().references(() => staff.id),
    approvedBy: uuid('approved_by').references(() => staff.id),
    approvedAt: ts('approved_at'),
    rejectedBy: uuid('rejected_by').references(() => staff.id),
    rejectReason: text('reject_reason'),
    paidBy: uuid('paid_by').references(() => staff.id),
    paidAt: ts('paid_at'),
    paidFromAccountId: uuid('paid_from_account_id').references(() => ledgerAccounts.id),
    paymentRef: text('payment_ref'),
    /** Stage 8 · E: TDS deducted at payment (paid = amount − TDS) and its section. */
    tdsPaise: bigint('tds_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    tdsSection: text('tds_section'),
    ledgerTransactionId: uuid('ledger_transaction_id').references(() => ledgerTransactions.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('expenses_amount', sql`${t.amountPaise} > 0`),
    check('expenses_tds', sql`${t.tdsPaise} >= 0 AND ${t.tdsPaise} < ${t.amountPaise} AND (${t.tdsPaise} = 0 OR ${t.tdsSection} IS NOT NULL)`),
    check('expenses_status', sql`${t.status} IN ('SUBMITTED', 'APPROVED', 'REJECTED', 'PAID')`),
    check('expenses_level', sql`${t.approverLevel} IN ('ACCOUNTS_HEAD', 'OH', 'MD')`),
    check('expenses_two_person', sql`(${t.approvedBy} IS NULL OR ${t.approvedBy} <> ${t.submittedBy}) AND (${t.rejectedBy} IS NULL OR ${t.rejectedBy} <> ${t.submittedBy}) AND (${t.paidBy} IS NULL OR ${t.paidBy} <> ${t.submittedBy})`),
    check('expenses_approved', sql`(${t.status} IN ('APPROVED', 'PAID')) = (${t.approvedBy} IS NOT NULL)`),
    check('expenses_paid', sql`(${t.status} = 'PAID') = (${t.paidBy} IS NOT NULL AND ${t.ledgerTransactionId} IS NOT NULL AND ${t.paidFromAccountId} IS NOT NULL)`),
    check('expenses_rejected', sql`(${t.status} = 'REJECTED') = (${t.rejectedBy} IS NOT NULL AND length(trim(coalesce(${t.rejectReason}, ''))) >= 3)`),
    uniqueIndex('expenses_bill_uq').on(t.vendorId, sql`lower(trim(${t.billNo}))`, t.amountPaise).where(sql`${t.vendorId} IS NOT NULL AND ${t.billNo} IS NOT NULL AND ${t.status} <> 'REJECTED'`),
    index('expenses_status_idx').on(t.status, t.branchId),
  ],
);

/**
 * A transfer, adjustment or manual journal: prepared by one Accounts person with a reason and a document, checked by
 * another; above accounts.adjustmentApprovals the OH also approves; then posted (kind TRANSFER / ADJUSTMENT / JOURNAL).
 */
export const manualJournals = pgTable(
  'manual_journals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    reason: text('reason').notNull(),
    documentKey: text('document_key').notNull(),
    /** [{ accountId, side, amountPaise }] — Σ DR = Σ CR. */
    lines: jsonb('lines').notNull(),
    totalPaise: bigint('total_paise', { mode: 'bigint' }).notNull(),
    needsOh: boolean('needs_oh').notNull(),
    status: text('status').notNull().default('PREPARED'),
    preparedBy: uuid('prepared_by').notNull().references(() => staff.id),
    checkedBy: uuid('checked_by').references(() => staff.id),
    checkedAt: ts('checked_at'),
    ohApprovedBy: uuid('oh_approved_by').references(() => staff.id),
    ohApprovedAt: ts('oh_approved_at'),
    rejectedBy: uuid('rejected_by').references(() => staff.id),
    rejectReason: text('reject_reason'),
    ledgerTransactionId: uuid('ledger_transaction_id').references(() => ledgerTransactions.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('manual_journals_kind', sql`${t.kind} IN ('TRANSFER', 'ADJUSTMENT', 'JOURNAL')`),
    check('manual_journals_status', sql`${t.status} IN ('PREPARED', 'CHECKED', 'POSTED', 'REJECTED')`),
    check('manual_journals_total', sql`${t.totalPaise} > 0`),
    check('manual_journals_reason', sql`length(trim(${t.reason})) >= 3`),
    check('manual_journals_two_person', sql`(${t.checkedBy} IS NULL OR ${t.checkedBy} <> ${t.preparedBy}) AND (${t.ohApprovedBy} IS NULL OR ${t.ohApprovedBy} <> ${t.preparedBy}) AND (${t.rejectedBy} IS NULL OR ${t.rejectedBy} <> ${t.preparedBy})`),
    check('manual_journals_posted', sql`(${t.status} = 'POSTED') = (${t.ledgerTransactionId} IS NOT NULL) AND (${t.status} <> 'POSTED' OR (${t.checkedBy} IS NOT NULL AND (NOT ${t.needsOh} OR ${t.ohApprovedBy} IS NOT NULL)))`),
    check('manual_journals_rejected', sql`(${t.status} = 'REJECTED') = (${t.rejectedBy} IS NOT NULL AND length(trim(coalesce(${t.rejectReason}, ''))) >= 3)`),
    index('manual_journals_status_idx').on(t.status),
  ],
);
