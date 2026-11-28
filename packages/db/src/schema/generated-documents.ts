import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { documents } from './documents';
import { appraisals } from './gold';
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
    generatedBy: uuid('generated_by').references(() => staff.id),
    generatedAt: timestamp('generated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check('generated_documents_hash', sql`${t.dataSha256} ~ '^[0-9a-f]{64}$'`),
    check('generated_documents_agreement_template', sql`${t.kind} <> 'LOAN_AGREEMENT' OR ${t.templateVersionId} IS NOT NULL`),
    check('generated_documents_slip_appraisal', sql`${t.kind} <> 'APPRAISAL_SLIP' OR ${t.appraisalId} IS NOT NULL`),
    check('generated_documents_receipt_payout', sql`${t.kind} <> 'PAYOUT_RECEIPT' OR ${t.payoutId} IS NOT NULL`),
    index('generated_documents_appraisal_idx').on(t.appraisalId),
  ],
);
