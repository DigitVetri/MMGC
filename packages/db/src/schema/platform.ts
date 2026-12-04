import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { branches, roleEnum, staff } from './org';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * D3: one row per (staff, idempotency key). A repeat of the same key returns the stored result instead of running again.
 * completed_at NULL = the first request is still running (or crashed after starting).
 */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    staffId: uuid('staff_id').notNull().references(() => staff.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    /** Action name, e.g. 'staff.create'. The same key used for another action is refused. */
    action: text('action').notNull(),
    /** The first result, passed through toAuditJson (so denylisted keys are masked). */
    result: jsonb('result'),
    /** sha256 of the stored (masked) result JSON — never of the unmasked result (that would let a PIN be guessed). */
    resultHash: text('result_hash'),
    /** Keyed hash of the submitted form fields (without the key): the same key with different values is refused. */
    payloadHash: text('payload_hash'),
    createdAt: ts('created_at').notNull().defaultNow(),
    completedAt: ts('completed_at'),
  },
  (t) => [
    primaryKey({ columns: [t.staffId, t.key] }),
    check('idempotency_keys_key', sql`${t.key} ~ '^[A-Za-z0-9_-]{16,64}$'`),
    check('idempotency_keys_completed', sql`(${t.completedAt} IS NULL) = (${t.resultHash} IS NULL)`),
    check('idempotency_keys_payload_hash', sql`${t.payloadHash} IS NULL OR ${t.payloadHash} ~ '^[0-9a-f]{64}$'`),
    index('idempotency_keys_created_idx').on(t.createdAt),
  ],
);

export const aiPurposeEnum = pgEnum('ai_purpose', ['DOCUMENT_EXTRACT', 'COLUMN_MAPPING', 'ISSUE_EXPLAIN', 'SCHEME_SUGGEST', 'PHOTO_MATCH', 'NOTE_STRUCTURE', 'BRIEF_WRITE', 'ASK_ROUTE']);
export const aiOutcomeEnum = pgEnum('ai_outcome', ['OK', 'ERROR', 'TIMEOUT', 'INVALID_OUTPUT']);

/** Append-only log of every AI call: purpose, model, tokens, outcome, latency. Never the prompt or the answer. */
export const aiCalls = pgTable(
  'ai_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    purpose: aiPurposeEnum('purpose').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    tokensIn: integer('tokens_in').notNull().default(0),
    tokensOut: integer('tokens_out').notNull().default(0),
    outcome: aiOutcomeEnum('outcome').notNull(),
    latencyMs: integer('latency_ms').notNull(),
    /** Error class/code only (e.g. 'rate_limit_error'), never a message that could echo input. */
    errorCode: text('error_code'),
    actorStaffId: uuid('actor_staff_id').references(() => staff.id),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('ai_calls_counts', sql`${t.tokensIn} >= 0 AND ${t.tokensOut} >= 0 AND ${t.latencyMs} >= 0`),
    index('ai_calls_created_idx').on(t.createdAt),
  ],
);

/**
 * "My actions" items raised by the system (document mismatch, expiry, @mention, overdue complaint, backup failure,
 * repeated locks). Addressed to one staff member or to a role (optionally within one branch).
 * kind is '<i18n namespace>.<key>' — the home page shows t(`${ns}.actionItems.${key}`, params).
 */
