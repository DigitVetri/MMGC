// Stage 3b (servicing, gold purchase, EMI loans, policies) — contracts. Every table, CHECK and index of plan §2
// "Migrations" (renumbered after Stage 4; Stage 4's gold_lot_changes / RETURN_TO_CUSTOMER hand-over replace the planned
// gold_lot_changes / gold_handbacks). The guards (triggers, grants, seeds) are hand-written in 0024_stage3b_guards.sql (review guards: 0025_stage3b_review_guards.sql).
// Controller-owned: tracks never add migrations.
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, customType, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn,
  foreignKey,
} from 'drizzle-orm/pg-core';
import {
  CREDIT_ENTRY_SOURCES, PAYMENT_MODES, POLICY_STATUSES, POLICY_TYPES, PURCHASE_SOURCES, PURCHASE_STATUSES, VEHICLE_EVENT_KINDS, VEHICLE_STATUSES,
} from '@mmgc/domain';
import { customers } from './customers';
import { documentTypeEnum, documents } from './documents';
import { appraisals, goldLots } from './gold';
import { ledgerTransactions } from './ledger';
import { loanEvents, loans } from './loans';
import { branches, concerns, staff } from './org';
import { payouts } from './payouts';
import { requests } from './workflow';
import { goldLotChanges } from './custody';
import { takeovers } from './takeovers';

export const paymentModeEnum = pgEnum('payment_mode', PAYMENT_MODES);
export const creditEntrySourceEnum = pgEnum('credit_entry_source', CREDIT_ENTRY_SOURCES);
export const purchaseSourceEnum = pgEnum('purchase_source', PURCHASE_SOURCES);
export const purchaseStatusEnum = pgEnum('purchase_status', PURCHASE_STATUSES);
export const vehicleStatusEnum = pgEnum('vehicle_status', VEHICLE_STATUSES);
export const vehicleEventKindEnum = pgEnum('vehicle_event_kind', VEHICLE_EVENT_KINDS);
export const policyTypeEnum = pgEnum('policy_type', POLICY_TYPES);
export const policyStatusEnum = pgEnum('policy_status', POLICY_STATUSES);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => bigint(name, { mode: 'bigint' });
/** Postgres xid8 (the top-level transaction id), read as decimal text. Trigger-owned wherever it appears. */
const xid8 = customType<{ data: string; driverData: string }>({ dataType: () => 'xid8' });
const txid = (name: string) => xid8(name).notNull().default(sql`pg_current_xact_id()`);

/**
 * One counter payment (spec §2.1; track A). The split is stored per bucket and adds up to the amount (CHECK). Written
 * once in the posting transaction (event + ledger + payment); afterwards only `reversed_by_request_id` / `reversed_at`
 * may be set, once (trigger payments_guard); never deleted. DB guards: a UPI / BANK payment has a reference, and one
 * reference (UTR, case-insensitive) evidences at most one live payment; a CASH payment at or above
 * cash.limits.receiptBlockAtPaise is refused (trigger payments_cash_limit, fails closed on an unreadable setting).
 */
