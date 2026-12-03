// Stage 5 contracts (shared — controller only): takeovers & takeover funding (plan §3.1). Guards, grants and seeds are in
// the hand-written migration 0031_stage5_guards.sql; the DDL here is generated into 0030_stage5_takeovers.sql.
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, customType, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid, type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  FUNDING_REPAYMENT_MODES, LENDER_ACCOUNT_KINDS, LENDER_KINDS, LENDER_STATUSES, MONEY_AT_RISK_EVENT_KINDS, MONEY_AT_RISK_KINDS, MONEY_AT_RISK_STATUSES,
  TAKEOVER_CONVERSION_KINDS, TAKEOVER_FUNDING_STATUSES, TAKEOVER_OPENING_STATUSES, TAKEOVER_OUTCOMES, TAKEOVER_RECEIPT_SOURCES, TAKEOVER_STATUSES,
} from '@mmgc/domain';
import { customers, referralPartners } from './customers';
import { documents } from './documents';
import { custodyHandovers } from './custody';
import { appraisals, goldLots } from './gold';
import { ledgerTransactions } from './ledger';
import { loans } from './loans';
import { branches, concerns, staff } from './org';
import { payouts } from './payouts';
import { goldPurchases } from './servicing';
import { requests } from './workflow';

export const lenderKindEnum = pgEnum('lender_kind', LENDER_KINDS);
export const lenderStatusEnum = pgEnum('lender_status', LENDER_STATUSES);
export const lenderAccountKindEnum = pgEnum('lender_account_kind', LENDER_ACCOUNT_KINDS);
export const takeoverStatusEnum = pgEnum('takeover_status', TAKEOVER_STATUSES);
export const takeoverOutcomeEnum = pgEnum('takeover_outcome', TAKEOVER_OUTCOMES);
export const takeoverConversionKindEnum = pgEnum('takeover_conversion_kind', TAKEOVER_CONVERSION_KINDS);
export const takeoverReceiptSourceEnum = pgEnum('takeover_receipt_source', TAKEOVER_RECEIPT_SOURCES);
export const moneyAtRiskKindEnum = pgEnum('money_at_risk_kind', MONEY_AT_RISK_KINDS);
export const moneyAtRiskStatusEnum = pgEnum('money_at_risk_status', MONEY_AT_RISK_STATUSES);
export const moneyAtRiskEventKindEnum = pgEnum('money_at_risk_event_kind', MONEY_AT_RISK_EVENT_KINDS);
export const takeoverFundingStatusEnum = pgEnum('takeover_funding_status', TAKEOVER_FUNDING_STATUSES);
export const fundingRepaymentModeEnum = pgEnum('funding_repayment_mode', FUNDING_REPAYMENT_MODES);
export const takeoverOpeningStatusEnum = pgEnum('takeover_opening_status', TAKEOVER_OPENING_STATUSES);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => bigint(name, { mode: 'bigint' });
const xid8 = customType<{ data: string; driverData: string }>({ dataType: () => 'xid8' });
/** pg_current_xact_id() of the writing transaction (trigger-owned; the app's value is overwritten). */
const txid = (name: string) => xid8(name).notNull().default(sql`pg_current_xact_id()`);

/**
 * Other lenders (spec §3.1): lenders customers come from (`is_source`) and new lenders that repay MMGC in funded
 * takeovers (`is_new_lender`) — one table (decided overnight). NEW_UNCHECKED until an OH / MD other than the adder
 * approves it (DV 5.031, 5.032; no payment before). "Do not take over from" is a warning only (DV 5.035). Never deleted;
 * kind and name never change once approved (guard lenders_guard).
 */
