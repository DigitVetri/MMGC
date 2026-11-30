import { sql } from 'drizzle-orm';
import { boolean, check, integer, pgEnum, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { TEMPLATE_KINDS } from '@mmgc/domain';
import { customerLanguageEnum } from './customers';
import { staff } from './org';

export const templateKindEnum = pgEnum('template_kind', TEMPLATE_KINDS);

/**
 * Append-only, versioned PDF templates (MD-editable, templates.manage). The highest version per (kind, language) is
 * current; a loan records the agreement version it was booked with (loans.agreement_template_id). `is_draft` versions
 * render with a DRAFT watermark — the 3a migration seeds a clearly marked DRAFT agreement until MMGC's lawyer supplies text.
 */
export const documentTemplateVersions = pgTable(
  'document_template_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: templateKindEnum('kind').notNull(),
    language: customerLanguageEnum('language').notNull(),
    version: integer('version').notNull(),
    /** templateBodySchema: text with "## " headings and {{placeholder}} tokens. */
    body: text('body').notNull(),
    isDraft: boolean('is_draft').notNull(),
    note: text('note'),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    unique('document_template_versions_key').on(t.kind, t.language, t.version),
    check('document_template_versions_version', sql`${t.version} >= 1`),
    check('document_template_versions_body', sql`length(trim(${t.body})) > 0`),
  ],
);