export const payments = pgTable(
  'payments',
  {
    /** Chosen by the service before the event is written (the event payload names it). */
    id: uuid('id').primaryKey().defaultRandom(),
    /** GRC-R000001 — counter receipt.<CONCERN> (formatReceiptNo). */
    receiptNo: text('receipt_no').notNull().unique(),
    concernId: uuid('concern_id').notNull().references(() => concerns.id),
    loanId: uuid('loan_id').notNull().references(() => loans.id),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    /** The business date the payment counts from (IST). Before today only with an approved PAYMENT_BACKDATE request. */
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    mode: paymentModeEnum('mode').notNull(),
    /** UTR / bank reference (normalisePaymentReference); required for UPI and BANK. Not PII; never in URLs. */
    reference: text('reference'),
    /** Optional proof (documents type PAYMENT_PROOF). */
    proofDocumentId: uuid('proof_document_id').references(() => documents.id),
    amountPaise: money('amount_paise').notNull(),
    interestPaise: money('interest_paise').notNull(),
    penalPaise: money('penal_paise').notNull(),
    principalPaise: money('principal_paise').notNull(),
    feesPaise: money('fees_paise').notNull(),
    excessPaise: money('excess_paise').notNull(),
    /** What the customer chose for the excess (answer 1.2; domain EXCESS_CHOICES) ⇔ excess > 0; NULL = no excess (payload NONE). */
    excessHandling: text('excess_handling', { enum: ['CUSTOMER_CREDIT', 'REFUND'] }),
    receivedBy: uuid('received_by').notNull().references(() => staff.id),
    receivedAt: ts('received_at').notNull().defaultNow(),
    backdateRequestId: uuid('backdate_request_id').references(() => requests.id),
    /** The PAYMENT loan event (written in the same transaction). */
    loanEventId: uuid('loan_event_id').notNull().unique().references(() => loanEvents.id),
    /** The PAYMENT posting. */
    ledgerTransactionId: uuid('ledger_transaction_id').notNull().unique().references(() => ledgerTransactions.id),
    /** The interest recognition posting made first (interestToRecognise > 0), else null. */
    recognitionTransactionId: uuid('recognition_transaction_id').unique().references(() => ledgerTransactions.id),
    /** Set once, by the approved PAYMENT_REVERSAL. */
    reversedByRequestId: uuid('reversed_by_request_id').unique().references(() => requests.id),
    reversedAt: ts('reversed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('payments_receipt_no', sql`${t.receiptNo} ~ '^[A-Z]{2,6}-R[0-9]{6,}$'`),
    check('payments_amount', sql`${t.amountPaise} > 0`),
    check('payments_buckets', sql`${t.interestPaise} >= 0 AND ${t.penalPaise} >= 0 AND ${t.principalPaise} >= 0 AND ${t.feesPaise} >= 0 AND ${t.excessPaise} >= 0`),
    check('payments_split_adds_up', sql`${t.interestPaise} + ${t.penalPaise} + ${t.principalPaise} + ${t.feesPaise} + ${t.excessPaise} = ${t.amountPaise}`),
    check('payments_excess', sql`(${t.excessPaise} = 0) = (${t.excessHandling} IS NULL)`),
    check('payments_excess_handling', sql`${t.excessHandling} IS NULL OR ${t.excessHandling} IN ('CUSTOMER_CREDIT', 'REFUND')`),
    check('payments_reference', sql`${t.mode} = 'CASH' OR length(trim(coalesce(${t.reference}, ''))) > 0`),
    check('payments_reference_cash', sql`${t.mode} <> 'CASH' OR ${t.reference} IS NULL`),
    check('payments_reversed', sql`(${t.reversedByRequestId} IS NULL) = (${t.reversedAt} IS NULL)`),
    // One UTR / bank reference evidences at most one live payment (a reversed payment frees it).
    uniqueIndex('payments_reference_once').on(sql`upper(${t.reference})`).where(sql`${t.mode} <> 'CASH' AND ${t.reversedByRequestId} IS NULL`),
    // Review I4: one approved back-date request dates one payment.
    uniqueIndex('payments_one_per_backdate_request').on(t.backdateRequestId).where(sql`${t.backdateRequestId} IS NOT NULL`),
    index('payments_loan_idx').on(t.loanId, t.businessDate),
    index('payments_branch_date_idx').on(t.branchId, t.businessDate),
  ],
);

/**
 * Customer credit, per concern (spec §2.1; answer 1.2): an excess held on the customer, used only by an approved
 * adjustment (to a loan of the same concern) or refunded by a two-person payout. Append-only; delta ≠ 0; each business
 * reference (source + source id) once; the balance per (customer, concern) never goes below 0 (deferred constraint
 * trigger; services also lock pg_advisory_xact_lock per customer + concern).
 */
export const customerCreditEntries = pgTable(
  'customer_credit_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    concernId: uuid('concern_id').notNull().references(() => concerns.id),
    deltaPaise: money('delta_paise').notNull(),
    source: creditEntrySourceEnum('source').notNull(),
    /** The payment (PAYMENT_EXCESS), request (ADJUSTMENT / REVERSAL) or payout (REFUND) it comes from. */
    sourceId: uuid('source_id').notNull(),
    loanId: uuid('loan_id').references(() => loans.id),
    ledgerTransactionId: uuid('ledger_transaction_id').references(() => ledgerTransactions.id),
    note: text('note'),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('customer_credit_entries_delta', sql`${t.deltaPaise} <> 0`),
    // An excess or a recovery surplus is held (+); an adjustment or a refund uses credit (−); a reversal undoes either (any sign).
    check('customer_credit_entries_sign', sql`${t.source}::text = 'REVERSAL' OR (${t.deltaPaise} > 0) = (${t.source}::text IN ('PAYMENT_EXCESS', 'RECOVERY_SURPLUS'))`),
    uniqueIndex('customer_credit_entries_source_once').on(t.source, t.sourceId),
    index('customer_credit_entries_customer_idx').on(t.customerId, t.concernId),
  ],
);