export const lenders = pgTable(
  'lenders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: lenderKindEnum('kind').notNull(),
    name: text('name').notNull(),
    branchName: text('branch_name'),
    town: text('town'),
    /** The lender branch's business number (not a customer's). */
    contactPhone: text('contact_phone'),
    isSource: boolean('is_source').notNull().default(true),
    isNewLender: boolean('is_new_lender').notNull().default(false),
    status: lenderStatusEnum('status').notNull().default('NEW_UNCHECKED'),
    doNotTakeOver: boolean('do_not_take_over').notNull().default(false),
    doNotTakeOverReason: text('do_not_take_over_reason'),
    /** Usual hours from payment to the gold's release (for the lender-delay alert). */
    usualReleaseHours: integer('usual_release_hours'),
    addedBy: uuid('added_by').notNull().references(() => staff.id),
    approvedBy: uuid('approved_by').references(() => staff.id),
    approvedAt: ts('approved_at'),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    check('lenders_name', sql`length(trim(${t.name})) BETWEEN 1 AND 120`),
    check('lenders_role', sql`${t.isSource} OR ${t.isNewLender}`),
    check('lenders_two_person', sql`${t.approvedBy} IS NULL OR ${t.approvedBy} <> ${t.addedBy}`),
    check('lenders_approved', sql`(${t.approvedBy} IS NULL) = (${t.approvedAt} IS NULL) AND (${t.status} <> 'ACTIVE' OR ${t.approvedBy} IS NOT NULL)`),
    check('lenders_warning', sql`NOT ${t.doNotTakeOver} OR length(trim(coalesce(${t.doNotTakeOverReason}, ''))) >= 3`),
    check('lenders_release_hours', sql`${t.usualReleaseHours} IS NULL OR ${t.usualReleaseHours} BETWEEN 0 AND 720`),
    uniqueIndex('lenders_unique_branch').on(t.kind, sql`lower(trim(${t.name}))`, sql`lower(trim(coalesce(${t.branchName}, '')))`, sql`lower(trim(coalesce(${t.town}, '')))`),
    index('lenders_status_idx').on(t.status),
  ],
);

/**
 * A lender's own payment account (spec §3.1): BANK (IFSC, encrypted number, last 4) or UPI (encrypted id, handle + last
 * 4 shown). Recorded by one Accounts person, verified by another (DV 5.033). A change is a new row and the old one is
 * retired (DV 5.034). Lender payouts go only here (payouts.beneficiary_lender_account_id; verified and not retired —
 * DB). The proof (passbook page / cancelled-cheque photo / UPI screenshot) is an S3 object under `lender-accounts/`.
 * Never deleted; verify and retire are set once.
 */
export const lenderPaymentAccounts = pgTable(
  'lender_payment_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    lenderId: uuid('lender_id').notNull().references(() => lenders.id),
    kind: lenderAccountKindEnum('kind').notNull(),
    holderName: text('holder_name').notNull(),
    /** encryptSecret(value, 'lender-account:<lenderId>:<kind>') — "v2.…"; the full number / UPI id never leaves the vault helper. */
    ciphertext: text('ciphertext').notNull(),
    /** lookupHash('LENDER_<kind>', value) — the same account is not recorded twice. */
    lookupHash: text('lookup_hash').notNull(),
    last4: text('last4').notNull(),
    ifsc: text('ifsc'),
    bankName: text('bank_name'),
    upiHandle: text('upi_handle'),
    proofFileKey: text('proof_file_key').notNull(),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    verifiedBy: uuid('verified_by').references(() => staff.id),
    verifiedAt: ts('verified_at'),
    retiredBy: uuid('retired_by').references(() => staff.id),
    retiredAt: ts('retired_at'),
    retireReason: text('retire_reason'),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('lender_payment_accounts_v2', sql`${t.ciphertext} LIKE 'v2.%'`),
    check('lender_payment_accounts_hash', sql`${t.lookupHash} ~ '^[0-9a-f]{64}$'`),
    check('lender_payment_accounts_kind', sql`(${t.kind} = 'BANK') = (${t.ifsc} IS NOT NULL AND ${t.bankName} IS NOT NULL AND ${t.last4} ~ '^[0-9]{4}$')
      AND (${t.kind} = 'UPI') = (${t.upiHandle} IS NOT NULL AND ${t.last4} ~ '^[a-z0-9._-]{1,4}$')`),
    check('lender_payment_accounts_ifsc', sql`${t.ifsc} IS NULL OR ${t.ifsc} ~ '^[A-Z]{4}0[A-Z0-9]{6}$'`),
    check('lender_payment_accounts_upi_handle', sql`${t.upiHandle} IS NULL OR ${t.upiHandle} ~ '^[a-z][a-z0-9]{1,63}$'`),
    check('lender_payment_accounts_holder', sql`length(trim(${t.holderName})) BETWEEN 1 AND 120`),
    check('lender_payment_accounts_proof', sql`${t.proofFileKey} ~ '^lender-accounts/[0-9a-f-]{36}/[0-9a-f-]{36}\\.(jpg|png|webp|pdf)$'`),
    check('lender_payment_accounts_two_person', sql`${t.verifiedBy} IS NULL OR ${t.verifiedBy} <> ${t.recordedBy}`),
    check('lender_payment_accounts_verified', sql`(${t.verifiedBy} IS NULL) = (${t.verifiedAt} IS NULL)`),
    check('lender_payment_accounts_retired', sql`(${t.retiredAt} IS NULL) = (${t.retiredBy} IS NULL)
      AND (${t.retiredAt} IS NULL) = (${t.retireReason} IS NULL) AND (${t.retireReason} IS NULL OR length(trim(${t.retireReason})) >= 3)`),
    uniqueIndex('lender_payment_accounts_one_live').on(t.lenderId, t.kind, t.lookupHash).where(sql`${t.retiredAt} IS NULL`),
    index('lender_payment_accounts_lender_idx').on(t.lenderId),
  ],
);

