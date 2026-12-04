import { sql } from 'drizzle-orm';
import {
  check, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid, type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { CHECKLIST_STATUSES, DOCUMENT_CATEGORIES, DOCUMENT_SOURCES, DOCUMENT_TYPES, VERIFICATION_STATUSES } from '@mmgc/domain';
import { customers } from './customers';
import { loans } from './loans';
import { staff } from './org';

export const documentTypeEnum = pgEnum('document_type', DOCUMENT_TYPES);
export const documentCategoryEnum = pgEnum('document_category', DOCUMENT_CATEGORIES);
export const documentSourceEnum = pgEnum('document_source', DOCUMENT_SOURCES);
export const verificationStatusEnum = pgEnum('verification_status', VERIFICATION_STATUSES);
export const checklistStatusEnum = pgEnum('checklist_status', CHECKLIST_STATUSES);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * Customer documents. A new upload of the same type supersedes the old one (supersedes_id points back,
 * superseded_at is set on the old row); history is kept. Identity images live under the S3 vault/ prefix.
 */
export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    /** Null for customer-level documents; Stage 3+ links loan agreements etc. */
    loanId: uuid('loan_id').references(() => loans.id),
    type: documentTypeEnum('type').notNull(),
    category: documentCategoryEnum('category').notNull(),
    version: integer('version').notNull().default(1),
    supersedesId: uuid('supersedes_id').references((): AnyPgColumn => documents.id),
    supersededAt: ts('superseded_at'),
    s3Key: text('s3_key').notNull().unique(),
    sha256: text('sha256').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    originalName: text('original_name'),
    /** Fields read from the document: { [field]: value }. Full Aadhaar/PAN/account numbers never go here (vault only). */
    extracted: jsonb('extracted'),
    /** { [field]: 0..1 } for AI-read fields. */
    confidence: jsonb('confidence'),
    /** Stage 10 · A: sha256 of each value the AI read (never the value) — compared with what the person confirms. */
    aiValueHashes: jsonb('ai_value_hashes').$type<Record<string, string>>(),
    source: documentSourceEnum('source').notNull().default('MANUAL'),
    /** A person confirmed the extracted fields (required for AI-read fields). */
    fieldsConfirmedBy: uuid('fields_confirmed_by').references(() => staff.id),
    fieldsConfirmedAt: ts('fields_confirmed_at'),
    verificationStatus: verificationStatusEnum('verification_status').notNull().default('PENDING'),
    verifiedBy: uuid('verified_by').references(() => staff.id),
    verifiedAt: ts('verified_at'),
    rejectionReason: text('rejection_reason'),
    expiryDate: date('expiry_date', { mode: 'string' }),
    /** Set by the worker when the 30-day expiry alert was raised (so it is raised once). */
    expiryAlertedAt: ts('expiry_alerted_at'),
    uploadedBy: uuid('uploaded_by').notNull().references(() => staff.id),
    uploadedAt: ts('uploaded_at').notNull().defaultNow(),
  },
  (t) => [
    check('documents_sha256', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check('documents_size', sql`${t.sizeBytes} > 0`),
    check('documents_version', sql`${t.version} >= 1 AND (${t.version} = 1) = (${t.supersedesId} IS NULL)`),
    check('documents_verified', sql`(${t.verificationStatus} = 'PENDING') = (${t.verifiedBy} IS NULL AND ${t.verifiedAt} IS NULL)`),
    check('documents_rejected_reason', sql`(${t.verificationStatus} = 'REJECTED') = (${t.rejectionReason} IS NOT NULL)`),
    check('documents_confirmed', sql`(${t.fieldsConfirmedBy} IS NULL) = (${t.fieldsConfirmedAt} IS NULL)`),
    // One current document per customer and type, for the customer-level identity/financial types only (not OTHER,
    // not the Stage 3a loan/payout types — a customer has one of those per loan or payout). Listed positively so the
    // predicate never names an enum value added in the same migration transaction.
    uniqueIndex('documents_one_current').on(t.customerId, t.type)
      .where(sql`${t.supersededAt} IS NULL AND ${t.loanId} IS NULL
        AND ${t.type} IN ('AADHAAR', 'PAN', 'PASSBOOK', 'CHEQUE', 'PHOTO', 'VOTER_ID', 'DRIVING_LICENCE', 'PASSPORT')`),
    // Security review m5: one current generated document per loan and kind (generateLoanDocuments also locks per loan).
    uniqueIndex('documents_one_generated_per_loan').on(t.loanId, t.type)
      .where(sql`${t.supersededAt} IS NULL AND ${t.type} IN ('LOAN_AGREEMENT', 'APPRAISAL_SLIP', 'PAYOUT_RECEIPT')`),
    index('documents_customer_idx').on(t.customerId, t.type),
    index('documents_expiry_idx').on(t.expiryDate).where(sql`${t.expiryDate} IS NOT NULL AND ${t.supersededAt} IS NULL`),
  ],
);

/** "With us / with customer" per customer, request type and item (templates in settings `documents.checklists`). */
export const customerChecklistItems = pgTable(
  'customer_checklist_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    /** Template requestType, e.g. REGISTRATION, GOLD_LOAN. */
    requestType: text('request_type').notNull(),
    /** Template item code, e.g. AADHAAR, PAN, PHOTO. */
    itemCode: text('item_code').notNull(),
    /** For later per-loan checklists (Stage 3+); null in Stage 2. */
    loanId: uuid('loan_id').references(() => loans.id),
    status: checklistStatusEnum('status').notNull().default('NOT_MARKED'),
    note: text('note'),
    markedBy: uuid('marked_by').references(() => staff.id),
    markedAt: ts('marked_at'),
  },
  (t) => [
    unique('customer_checklist_items_key').on(t.customerId, t.requestType, t.itemCode, t.loanId).nullsNotDistinct(),
    check('customer_checklist_items_marked', sql`${t.status} = 'NOT_MARKED' OR (${t.markedBy} IS NOT NULL AND ${t.markedAt} IS NOT NULL)`),
  ],
);
