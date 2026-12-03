import { sql } from 'drizzle-orm';
import { bigint, check, customType, date, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { PAYOUT_BENEFICIARY_TYPES, PAYOUT_MODES, PAYOUT_PURPOSES, PAYOUT_STATUSES } from '@mmgc/domain';
import { customers, kycSecrets } from './customers';
import { documents } from './documents';
import { ledgerAccounts, ledgerTransactions } from './ledger';
import { loans } from './loans';
import { branches, staff } from './org';
import { lenderPaymentAccounts, takeoverLenderLoans } from './takeovers';
import { requests } from './workflow';

export const payoutModeEnum = pgEnum('payout_mode', PAYOUT_MODES);
export const payoutStatusEnum = pgEnum('payout_status', PAYOUT_STATUSES);
export const payoutPurposeEnum = pgEnum('payout_purpose', PAYOUT_PURPOSES);
export const payoutBeneficiaryTypeEnum = pgEnum('payout_beneficiary_type', PAYOUT_BENEFICIARY_TYPES);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const xid8 = customType<{ data: string; driverData: string }>({ dataType: () => 'xid8' });

/**
 * Money released for a request (spec §2.4). One Accounts person prepares, a different person checks (CHECK
 * payouts_two_person); checking books the loan and posts the ledger in the same transaction (status PAID).
 * DB guards: a CASH payout at or above setting cash.limits.loanCashBlockAtPaise is refused on insert and again when
 * it is marked PAID (fails closed if the stored setting is unreadable); CASH pays from a CASH account, BANK/UPI from a
 * BANK account; a BANK beneficiary account is the customer's current vault bank account; a PAID or CANCELLED payout
 * never changes; payouts are never deleted.
 */
export const payouts = pgTable(
  'payouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id').notNull().references(() => requests.id),
    /**
     * The request's round when the payout was prepared — filled by the DB from requests.round (never from the caller).
     * UNIQUE (request_id, request_round) is the payout's business reference: one payout per round, even if cancelled;
     * a cancelled payout sends the request to a new round (D-1) and a replayed old prepare is refused.
     */
    // Optional for callers: the insert sends NULL and the BEFORE INSERT trigger fills it (NOT NULL is checked after it).
    requestRound: integer('request_round').notNull().$defaultFn(() => sql`NULL`),
    /** Why the money goes out (PAYOUT_PURPOSES). LOAN_DISBURSAL / TOPUP are loan payouts. */
    purpose: payoutPurposeEnum('purpose').notNull(),
    /** Who receives it. CUSTOMER ⇒ customer_id; others ⇒ beneficiary_name. */
    beneficiaryType: payoutBeneficiaryTypeEnum('beneficiary_type').notNull(),
    /** The customer the payout is for (required for CUSTOMER beneficiaries and loan purposes). */
    customerId: uuid('customer_id').references(() => customers.id),
    /** A non-customer beneficiary's name (lender, investor, other). */
    beneficiaryName: text('beneficiary_name'),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    /** Loan purposes: set when the loan is booked (LOAN_DISBURSAL) or from the start (TOPUP's target loan). */
    loanId: uuid('loan_id').references(() => loans.id),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    mode: payoutModeEnum('mode').notNull(),
    /** UTR / UPI reference (required for BANK and UPI). */
    reference: text('reference'),
    /** Stage 5 (DV 5.139): a takeover lender payment dated back (the day the money left), with the OH who approved it. */
    businessDate: date('business_date', { mode: 'string' }),
    backdateApprovedBy: uuid('backdate_approved_by').references(() => staff.id),
    /** Uploaded proof (documents type PAYMENT_PROOF). */
    proofDocumentId: uuid('proof_document_id').references(() => documents.id),
    /** Where the money comes from: the branch cash account or a bank account (ledger credit side). */
    sourceAccountId: uuid('source_account_id').notNull().references(() => ledgerAccounts.id),
    /** BANK mode (required): the customer's current bank account in the KYC vault (never stored in plain text here). */
    beneficiaryKycSecretId: uuid('beneficiary_kyc_secret_id').references(() => kycSecrets.id),
    /** UPI mode (required): the beneficiary's UPI id (UPI_ID_PATTERN). */
    /** UPI: the customer's own saved UPI id (kyc_secrets UPI_ID, decision Q5) — never a typed id. */
    beneficiaryUpiSecretId: uuid('beneficiary_upi_secret_id').references(() => kycSecrets.id),
    /**
     * Stage 5: a LENDER beneficiary's own verified, live payment account (BANK / UPI; never the customer's). The DB
     * refuses an unverified or retired account on insert and when the payout is marked PAID.
     */
    beneficiaryLenderAccountId: uuid('beneficiary_lender_account_id').references((): AnyPgColumn => lenderPaymentAccounts.id),
    /** Stage 5: purpose TAKEOVER_LENDER pays exactly one lender line (several payouts per TAKEOVER request, one live per line). */
    takeoverLenderLoanId: uuid('takeover_lender_loan_id').references((): AnyPgColumn => takeoverLenderLoans.id),
    /** Stage 5: pg_current_xact_id() of the transaction that marked it PAID (trigger-owned) — money at risk opens with it. */
    paidTxid: xid8('paid_txid'),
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
    // Stage 5: one payout per request round for every purpose except TAKEOVER_LENDER (a completed TAKEOVER request pays
    // each lender line; one live payout per line — trigger payouts_takeover_line).
    uniqueIndex('payouts_request_round').on(t.requestId, t.requestRound).where(sql`${t.takeoverLenderLoanId} IS NULL`),
    check('payouts_amount', sql`${t.amountPaise} > 0`),
    check('payouts_two_person', sql`${t.checkedBy} IS NULL OR ${t.checkedBy} <> ${t.preparedBy}`),
    check('payouts_checked_pair', sql`(${t.checkedBy} IS NULL) = (${t.checkedAt} IS NULL)`),
    check('payouts_paid', sql`(${t.status} = 'PAID') = (${t.checkedBy} IS NOT NULL AND ${t.ledgerTransactionId} IS NOT NULL)`),
    // A loan payout names its loan once paid (a top-up from the start); other purposes may name one (e.g. a refund).
    check('payouts_loan_purpose', sql`${t.status} <> 'PAID' OR ${t.purpose} NOT IN ('LOAN_DISBURSAL', 'TOPUP') OR ${t.loanId} IS NOT NULL`),
    check('payouts_topup_loan', sql`${t.purpose} <> 'TOPUP' OR ${t.loanId} IS NOT NULL`),
    check('payouts_customer', sql`(${t.beneficiaryType} <> 'CUSTOMER' AND ${t.purpose} NOT IN ('LOAN_DISBURSAL', 'TOPUP')) OR ${t.customerId} IS NOT NULL`),
    check('payouts_beneficiary_name', sql`${t.beneficiaryType} = 'CUSTOMER' OR length(trim(coalesce(${t.beneficiaryName}, ''))) > 0`),
    // Money that left by bank or UPI has its proof on file before it is marked PAID.
    check('payouts_proof', sql`${t.status} <> 'PAID' OR ${t.mode} = 'CASH' OR ${t.proofDocumentId} IS NOT NULL`),
    check('payouts_cancelled', sql`(${t.status} = 'CANCELLED') = (${t.cancelledBy} IS NOT NULL AND ${t.cancelledAt} IS NOT NULL
      AND length(trim(coalesce(${t.cancelReason}, ''))) > 0)`),
    check('payouts_reference', sql`${t.mode} = 'CASH' OR length(trim(coalesce(${t.reference}, ''))) > 0`),
    // Stage 5 (plan §9.6): BANK names exactly one of the customer's vault bank account or a lender payment account; UPI
    // exactly one of the customer's saved UPI id or a lender payment account; CASH neither.
    check('payouts_beneficiary', sql`(${t.beneficiaryKycSecretId} IS NULL OR ${t.mode} = 'BANK')
      AND (${t.mode} <> 'BANK' OR ((${t.beneficiaryKycSecretId} IS NOT NULL) <> (${t.beneficiaryLenderAccountId} IS NOT NULL)))`),
    // Decision Q5: a UPI payout goes to the customer's own saved UPI id (payouts_accounts_check checks whose it is).
    check('payouts_beneficiary_upi', sql`(${t.beneficiaryUpiSecretId} IS NULL OR ${t.mode} = 'UPI')
      AND (${t.mode} <> 'UPI' OR ((${t.beneficiaryUpiSecretId} IS NOT NULL) <> (${t.beneficiaryLenderAccountId} IS NOT NULL)))`),
    check('payouts_lender_account', sql`(${t.beneficiaryLenderAccountId} IS NULL OR (${t.beneficiaryType} = 'LENDER' AND ${t.mode} <> 'CASH'))
      AND (${t.beneficiaryType} <> 'LENDER' OR ${t.mode} = 'CASH' OR ${t.beneficiaryLenderAccountId} IS NOT NULL)`),
    check('payouts_lender_line', sql`(${t.purpose} = 'TAKEOVER_LENDER') = (${t.takeoverLenderLoanId} IS NOT NULL)
      AND (${t.purpose} <> 'TAKEOVER_LENDER' OR ${t.beneficiaryType} = 'LENDER')`),
    check('payouts_paid_txid', sql`(${t.status} = 'PAID') = (${t.paidTxid} IS NOT NULL) OR ${t.purpose} NOT IN ('TAKEOVER_LENDER')`),
    // One live payout per request (a cancelled one can be prepared again); lender lines: one PREPARED per line (+ trigger).
    uniqueIndex('payouts_one_live_per_request').on(t.requestId).where(sql`${t.status} <> 'CANCELLED' AND ${t.takeoverLenderLoanId} IS NULL`),
    uniqueIndex('payouts_one_prepared_per_lender_line').on(t.takeoverLenderLoanId).where(sql`${t.status} = 'PREPARED' AND ${t.takeoverLenderLoanId} IS NOT NULL`),
    // Money review M-3: one bank / UPI transfer (its UTR / UPI reference) evidences at most one live payout.
    uniqueIndex('payouts_reference_once').on(sql`upper(${t.reference})`).where(sql`${t.mode} <> 'CASH' AND ${t.status} <> 'CANCELLED'`),
    index('payouts_status_idx').on(t.status, t.branchId),
  ],
);