/**
 * One takeover case (spec §3.1): TKO000001; customer, branch, concern, raiser; expected outcome; status forward only
 * (takeovers_guard = domain TAKEOVER_STATUS_GRAPH); the money settings copied into settings_snapshot at each submit;
 * one open takeover per customer (DV 5.015); never deleted. `gold_lot_id` is set once, by the runner's COLLECTION
 * (the lot's first event in the same transaction). `is_opening`: created by confirming a takeover already running at
 * go-live (S5-Q4) — no request.
 */
export const takeovers = pgTable(
  'takeovers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ref: text('ref').notNull().unique(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    concernId: uuid('concern_id').notNull().references(() => concerns.id),
    raisedBy: uuid('raised_by').notNull().references(() => staff.id),
    expectedOutcome: takeoverOutcomeEnum('expected_outcome').notNull(),
    status: takeoverStatusEnum('status').notNull().default('DRAFT'),
    /** The TAKEOVER / TAKEOVER_FUNDING request (set at the first submit; never changes). */
    requestId: uuid('request_id').unique().references(() => requests.id),
    isOpening: boolean('is_opening').notNull().default(false),
    /** takeoverSettingsSnapshotSchema — copied at submit; read instead of live settings for this case. */
    settingsSnapshot: jsonb('settings_snapshot'),
    submittedAt: ts('submitted_at'),
    /** The estimate shown at submit (TakeoverEstimate, paise as strings) — for the explain view and the approval summary. */
    estimate: jsonb('estimate'),
    switchReasonCode: text('switch_reason_code'),
    switchReasonNote: text('switch_reason_note'),
    referralPartnerId: uuid('referral_partner_id').references(() => referralPartners.id),
    /** The re-appraisal of the collected gold (3a appraisal, by a different appraiser where possible — DV 5.117). */
    reappraisalId: uuid('reappraisal_id').references(() => appraisals.id),
    goldLotId: uuid('gold_lot_id').unique().references(() => goldLots.id),
    /** The OH accepted a collection difference (TAKEOVER_EXCEPTION request, completed). */
    collectionDifferenceRequestId: uuid('collection_difference_request_id').references(() => requests.id),
    cancelledBy: uuid('cancelled_by').references(() => staff.id),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    backedOutBy: uuid('backed_out_by').references(() => staff.id),
    backedOutAt: ts('backed_out_at'),
    backOutReason: text('back_out_reason'),
    closedAt: ts('closed_at'),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    check('takeovers_ref', sql`${t.ref} ~ '^TKO[0-9]{6,}$'`),
    check('takeovers_submitted', sql`${t.status} IN ('DRAFT', 'CANCELLED') OR (${t.settingsSnapshot} IS NOT NULL AND ${t.submittedAt} IS NOT NULL
      AND (${t.requestId} IS NOT NULL OR ${t.isOpening}))`),
    check('takeovers_cancelled', sql`(${t.status} = 'CANCELLED') = (${t.cancelledBy} IS NOT NULL AND ${t.cancelledAt} IS NOT NULL
      AND length(trim(coalesce(${t.cancelReason}, ''))) >= 3)`),
    check('takeovers_backed_out', sql`(${t.backedOutAt} IS NULL) = (${t.backedOutBy} IS NULL) AND (${t.backedOutAt} IS NULL) = (${t.backOutReason} IS NULL)
      AND (${t.status} <> 'BACKED_OUT' OR ${t.backedOutAt} IS NOT NULL)`),
    check('takeovers_closed', sql`(${t.status} = 'CLOSED') = (${t.closedAt} IS NOT NULL)`),
    check('takeovers_switch_reason', sql`${t.switchReasonCode} IS NULL OR ${t.switchReasonCode} ~ '^[A-Z][A-Z0-9_]{1,39}$'`),
    // DV 5.015: one open takeover per customer (CLOSED and CANCELLED are over; a backed-out or in-recovery case is still open).
    uniqueIndex('takeovers_one_open_per_customer').on(t.customerId).where(sql`${t.status} NOT IN ('CLOSED', 'CANCELLED')`),
    index('takeovers_status_idx').on(t.branchId, t.status),
  ],
);