export const actionItems = pgTable(
  'action_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    assigneeStaffId: uuid('assignee_staff_id').references(() => staff.id),
    assigneeRole: roleEnum('assignee_role'),
    branchId: uuid('branch_id').references(() => branches.id),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    /** In-app path to open, e.g. '/customers/CID0187?tab=documents'. */
    href: text('href'),
    /** i18n params for the message. Non-secret values only. */
    params: jsonb('params').notNull().default({}),
    /** While open, one item per dedupe key (e.g. 'documents.expiry:<docId>'). */
    dedupeKey: text('dedupe_key'),
    dueAt: ts('due_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    doneAt: ts('done_at'),
    doneBy: uuid('done_by').references(() => staff.id),
  },
  (t) => [
    check('action_items_assignee', sql`${t.assigneeStaffId} IS NOT NULL OR ${t.assigneeRole} IS NOT NULL`),
    check('action_items_kind', sql`${t.kind} ~ '^[a-z0-9]+\\.[A-Za-z0-9_.]+$'`),
    check('action_items_href', sql`${t.href} IS NULL OR (${t.href} LIKE '/%' AND ${t.href} NOT LIKE '//%')`),
    uniqueIndex('action_items_open_dedupe').on(t.dedupeKey).where(sql`${t.doneAt} IS NULL AND ${t.dedupeKey} IS NOT NULL`),
    index('action_items_staff_open_idx').on(t.assigneeStaffId).where(sql`${t.doneAt} IS NULL`),
    index('action_items_role_open_idx').on(t.assigneeRole).where(sql`${t.doneAt} IS NULL`),
  ],
);

// Stage 10 · A — how the AI reader did, per field (no values): CONFIRMED (kept as read), CORRECTED (the person changed it),
// UNREAD (AI returned nothing or it was blanked for low confidence). A document type whose month runs over the corrected
// share in `ai.accuracy` pauses until an MD resumes it.
export const aiFieldOutcomes = pgTable(
  'ai_field_outcomes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    helper: text('helper').notNull(),
    docType: text('doc_type').notNull(),
    field: text('field').notNull(),
    outcome: text('outcome').notNull(),
    confidence: integer('confidence_pct').notNull(),
    staffId: uuid('staff_id').notNull().references(() => staff.id),
    entityId: uuid('entity_id').notNull(),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => [
    check('ai_field_outcomes_outcome', sql`${t.outcome} IN ('CONFIRMED', 'CORRECTED', 'UNREAD')`),
    check('ai_field_outcomes_pct', sql`${t.confidence} BETWEEN 0 AND 100`),
    index('ai_field_outcomes_type_at').on(t.docType, t.at),
  ],
);

export const aiTypePauses = pgTable(
  'ai_type_pauses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docType: text('doc_type').notNull(),
    month: text('month').notNull(),
    correctedPct: integer('corrected_pct').notNull(),
    pausedAt: ts('paused_at').notNull().defaultNow(),
    resumedBy: uuid('resumed_by').references(() => staff.id),
    resumedAt: ts('resumed_at'),
    resumeReason: text('resume_reason'),
  },
  (t) => [
    uniqueIndex('ai_type_pauses_one').on(t.docType, t.month),
    check('ai_type_pauses_resumed', sql`(${t.resumedBy} IS NULL) = (${t.resumedAt} IS NULL) AND (${t.resumedAt} IS NULL OR ${t.resumeReason} IS NOT NULL)`),
  ],
);

// Stage 10 · F — one morning brief a business day: the figures (from the data), the lines (checked against them).
export const morningBriefs = pgTable('morning_briefs', {
  id: uuid('id').primaryKey().defaultRandom(),
  businessDate: text('business_date').notNull().unique(),
  figures: jsonb('figures').$type<{ key: string; label: string; value: string }[]>().notNull(),
  lines: jsonb('lines').$type<string[]>().notNull(),
  dropped: integer('dropped').notNull().default(0),
  source: text('source').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

// Stage 10 · F — every question asked of Ask MMGC-360 (MDs can see all; each person their own).
export const askQuestions = pgTable('ask_questions', {
  id: uuid('id').primaryKey().defaultRandom(),
  staffId: uuid('staff_id').notNull().references(() => staff.id),
  question: text('question').notNull(),
  tool: text('tool'),
  args: jsonb('args').$type<Record<string, string>>(),
  rowCount: integer('row_count'),
  refused: text('refused'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [index('ask_questions_staff').on(t.staffId, t.createdAt)]);
