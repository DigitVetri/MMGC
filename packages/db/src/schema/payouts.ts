import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { PAYOUT_MODES, PAYOUT_STATUSES } from '@mmgc/domain';
import { customers, kycSecrets } from './customers';
import { documents } from './documents';
import { ledgerAccounts, ledgerTransactions } from './ledger';
import { loans } from './loans';
import { branches, staff } from './org';
import { requests } from './workflow';

export const payoutModeEnum = pgEnum('payout_mode', PAYOUT_MODES);
export const payoutStatusEnum = pgEnum('payout_status', PAYOUT_STATUSES);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * Money released for a request (spec §2.4). One Accounts person prepares, a different person checks (CHECK
 * payouts_two_person); checking books the loan and posts the ledger in the same transaction (status PAID).
 * DB guards: a CASH payout at or above setting cash.limits.loanCashBlockAtPaise is refused (fails closed if the
 * stored setting is unreadable); a PAID or CANCELLED payout never changes; payouts are never deleted.
 */
export const payouts = pgTable(
  'payouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id').notNull().references(() => requests.id),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    /** Set when the loan is booked (gold loan) or the target loan (3b top-up). */
    loanId: uuid('loan_id').references(() => loans.id),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    mode: payoutModeEnum('mode').notNull(),
    /** UTR / UPI reference (required for BANK and UPI). */
    reference: text('reference'),
    /** Uploaded proof (documents type PAYMENT_PROOF). */
    proofDocumentId: uuid('proof_document_id').references(() => documents.id),
    /** Where the money comes from: the branch cash account or a bank account (ledger credit side). */
    sourceAccountId: uuid('source_account_id').notNull().references(() => ledgerAccounts.id),
    /** BANK mode: the customer's account from the KYC vault (never stored in plain text here). */
    beneficiaryKycSecretId: uuid('beneficiary_kyc_secret_id').references(() => kycSecrets.id),
    status: payoutStatusEnum('status').notNull().default('PREPARED'),
    preparedBy: uuid('prepared_by').notNull().references(() => staff.id),
    preparedAt: ts('prepared_at').notNull().defaultNow(),
    checkedBy: uuid('checked_by').references(() => staff.id),
    checkedAt: ts('checked_at'),
    cancelledBy: uuid('cancelled_by').references(() => staff.id),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    ledgerTransactionId: uuid('ledger_transaction_id').unique().references(() => ledgerTransactions.id),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    check('payouts_amount', sql`${t.amountPaise} > 0`),
    check('payouts_two_person', sql`${t.checkedBy} IS NULL OR ${t.checkedBy} <> ${t.preparedBy}`),
    check('payouts_checked_pair', sql`(${t.checkedBy} IS NULL) = (${t.checkedAt} IS NULL)`),
    check('payouts_paid', sql`(${t.status} = 'PAID') = (${t.checkedBy} IS NOT NULL AND ${t.ledgerTransactionId} IS NOT NULL AND ${t.loanId} IS NOT NULL)`),
    check('payouts_cancelled', sql`(${t.status} = 'CANCELLED') = (${t.cancelledBy} IS NOT NULL AND ${t.cancelledAt} IS NOT NULL
      AND length(trim(coalesce(${t.cancelReason}, ''))) > 0)`),
    check('payouts_reference', sql`${t.mode} = 'CASH' OR length(trim(coalesce(${t.reference}, ''))) > 0`),
    check('payouts_beneficiary', sql`${t.beneficiaryKycSecretId} IS NULL OR ${t.mode} = 'BANK'`),
    // One live payout per request (a cancelled one can be prepared again).
    uniqueIndex('payouts_one_live_per_request').on(t.requestId).where(sql`${t.status} <> 'CANCELLED'`),
    index('payouts_status_idx').on(t.status, t.branchId),
  ],
);