/**
 * One loan at another lender inside a takeover (spec §3.1; DV 5.007–5.010): the customer picks the loans; each is closed
 * fully. Approved / rejected one by one by the approver (DV 5.074) and paid one by one (one live TAKEOVER_LENDER payout
 * per line — DB). The compulsory fields (DV 5.038) are NOT NULL once the takeover is submitted; the line is frozen
 * after DRAFT except its approval, payment and closure slip. `takeover_open` (trigger-kept) drives the duplicate rule
 * (DV 5.029: the same lender loan number in two open takeovers is refused).
 */
export const takeoverLenderLoans = pgTable(
  'takeover_lender_loans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    takeoverId: uuid('takeover_id').notNull().references(() => takeovers.id),
    lineNo: integer('line_no').notNull(),
    lenderId: uuid('lender_id').notNull().references(() => lenders.id),
    lenderLoanNo: text('lender_loan_no'),
    loanDate: date('loan_date', { mode: 'string' }),
    /** The lender's rate, bps per month (intelligence compares it with MMGC's scheme rate). */
    rateBpsPerMonth: integer('rate_bps_per_month'),
    grossMg: integer('gross_mg'),
    netMg: integer('net_mg'),
    itemCount: integer('item_count'),
    /** The lender's closing figure (what MMGC pays it). */
    closingPaise: money('closing_paise'),
    lenderChargesPaise: money('lender_charges_paise').notNull().default(sql`0`),
    bufferPaise: money('buffer_paise').notNull().default(sql`0`),
    /** The approver's decision for this line (null = not decided). */
    approved: boolean('approved'),
    decidedAt: ts('decided_at'),
    /** Set with the PAID payout of this line (payout check); cleared only with a recorded transfer failure. */
    payoutId: uuid('payout_id').references((): AnyPgColumn => payouts.id),
    paidPaise: money('paid_paise'),
    paidAt: ts('paid_at'),
    /** Accounts confirmed with the lender that the money arrived (DV 5.084). */
    lenderConfirmedBy: uuid('lender_confirmed_by').references(() => staff.id),
    lenderConfirmedAt: ts('lender_confirmed_at'),
    closureSlipDocumentId: uuid('closure_slip_document_id').references(() => documents.id),
    takeoverOpen: boolean('takeover_open').notNull().default(true),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    unique('takeover_lender_loans_line').on(t.takeoverId, t.lineNo),
    check('takeover_lender_loans_line_no', sql`${t.lineNo} >= 1`),
    check('takeover_lender_loans_amounts', sql`(${t.closingPaise} IS NULL OR ${t.closingPaise} > 0) AND ${t.lenderChargesPaise} >= 0 AND ${t.bufferPaise} >= 0
      AND (${t.paidPaise} IS NULL OR ${t.paidPaise} > 0)`),
    check('takeover_lender_loans_weights', sql`(${t.grossMg} IS NULL OR ${t.grossMg} > 0) AND (${t.netMg} IS NULL OR (${t.netMg} > 0 AND (${t.grossMg} IS NULL OR ${t.netMg} <= ${t.grossMg})))
      AND (${t.itemCount} IS NULL OR ${t.itemCount} >= 1)`),
    check('takeover_lender_loans_rate', sql`${t.rateBpsPerMonth} IS NULL OR ${t.rateBpsPerMonth} BETWEEN 0 AND 1000`),
    check('takeover_lender_loans_loan_no', sql`${t.lenderLoanNo} IS NULL OR length(trim(${t.lenderLoanNo})) BETWEEN 1 AND 40`),
    check('takeover_lender_loans_decided', sql`(${t.approved} IS NULL) = (${t.decidedAt} IS NULL)`),
    // Paid with its payout; an opening takeover's line (paid before go-live) is paid with no payout (guard).
    check('takeover_lender_loans_paid', sql`(${t.paidPaise} IS NULL) = (${t.paidAt} IS NULL) AND (${t.payoutId} IS NULL OR ${t.paidPaise} IS NOT NULL)
      AND (${t.paidPaise} IS NULL OR ${t.approved} IS TRUE)`),
    check('takeover_lender_loans_confirmed', sql`(${t.lenderConfirmedBy} IS NULL) = (${t.lenderConfirmedAt} IS NULL) AND (${t.lenderConfirmedBy} IS NULL OR ${t.paidPaise} IS NOT NULL)`),
    // DV 5.029: one open takeover per lender loan number.
    uniqueIndex('takeover_lender_loans_open_loan_no').on(t.lenderId, sql`upper(trim(${t.lenderLoanNo}))`).where(sql`${t.takeoverOpen} AND ${t.lenderLoanNo} IS NOT NULL`),
    index('takeover_lender_loans_takeover_idx').on(t.takeoverId),
  ],
);