/**
 * A gold purchase "for sale" (PDF §7.5; track D). The figures are a snapshot at the quote (value at the latest approved
 * rate, deduction lines, loan settlement via C's closing quote) — value − deductions − settlement = net − shortfall,
 * with net ≥ 0 and shortfall ≥ 0 never both > 0 (a shortfall only when purchase.shortfall = CUSTOMER_PAYS_DIFFERENCE;
 * service). Consent: the photo's uploader ≠ its confirmer (CHECK + trigger: the uploader is the document's). One live
 * purchase per appraisal and per source loan; COMPLETED / CANCELLED never change; never deleted.
 */
export const goldPurchases = pgTable(
  'gold_purchases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** PUR000001 — counter purchase.ref. */
    ref: text('ref').notNull().unique(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    source: purchaseSourceEnum('source').notNull(),
    /** FRESH_APPRAISAL: the completed 3a appraisal of the jewels. */
    appraisalId: uuid('appraisal_id').references(() => appraisals.id),
    /** LOAN_LOT: the customer's open loan whose lot is bought (its outstanding is netted, the loan closed — reason PURCHASE). */
    sourceLoanId: uuid('source_loan_id').references(() => loans.id),
    /** Stage 5 TAKEOVER_LOT: the takeover whose lot is bought (settlement = its receivable, + gap interest if sameOnSale). */
    takeoverId: uuid('takeover_id').references((): AnyPgColumn => takeovers.id),
    /** LOAN_LOT: that loan's lot; FRESH_APPRAISAL: the stock lot made at completion. Owner STOCK, status FOR_SALE after completion. */
    lotId: uuid('lot_id').references(() => goldLots.id),
    rateDate: date('rate_date', { mode: 'string' }).notNull(),
    /** { byPurity: [...], goldRateIds } — the valuation snapshot (appraisalValuationSchema shape). */
    valuation: jsonb('valuation').notNull(),
    goldValuePaise: money('gold_value_paise').notNull(),
    /** purchaseDeductionLinesSchema: every MD deduction line, with the paise it took. */
    deductionLines: jsonb('deduction_lines').notNull(),
    deductionsPaise: money('deductions_paise').notNull(),
    /** The closing amount of the source loan on the quote date (0 for fresh gold). */
    loanSettlementPaise: money('loan_settlement_paise').notNull(),
    netPayablePaise: money('net_payable_paise').notNull(),
    /** The loan is larger than the net value: what the customer pays (CUSTOMER_PAYS_DIFFERENCE), else 0. */
    shortfallPaise: money('shortfall_paise').notNull(),
    consentDocumentId: uuid('consent_document_id').references(() => documents.id),
    consentUploadedBy: uuid('consent_uploaded_by').references(() => staff.id),
    consentUploadedAt: ts('consent_uploaded_at'),
    consentConfirmedBy: uuid('consent_confirmed_by').references(() => staff.id),
    consentConfirmedAt: ts('consent_confirmed_at'),
    requestId: uuid('request_id').unique().references(() => requests.id),
    payoutId: uuid('payout_id').unique().references(() => payouts.id),
    /** Stage 4's TO_STOCK lot change written at completion. */
    lotChangeId: uuid('lot_change_id').unique().references(() => goldLotChanges.id),
    status: purchaseStatusEnum('status').notNull().default('DRAFT'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    cancelledBy: uuid('cancelled_by').references(() => staff.id),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    version: integer('version').notNull().default(1),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    check('gold_purchases_ref', sql`${t.ref} ~ '^PUR[0-9]{6,}$'`),
    // Stage 5: TAKEOVER_LOT values the re-appraisal of the takeover's gold (appraisal) and buys the takeover's lot.
    check('gold_purchases_source', sql`(${t.source}::text IN ('FRESH_APPRAISAL', 'TAKEOVER_LOT')) = (${t.appraisalId} IS NOT NULL)
      AND (${t.source} = 'LOAN_LOT') = (${t.sourceLoanId} IS NOT NULL AND ${t.lotId} IS NOT NULL)
      AND (${t.source}::text = 'TAKEOVER_LOT') = (${t.takeoverId} IS NOT NULL AND ${t.lotId} IS NOT NULL)`),
    check('gold_purchases_money', sql`${t.goldValuePaise} > 0 AND ${t.deductionsPaise} >= 0 AND ${t.loanSettlementPaise} >= 0
      AND ${t.netPayablePaise} >= 0 AND ${t.shortfallPaise} >= 0 AND (${t.netPayablePaise} = 0 OR ${t.shortfallPaise} = 0)`),
    check('gold_purchases_adds_up', sql`${t.goldValuePaise} - ${t.deductionsPaise} - ${t.loanSettlementPaise} = ${t.netPayablePaise} - ${t.shortfallPaise}`),
    check('gold_purchases_consent_upload', sql`(${t.consentDocumentId} IS NULL) = (${t.consentUploadedBy} IS NULL) AND (${t.consentUploadedBy} IS NULL) = (${t.consentUploadedAt} IS NULL)`),
    check('gold_purchases_consent_confirm', sql`(${t.consentConfirmedBy} IS NULL) = (${t.consentConfirmedAt} IS NULL)
      AND (${t.consentConfirmedBy} IS NULL OR ${t.consentDocumentId} IS NOT NULL)`),
    check('gold_purchases_two_person', sql`${t.consentConfirmedBy} IS NULL OR ${t.consentConfirmedBy} <> ${t.consentUploadedBy}`),
    // H (D's N-1): a DRAFT may be CANCELLED before any consent photo.
    check('gold_purchases_status', sql`(${t.status} IN ('DRAFT', 'CANCELLED') OR ${t.consentDocumentId} IS NOT NULL)
      AND (${t.status} NOT IN ('CONSENT_CONFIRMED', 'SUBMITTED', 'COMPLETED') OR ${t.consentConfirmedBy} IS NOT NULL)
      AND (${t.status} NOT IN ('SUBMITTED', 'COMPLETED') OR ${t.requestId} IS NOT NULL)
      AND (${t.status} <> 'COMPLETED' OR (${t.lotId} IS NOT NULL AND ${t.lotChangeId} IS NOT NULL AND (${t.payoutId} IS NOT NULL OR ${t.netPayablePaise} = 0)))`),
    check('gold_purchases_cancelled', sql`(${t.status} = 'CANCELLED') = (${t.cancelledBy} IS NOT NULL AND ${t.cancelledAt} IS NOT NULL
      AND length(trim(coalesce(${t.cancelReason}, ''))) > 0)`),
    // One live purchase per appraisal and per source loan.
    uniqueIndex('gold_purchases_one_per_appraisal').on(t.appraisalId).where(sql`${t.appraisalId} IS NOT NULL AND ${t.status} <> 'CANCELLED'`),
    uniqueIndex('gold_purchases_one_per_loan').on(t.sourceLoanId).where(sql`${t.sourceLoanId} IS NOT NULL AND ${t.status} <> 'CANCELLED'`),
    index('gold_purchases_status_idx').on(t.branchId, t.status),
  ],
);

/**
 * An EMI schedule version of a loan (track E). Version 1 at booking (principal = the loan principal); later versions
 * only grow (consecutive). Append-only; the instalments of a version add up to its principal (deferred trigger).
 */
export const emiSchedules = pgTable(
  'emi_schedules',
  {
    loanId: uuid('loan_id').notNull().references(() => loans.id),
    version: integer('version').notNull(),
    principalPaise: money('principal_paise').notNull(),
    tenureMonths: integer('tenure_months').notNull(),
    /** The EMI scheme config used (the loan's pinned scheme version's), kept so the schedule is rebuildable. */
    terms: jsonb('terms').notNull(),
    reason: text('reason').notNull(),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    /** Trigger-owned: instalments are added only in the transaction that created their version. */
    createdTxid: txid('created_txid'),
  },
  (t) => [
    primaryKey({ columns: [t.loanId, t.version] }),
    check('emi_schedules_version', sql`${t.version} >= 1`),
    check('emi_schedules_principal', sql`${t.principalPaise} > 0`),
    check('emi_schedules_tenure', sql`${t.tenureMonths} BETWEEN 1 AND 360`),
    check('emi_schedules_reason', sql`length(trim(${t.reason})) > 0`),
  ],
);

/** One instalment of a schedule version (append-only). EMI = principal + interest; Σ principal = the version's principal. */
export const emiInstalments = pgTable(
  'emi_instalments',
  {
    loanId: uuid('loan_id').notNull(),
    scheduleVersion: integer('schedule_version').notNull(),
    no: integer('no').notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    principalPaise: money('principal_paise').notNull(),
    interestPaise: money('interest_paise').notNull(),
    emiPaise: money('emi_paise').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.loanId, t.scheduleVersion, t.no] }),
    foreignKey({ columns: [t.loanId, t.scheduleVersion], foreignColumns: [emiSchedules.loanId, emiSchedules.version], name: 'emi_instalments_schedule_fk' }),
    check('emi_instalments_no', sql`${t.no} >= 1`),
    check('emi_instalments_money', sql`${t.principalPaise} >= 0 AND ${t.interestPaise} >= 0 AND ${t.emiPaise} > 0`),
    check('emi_instalments_emi', sql`${t.emiPaise} = ${t.principalPaise} + ${t.interestPaise}`),
    index('emi_instalments_due_idx').on(t.dueDate),
  ],
);

