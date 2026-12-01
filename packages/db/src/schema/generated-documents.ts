import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { documents } from './documents';
import { appraisals } from './gold';
import { loans } from './loans';
import { staff } from './org';
import { payouts } from './payouts';
import { documentTemplateVersions, templateKindEnum } from './templates';

/**
 * Links a generated PDF (a Stage 2 documents row: type LOAN_AGREEMENT / APPRAISAL_SLIP / PAYOUT_RECEIPT, loan_id set,
 * category per DOCUMENT_TYPE_CATEGORY) to what produced it. Append-only (DB guard). The loan is documents.loan_id.
 */
export const generatedDocuments = pgTable(
  'generated_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id').notNull().unique().references(() => documents.id),
    kind: templateKindEnum('kind').notNull(),
    /** Required for LOAN_AGREEMENT: the template version rendered. */
    templateVersionId: uuid('template_version_id').references(() => documentTemplateVersions.id),
    /** Rendered with the DRAFT watermark. */
    isDraft: boolean('is_draft').notNull(),
    appraisalId: uuid('appraisal_id').references(() => appraisals.id),
    payoutId: uuid('payout_id').references(() => payouts.id),
    /** sha256 of the canonical JSON of the render input (re-render reproduces the same data). */
    dataSha256: text('data_sha256').notNull(),
    /**
     * Stage 3b: what a servicing / purchase document was generated for (document_jobs source), e.g. 'payment' + id.
     * A loan has many of these documents, so each is unique per (kind, source) instead of "one current per loan".
     */
    sourceType: text('source_type'),
    sourceId: uuid('source_id'),
    generatedBy: uuid('generated_by').references(() => staff.id),
    generatedAt: timestamp('generated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check('generated_documents_hash', sql`${t.dataSha256} ~ '^[0-9a-f]{64}$'`),
    check('generated_documents_agreement_template', sql`${t.kind} <> 'LOAN_AGREEMENT' OR ${t.templateVersionId} IS NOT NULL`),
    check('generated_documents_slip_appraisal', sql`${t.kind} <> 'APPRAISAL_SLIP' OR ${t.appraisalId} IS NOT NULL`),
    check('generated_documents_receipt_payout', sql`${t.kind} <> 'PAYOUT_RECEIPT' OR ${t.payoutId} IS NOT NULL`),
    index('generated_documents_appraisal_idx').on(t.appraisalId),
    check('generated_documents_source', sql`(${t.sourceType} IS NULL) = (${t.sourceId} IS NULL)`),
    uniqueIndex('generated_documents_one_per_source').on(t.kind, t.sourceType, t.sourceId).where(sql`${t.sourceId} IS NOT NULL`),
  ],
);

/**
 * D-7 (Stage 3a integration): the outbox row for a booked loan's documents (agreement, appraisal slip, receipt),
 * written in the booking transaction so generation can never be lost. The web runs generateLoanDocuments right after
 * the commit (best effort); the worker's loan-documents job retries every row without done_at, with backoff, and
 * after repeated failures raises a My-actions item for Accounts. generateLoanDocuments sets done_at. Never deleted.
 */
export const loanDocumentJobs = pgTable(
  'loan_document_jobs',
  {
    loanId: uuid('loan_id').primaryKey().references(() => loans.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    /** Failed generation attempts so far. */
    attempts: integer('attempts').notNull().default(0),
    /** The worker leaves the row until then (backoff after a failure). */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    lastFailedAt: timestamp('last_failed_at', { withTimezone: true, mode: 'date' }),
    /** The log reference of the last failure (the error itself is never stored: it may carry personal data). */
    lastFailureRef: text('last_failure_ref'),
    doneAt: timestamp('done_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    check('loan_document_jobs_attempts', sql`${t.attempts} >= 0`),
    index('loan_document_jobs_pending_idx').on(t.nextAttemptAt).where(sql`${t.doneAt} IS NULL`),
  ],
);