/**
 * A lender receipt photo (PDF §7.2 step 1, §15): its document (LENDER_RECEIPT), the AI's suggestion (fields +
 * confidences) when `takeover.aiReadReceipts` is on, and the person who confirmed the figures. An AI read is used only
 * once a person confirmed it: a takeover is not submitted with an unconfirmed AI receipt (DB, at submit).
 */
export const takeoverReceipts = pgTable(
  'takeover_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    lenderLoanId: uuid('lender_loan_id').notNull().references(() => takeoverLenderLoans.id),
    documentId: uuid('document_id').notNull().unique().references(() => documents.id),
    source: takeoverReceiptSourceEnum('source').notNull(),
    /** lenderReceiptAiFieldsSchema (AI only). */
    aiFields: jsonb('ai_fields'),
    /** lenderReceiptConfidencesSchema (AI only). */
    aiConfidences: jsonb('ai_confidences'),
    /** A lost receipt replaced by the lender's duplicate or statement (DV 5.043). */
    isDuplicate: boolean('is_duplicate').notNull().default(false),
    confirmedBy: uuid('confirmed_by').references(() => staff.id),
    confirmedAt: ts('confirmed_at'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('takeover_receipts_ai', sql`(${t.source} = 'AI') = (${t.aiFields} IS NOT NULL) AND (${t.aiFields} IS NULL) = (${t.aiConfidences} IS NULL)`),
    check('takeover_receipts_confirmed', sql`(${t.confirmedBy} IS NULL) = (${t.confirmedAt} IS NULL)`),
    index('takeover_receipts_line_idx').on(t.lenderLoanId),
  ],
);

/** Jewels as the receipt lists them (DV 5.039). Frozen once the takeover leaves DRAFT. */
export const takeoverReceiptJewels = pgTable(
  'takeover_receipt_jewels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    lenderLoanId: uuid('lender_loan_id').notNull().references(() => takeoverLenderLoans.id),
    lineNo: integer('line_no').notNull(),
    description: text('description').notNull(),
    itemCount: integer('item_count').notNull(),
    grossMg: integer('gross_mg'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('takeover_receipt_jewels_line').on(t.lenderLoanId, t.lineNo),
    check('takeover_receipt_jewels_values', sql`${t.lineNo} >= 1 AND ${t.itemCount} >= 1 AND (${t.grossMg} IS NULL OR ${t.grossMg} > 0)
      AND length(trim(${t.description})) BETWEEN 1 AND 120`),
  ],
);

/** Enquiries that never reached approval (DV 5.143, 5.144). Append-only. */
export const takeoverEnquiries = pgTable(
  'takeover_enquiries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').references(() => customers.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    lenderId: uuid('lender_id').references(() => lenders.id),
    lenderName: text('lender_name'),
    amountPaise: money('amount_paise'),
    dropReasonCode: text('drop_reason_code').notNull(),
    note: text('note'),
    /** The draft takeover it came from, if any. */
    takeoverId: uuid('takeover_id').references(() => takeovers.id),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('takeover_enquiries_lender', sql`${t.lenderId} IS NOT NULL OR length(trim(coalesce(${t.lenderName}, ''))) > 0`),
    check('takeover_enquiries_amount', sql`${t.amountPaise} IS NULL OR ${t.amountPaise} > 0`),
    check('takeover_enquiries_reason', sql`${t.dropReasonCode} ~ '^[A-Z][A-Z0-9_]{1,39}$'`),
    index('takeover_enquiries_branch_idx').on(t.branchId, t.createdAt),
  ],
);

/**
 * A lender payment whose transfer failed (spec §4.4, DV 5.087): the PAID payout stays as it was; its posting is
 * reversed (reversal_transaction_id) and the line may be paid again with a fresh two-person payout. Append-only.
 */