/**
 * The vehicle of a bike / car loan (spec §1 decision; track E). Recorded with the EMI_LOAN request; loan_id is set once
 * at booking. One vehicle per request and per loan; a registration number once among vehicles whose loan is not closed
 * (trigger vehicles_reg_no_once, under an advisory lock per number). Every change other than the loan link comes with
 * a vehicle_events row in the same transaction (trigger vehicles_guard). Never deleted.
 */
export const vehicles = pgTable(
  'vehicles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id').unique().references(() => requests.id),
    loanId: uuid('loan_id').unique().references(() => loans.id),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    /** normaliseRegNo: TN38AB1234. */
    regNo: text('reg_no').notNull(),
    make: text('make').notNull(),
    model: text('model').notNull(),
    year: integer('year').notNull(),
    chassisNo: text('chassis_no').notNull(),
    engineNo: text('engine_no').notNull(),
    hypothecationNoted: boolean('hypothecation_noted').notNull(),
    insuranceExpiry: date('insurance_expiry', { mode: 'string' }),
    status: vehicleStatusEnum('status').notNull().default('WITH_CUSTOMER'),
    location: text('location'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    check('vehicles_reg_no', sql`${t.regNo} ~ '^[A-Z0-9]{6,12}$'`),
    check('vehicles_chassis_no', sql`${t.chassisNo} ~ '^[A-Z0-9]{6,25}$'`),
    check('vehicles_engine_no', sql`${t.engineNo} ~ '^[A-Z0-9]{5,25}$'`),
    check('vehicles_year', sql`${t.year} BETWEEN 1950 AND 2100`),
    check('vehicles_text', sql`length(trim(${t.make})) > 0 AND length(trim(${t.model})) > 0`),
    check('vehicles_linked', sql`${t.requestId} IS NOT NULL OR ${t.loanId} IS NOT NULL`),
    index('vehicles_reg_no_idx').on(t.regNo),
  ],
);

