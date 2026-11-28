import { sql } from 'drizzle-orm';
import {
  check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import { IMPORT_BATCH_STATUSES, IMPORT_ISSUE_SEVERITIES, IMPORT_ROW_KINDS } from '@mmgc/domain';
import { staff } from './org';

export const importBatchStatusEnum = pgEnum('import_batch_status', IMPORT_BATCH_STATUSES);
export const importIssueSeverityEnum = pgEnum('import_issue_severity', IMPORT_ISSUE_SEVERITIES);
export const importRowKindEnum = pgEnum('import_row_kind', IMPORT_ROW_KINDS);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** One uploaded .xlsx/.csv. The file itself lives in S3 (imports/ prefix, encrypted); never in git. */
export const importBatches = pgTable(
  'import_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fileName: text('file_name').notNull(),
    /** sha256 hex of the uploaded bytes — a file can be imported (and committed) only once per database. */
    fileSha256: text('file_sha256').notNull().unique(),
    s3Key: text('s3_key').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    status: importBatchStatusEnum('status').notNull().default('DRAFT'),
    /** Detected sheets and header rows: [{ sheet, headerRow, headers[] , rowCount }]. */
    sheets: jsonb('sheets'),
    /** Confirmed column mapping: { [sheet]: { [header]: targetField | null } }. */
    mapping: jsonb('mapping'),
    mappingTemplateId: uuid('mapping_template_id').references(() => importMappingTemplates.id),
    /** Totals read from the sheet (counts, totals by type, per-customer subtotals); paise as strings. */
    totals: jsonb('totals'),
    /** Totals recomputed from the database after commit (post-commit check). */
    committedTotals: jsonb('committed_totals'),
    uploadedBy: uuid('uploaded_by').notNull().references(() => staff.id),
    uploadedAt: ts('uploaded_at').notNull().defaultNow(),
    checkedAt: ts('checked_at'),
    acceptedBy: uuid('accepted_by').references(() => staff.id),
    acceptedAt: ts('accepted_at'),
    committedBy: uuid('committed_by').references(() => staff.id),
    committedAt: ts('committed_at'),
    /** AI explanations of the issue groups (ExplainIssuesResult), kept so they are not asked for again. Null = none. */
    explanations: jsonb('explanations'),
    failure: text('failure'),
    /** Optimistic concurrency: bump on every status change. */
    version: integer('version').notNull().default(1),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    check('import_batches_sha256', sql`${t.fileSha256} ~ '^[0-9a-f]{64}$'`),
    check('import_batches_size', sql`${t.sizeBytes} > 0 AND ${t.sizeBytes} <= 20971520`),
    check('import_batches_accepted', sql`${t.status} NOT IN ('ACCEPTED', 'COMMITTED') OR (${t.acceptedBy} IS NOT NULL AND ${t.acceptedAt} IS NOT NULL)`),
    check('import_batches_committed', sql`(${t.status} = 'COMMITTED') = (${t.committedAt} IS NOT NULL)`),
    check('import_batches_committed_by', sql`(${t.committedBy} IS NULL) = (${t.committedAt} IS NULL)`),
  ],
);

/** Every sheet row of a batch. Sensitive cells (Aadhaar, PAN, account) are stored encrypted, never in plain text. */
export const importRows = pgTable(
  'import_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batchId: uuid('batch_id').notNull().references(() => importBatches.id, { onDelete: 'cascade' }),
    sheet: text('sheet').notNull(),
    /** 1-based row number as shown in Excel. */
    rowNumber: integer('row_number').notNull(),
    kind: importRowKindEnum('kind').notNull().default('DATA'),
    raw: jsonb('raw').notNull(),
    normalised: jsonb('normalised'),
    cid: text('cid'),
    subHead: text('sub_head'),
  },
  (t) => [
    uniqueIndex('import_rows_position_idx').on(t.batchId, t.sheet, t.rowNumber),
    check('import_rows_row_number', sql`${t.rowNumber} >= 1`),
  ],
);

export const importIssues = pgTable(
  'import_issues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batchId: uuid('batch_id').notNull().references(() => importBatches.id, { onDelete: 'cascade' }),
    rowId: uuid('row_id').references(() => importRows.id, { onDelete: 'cascade' }),
    severity: importIssueSeverityEnum('severity').notNull(),
    /** Stable machine code, e.g. MISSING_CID, DUPLICATE_LOAN_NUMBER, SUBTOTAL_MISMATCH. */
    code: text('code').notNull(),
    sheet: text('sheet'),
    rowNumber: integer('row_number'),
    column: text('column'),
    message: text('message').notNull(),
    /** Suggested fixes (alias candidates, AI explanation) — never applied without a person choosing. */
    suggestion: jsonb('suggestion'),
    /** What the person chose, e.g. { action: 'MAP_ALIAS', staffId } or { action: 'IGNORE_ROW' }. */
    resolution: jsonb('resolution'),
    resolvedBy: uuid('resolved_by').references(() => staff.id),
    resolvedAt: ts('resolved_at'),
  },
  (t) => [
    index('import_issues_batch_idx').on(t.batchId, t.severity),
    check('import_issues_resolved', sql`(${t.resolution} IS NULL) = (${t.resolvedBy} IS NULL) AND (${t.resolvedBy} IS NULL) = (${t.resolvedAt} IS NULL)`),
  ],
);

export const importMappingTemplates = pgTable('import_mapping_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  /** sha256 of the sorted, normalised header list, to offer the template when the same layout comes back. */
  headersSignature: text('headers_signature').notNull(),
  mapping: jsonb('mapping').notNull(),
  createdBy: uuid('created_by').notNull().references(() => staff.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
});

/** Spellings of staff names in old sheets (DEEPAK -> DHEEPAK). */
export const staffAliases = pgTable(
  'staff_aliases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    alias: text('alias').notNull(),
    /** normaliseName(alias); one alias points at one staff member. */
    aliasNormalised: text('alias_normalised').notNull().unique(),
    staffId: uuid('staff_id').notNull().references(() => staff.id),
    importBatchId: uuid('import_batch_id').references(() => importBatches.id),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [check('staff_aliases_not_empty', sql`length(${t.aliasNormalised}) > 0`)],
);