export const takeoverPayoutFailures = pgTable(
  'takeover_payout_failures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    payoutId: uuid('payout_id').notNull().unique().references(() => payouts.id),
    lenderLoanId: uuid('lender_loan_id').notNull().references(() => takeoverLenderLoans.id),
    reason: text('reason').notNull(),
    reversalTransactionId: uuid('reversal_transaction_id').notNull().unique().references(() => ledgerTransactions.id),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    createdTxid: txid('created_txid'),
  },
  (t) => [check('takeover_payout_failures_reason', sql`length(trim(${t.reason})) >= 3`)],
);

/**
 * Money at risk (PDF §7.2): one per takeover. Opened only in the transaction that marks a lender payout of the
 * takeover PAID (or confirms an opening takeover); its amount changes only with an AMOUNT_ADDED event; CLOSED only in
 * the transaction of the takeover's final conversion / funding repayment, and only if at COMMIT no gold of the takeover
 * is still owned by the takeover and its TAKEOVER_RECEIVABLE balance is 0. A loss makes it IN_RECOVERY (still open).
 * Never deleted (guard money_at_risk_guard + deferred money_at_risk_close_secured).
 */
export const moneyAtRisk = pgTable(
  'money_at_risk',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    takeoverId: uuid('takeover_id').notNull().unique().references(() => takeovers.id),
    kind: moneyAtRiskKindEnum('kind').notNull(),
    /** The real payment time (DV 5.139: the timer runs from the real payment, even if the payment is back-dated). */
    openedAt: ts('opened_at').notNull(),
    amountPaise: money('amount_paise').notNull(),
    status: moneyAtRiskStatusEnum('status').notNull().default('OPEN'),
    /** 0 none · 1 owner · 2 department head · 3 OH · 4 MDs (TAKEOVER_ESCALATION_LEVELS). */
    escalationLevel: integer('escalation_level').notNull().default(0),
    lastEscalatedAt: ts('last_escalated_at'),
    inRecoveryAt: ts('in_recovery_at'),
    closedAt: ts('closed_at'),
    closingConversionId: uuid('closing_conversion_id').references((): AnyPgColumn => takeoverConversions.id),
    closingRepaymentId: uuid('closing_repayment_id').references((): AnyPgColumn => takeoverFundingRepayments.id),
    createdTxid: txid('created_txid'),
    version: integer('version').notNull().default(1),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    check('money_at_risk_amount', sql`${t.amountPaise} > 0`),
    check('money_at_risk_level', sql`${t.escalationLevel} BETWEEN 0 AND 4 AND (${t.escalationLevel} = 0) = (${t.lastEscalatedAt} IS NULL)`),
    check('money_at_risk_closed', sql`(${t.status} = 'CLOSED') = (${t.closedAt} IS NOT NULL)
      AND (${t.status} <> 'CLOSED' OR (${t.closingConversionId} IS NOT NULL) <> (${t.closingRepaymentId} IS NOT NULL))
      AND (${t.status} = 'CLOSED' OR (${t.closingConversionId} IS NULL AND ${t.closingRepaymentId} IS NULL))`),
    check('money_at_risk_recovery', sql`(${t.status} = 'IN_RECOVERY') <= (${t.inRecoveryAt} IS NOT NULL)`),
    index('money_at_risk_open_idx').on(t.status, t.openedAt),
  ],
);

/** Append-only history of a money-at-risk record (forbid_mutation). actor null = the system (the hourly watch). */
export const moneyAtRiskEvents = pgTable(
  'money_at_risk_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    moneyAtRiskId: uuid('money_at_risk_id').notNull().references(() => moneyAtRisk.id),
    kind: moneyAtRiskEventKindEnum('kind').notNull(),
    /** ESCALATED: the level reached (repeat = same level again). */
    level: integer('level'),
    /** OPENED / AMOUNT_ADDED / PART_CONVERTED: the paise. */
    amountPaise: money('amount_paise'),
    payoutId: uuid('payout_id').references(() => payouts.id),
    note: text('note'),
    actorId: uuid('actor_id').references(() => staff.id),
    at: ts('at').notNull().defaultNow(),
    createdTxid: txid('created_txid'),
  },
  (t) => [
    check('money_at_risk_events_level', sql`(${t.kind} = 'ESCALATED') = (${t.level} IS NOT NULL) AND (${t.level} IS NULL OR ${t.level} BETWEEN 1 AND 4)`),
    check('money_at_risk_events_amount', sql`(${t.kind} IN ('OPENED', 'AMOUNT_ADDED', 'PART_CONVERTED')) = (${t.amountPaise} IS NOT NULL)
      AND (${t.amountPaise} IS NULL OR ${t.amountPaise} > 0)`),
    index('money_at_risk_events_record_idx').on(t.moneyAtRiskId, t.at),
  ],
);