/** Vehicle history (append-only): recorded, details changed, status changed (audited), hypothecation noted. */
export const vehicleEvents = pgTable(
  'vehicle_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vehicleId: uuid('vehicle_id').notNull().references(() => vehicles.id),
    kind: vehicleEventKindEnum('kind').notNull(),
    statusBefore: vehicleStatusEnum('status_before'),
    statusAfter: vehicleStatusEnum('status_after'),
    /** The fields changed (masked; no personal data). */
    details: jsonb('details').notNull().default({}),
    note: text('note'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    createdTxid: txid('created_txid'),
  },
  (t) => [
    check('vehicle_events_status', sql`(${t.kind} = 'STATUS_CHANGED') = (${t.statusAfter} IS NOT NULL AND ${t.statusBefore} IS NOT NULL)`),
    check('vehicle_events_status_note', sql`${t.kind} <> 'STATUS_CHANGED' OR length(trim(coalesce(${t.note}, ''))) > 0`),
    index('vehicle_events_vehicle_idx').on(t.vehicleId),
  ],
);

/** An auto-approval policy (PDF §12; track F): code + type, never changed or deleted. Its rules live in versions. */
export const policies = pgTable(
  'policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    type: policyTypeEnum('type').notNull(),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [check('policies_code', sql`${t.code} ~ '^[A-Z][A-Z0-9_]{1,39}$'`)],
);