/**
 * One conversion of a takeover's gold (spec §4.7; DV 5.120, 5.121): LOAN (3a booking, source TAKEOVER), SALE (3b
 * purchase, source TAKEOVER_LOT) or FUNDING (takeover_fundings). Exactly one target per kind; the jewels it covers
 * (the conversion appraisal's); the receivable it clears; the two people (preparer ≠ confirmer). Append-only.
 * CUSTOMER_REPAID: a back-out the customer repaid (gold returned through a RETURN_TO_CUSTOMER hand-over).
 */
export const takeoverConversions = pgTable(
  'takeover_conversions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    takeoverId: uuid('takeover_id').notNull().references(() => takeovers.id),
    kind: takeoverConversionKindEnum('kind').notNull(),
    loanId: uuid('loan_id').unique().references(() => loans.id),
    purchaseId: uuid('purchase_id').unique().references(() => goldPurchases.id),
    fundingId: uuid('funding_id').unique().references((): AnyPgColumn => takeoverFundings.id),
    /** The appraisal of the converted jewels (LOAN / SALE). */
    appraisalId: uuid('appraisal_id').references(() => appraisals.id),
    jewelIds: uuid('jewel_ids').array().notNull().default(sql`'{}'::uuid[]`),
    receivableClearedPaise: money('receivable_cleared_paise').notNull(),
    /** The lot change of this conversion (TAKEOVER_CONVERSION / TO_STOCK) — null for FUNDING (the hand-over releases it). */
    lotChangeId: uuid('lot_change_id').unique(),
    preparedBy: uuid('prepared_by').notNull().references(() => staff.id),
    confirmedBy: uuid('confirmed_by').notNull().references(() => staff.id),
    ledgerTransactionId: uuid('ledger_transaction_id').unique().references(() => ledgerTransactions.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    createdTxid: txid('created_txid'),
  },
  (t) => [
    check('takeover_conversions_target', sql`(${t.kind} = 'LOAN') = (${t.loanId} IS NOT NULL) AND (${t.kind} = 'SALE') = (${t.purchaseId} IS NOT NULL)
      AND (${t.kind} = 'FUNDING') = (${t.fundingId} IS NOT NULL)`),
    check('takeover_conversions_jewels', sql`(${t.kind} IN ('LOAN', 'SALE')) = (${t.appraisalId} IS NOT NULL AND cardinality(${t.jewelIds}) >= 1)`),
    check('takeover_conversions_posting', sql`${t.kind} = 'FUNDING' OR ${t.ledgerTransactionId} IS NOT NULL`),
    check('takeover_conversions_amount', sql`${t.receivableClearedPaise} >= 0`),
    check('takeover_conversions_two_person', sql`${t.confirmedBy} <> ${t.preparedBy}`),
    index('takeover_conversions_takeover_idx').on(t.takeoverId),
  ],
);

/**
 * A funded takeover (PDF §7.3): the new lender (a lenders row with is_new_lender), its commitment document, the expected
 * repayment and date, the charge and payer snapshot, status forward only, the hand-over of the gold to the new lender.
 */
export const takeoverFundings = pgTable(
  'takeover_fundings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    takeoverId: uuid('takeover_id').notNull().unique().references(() => takeovers.id),
    newLenderId: uuid('new_lender_id').notNull().references(() => lenders.id),
    commitmentDocumentId: uuid('commitment_document_id').references(() => documents.id),
    expectedPaise: money('expected_paise').notNull(),
    expectedOn: date('expected_on', { mode: 'string' }).notNull(),
    /** fundingChargeSplit at start: { chargePaise, gstPaise, customerPaise, newLenderPaise } (paise strings) + the rules used. */
    chargeSnapshot: jsonb('charge_snapshot').notNull(),
    status: takeoverFundingStatusEnum('status').notNull().default('AWAITING'),
    /** Late alarms: 0 none · 1 OH · 2 MDs (fundingLateLevel). */
    lateLevel: integer('late_level').notNull().default(0),
    lastLateAlertAt: ts('last_late_alert_at'),
    handoverId: uuid('handover_id').unique().references(() => custodyHandovers.id),
    handedOverAt: ts('handed_over_at'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    check('takeover_fundings_expected', sql`${t.expectedPaise} > 0`),
    check('takeover_fundings_late', sql`${t.lateLevel} BETWEEN 0 AND 2 AND (${t.lateLevel} = 0) = (${t.lastLateAlertAt} IS NULL)`),
    check('takeover_fundings_handover', sql`(${t.handoverId} IS NULL) = (${t.handedOverAt} IS NULL)`),
  ],
);

/**
 * Money in from the new lender (DV 5.164, 5.165): parts allowed; UTR unique among all rows (a repayment is never
 * edited — a mistake is reversed by a new row of the correction request); Σ ≤ expected + charge is the service's.
 * Append-only.
 */
export const takeoverFundingRepayments = pgTable(
  'takeover_funding_repayments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fundingId: uuid('funding_id').notNull().references(() => takeoverFundings.id),
    amountPaise: money('amount_paise').notNull(),
    mode: fundingRepaymentModeEnum('mode').notNull(),
    utr: text('utr').notNull(),
    proofDocumentId: uuid('proof_document_id').notNull().references(() => documents.id),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    /** The repayment that clears the funding in full (closes money at risk in its transaction). */
    isFinal: boolean('is_final').notNull().default(false),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    ledgerTransactionId: uuid('ledger_transaction_id').notNull().unique().references(() => ledgerTransactions.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    createdTxid: txid('created_txid'),
  },
  (t) => [
    check('takeover_funding_repayments_amount', sql`${t.amountPaise} > 0`),
    check('takeover_funding_repayments_utr', sql`length(trim(${t.utr})) BETWEEN 6 AND 64`),
    uniqueIndex('takeover_funding_repayments_utr_once').on(sql`upper(trim(${t.utr}))`),
    uniqueIndex('takeover_funding_repayments_one_final').on(t.fundingId).where(sql`${t.isFinal}`),
  ],
);

/**
 * A takeover already running at go-live (S5-Q4, spec §4.10): Accounts record it (customer, lender lines, amounts, paid
 * date, where the gold is); the OH confirms (recorded_by ≠ confirmed_by). Confirming creates the takeover in its real
 * state and opens money at risk from the real paid date in the same transaction (confirmed_txid).
 */
export const takeoverOpenings = pgTable(
  'takeover_openings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    concernId: uuid('concern_id').notNull().references(() => concerns.id),
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    goldPlace: text('gold_place', { enum: ['AT_LENDER', 'WITH_MMGC'] }).notNull(),
    /** recordOpeningTakeoverInputSchema.lines (paise as strings). */
    lines: jsonb('lines').notNull(),
    totalPaidPaise: money('total_paid_paise').notNull(),
    status: takeoverOpeningStatusEnum('status').notNull().default('PENDING_CONFIRMATION'),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    confirmedBy: uuid('confirmed_by').references(() => staff.id),
    confirmedAt: ts('confirmed_at'),
    rejectReason: text('reject_reason'),
    takeoverId: uuid('takeover_id').unique().references(() => takeovers.id),
    confirmedTxid: xid8('confirmed_txid'),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('takeover_openings_total', sql`${t.totalPaidPaise} > 0`),
    check('takeover_openings_two_person', sql`${t.confirmedBy} IS NULL OR ${t.confirmedBy} <> ${t.recordedBy}`),
    check('takeover_openings_state', sql`CASE ${t.status}
      WHEN 'PENDING_CONFIRMATION' THEN ${t.confirmedBy} IS NULL AND ${t.confirmedAt} IS NULL AND ${t.takeoverId} IS NULL AND ${t.rejectReason} IS NULL
      WHEN 'CONFIRMED' THEN ${t.confirmedBy} IS NOT NULL AND ${t.confirmedAt} IS NOT NULL AND ${t.takeoverId} IS NOT NULL AND ${t.rejectReason} IS NULL
      ELSE ${t.confirmedBy} IS NOT NULL AND ${t.confirmedAt} IS NOT NULL AND ${t.takeoverId} IS NULL AND length(trim(coalesce(${t.rejectReason}, ''))) >= 3 END`),
    uniqueIndex('takeover_openings_one_pending_per_customer').on(t.customerId).where(sql`${t.status} = 'PENDING_CONFIRMATION'`),
  ],
);