/**
 * Policy versions (append-only). The highest version is current; a change or a pause is a new version (MD only — the
 * trigger checks the creator holds the MD role), with a reason. conditions = policyConditionsSchema of the policy's type.
 */
export const policyVersions = pgTable(
  'policy_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    policyId: uuid('policy_id').notNull().references(() => policies.id),
    version: integer('version').notNull(),
    status: policyStatusEnum('status').notNull(),
    conditions: jsonb('conditions').notNull(),
    reason: text('reason').notNull(),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('policy_versions_key').on(t.policyId, t.version),
    check('policy_versions_version', sql`${t.version} >= 1`),
    check('policy_versions_reason', sql`length(trim(${t.reason})) >= 3`),
  ],
);

/**
 * The 3b document outbox (plan §2; I6): written inside the business transaction, so a receipt / slip / addendum / consent
 * form / purchase slip / foreclosure quote is never lost; the worker job documents-generate renders and stores it
 * (retries with backoff; documents.generationFailed for Accounts after repeated failures). Never deleted.
 */
export const documentJobs = pgTable(
  'document_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The document type to generate (one of STAGE3B_GENERATED_DOCUMENT_TYPES or PURCHASE_CONSENT). */
    kind: documentTypeEnum('kind').notNull(),
    /** What it is generated for: 'payment', 'loan_event', 'gold_purchase', 'loan' … */
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    loanId: uuid('loan_id').references(() => loans.id),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: ts('next_attempt_at').notNull().defaultNow(),
    lastFailedAt: ts('last_failed_at'),
    /** The log reference of the last failure (never the error: it may carry personal data). */
    lastFailureRef: text('last_failure_ref'),
    doneAt: ts('done_at'),
    /** The generated documents row. */
    documentId: uuid('document_id').references(() => documents.id),
  },
  (t) => [
    uniqueIndex('document_jobs_source_once').on(t.kind, t.sourceType, t.sourceId),
    check('document_jobs_attempts', sql`${t.attempts} >= 0`),
    check('document_jobs_source_type', sql`${t.sourceType} ~ '^[a-z][a-z_]{1,39}$'`),
    check('document_jobs_done', sql`${t.doneAt} IS NULL OR ${t.documentId} IS NOT NULL`),
    index('document_jobs_pending_idx').on(t.nextAttemptAt).where(sql`${t.doneAt} IS NULL`),
  ],
);
