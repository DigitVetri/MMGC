// Stage 6 · D — reminders (PDF §10.1 steps 2–3): MD-approved message templates per kind × language, holidays, the stop
// list and the daily queue a collector sends from WhatsApp. Guards appended to the generated migration.
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { REMINDER_STATUSES, STOP_REASONS, MESSAGE_TEMPLATE_KINDS, TEMPLATE_STATUSES } from '@mmgc/domain';
import { customerLanguageEnum, customers } from './customers';
import { staff } from './org';

export const messageTemplateKindEnum = pgEnum('message_template_kind', MESSAGE_TEMPLATE_KINDS);
export const templateStatusEnum = pgEnum('message_template_status', TEMPLATE_STATUSES);
export const reminderStatusEnum = pgEnum('reminder_status', REMINDER_STATUSES);
export const stopReasonEnum = pgEnum('reminder_stop_reason', STOP_REASONS);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** A template version: the text never changes (a change is a new version); DRAFT → APPROVED (an MD) → WITHDRAWN. */
export const messageTemplates = pgTable(
  'message_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: messageTemplateKindEnum('kind').notNull(),
    language: customerLanguageEnum('language').notNull(),
    version: integer('version').notNull(),
    body: text('body').notNull(),
    status: templateStatusEnum('status').notNull().default('DRAFT'),
    /** null = DigitalVetri's draft (seeded). */
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    approvedBy: uuid('approved_by').references(() => staff.id),
    approvedAt: ts('approved_at'),
    withdrawnBy: uuid('withdrawn_by').references(() => staff.id),
    withdrawnAt: ts('withdrawn_at'),
  },
  (t) => [
    uniqueIndex('message_templates_version').on(t.kind, t.language, t.version),
    uniqueIndex('message_templates_one_approved').on(t.kind, t.language).where(sql`${t.status} = 'APPROVED'`),
    check('message_templates_body', sql`length(trim(${t.body})) > 0`),
    check('message_templates_approved', sql`${t.status} = 'DRAFT' OR (${t.approvedBy} IS NOT NULL AND ${t.approvedAt} IS NOT NULL) OR ${t.status} = 'WITHDRAWN'`),
  ],
);

/** DV 6.052: holidays (and Sundays) move a reminder to the working day before. */
export const holidays = pgTable('holidays', {
  date: date('date').primaryKey(),
  name: text('name').notNull(),
  createdBy: uuid('created_by').notNull().references(() => staff.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** DV 6.066 / 6.057: no reminders for this customer while the stop is on (opt-out: the collector calls instead). */
export const reminderStops = pgTable(
  'reminder_stops',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    reason: stopReasonEnum('reason').notNull(),
    note: text('note'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    liftedBy: uuid('lifted_by').references(() => staff.id),
    liftedAt: ts('lifted_at'),
  },
  (t) => [
    uniqueIndex('reminder_stops_one_open').on(t.customerId, t.reason).where(sql`${t.liftedAt} IS NULL`),
    check('reminder_stops_lifted', sql`(${t.liftedBy} IS NULL) = (${t.liftedAt} IS NULL)`),
  ],
);

/** One combined reminder per customer per day (DV 6.056); the amount and text are copied once (from loanDues). */
export const reminders = pgTable(
  'reminders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    businessDate: date('business_date').notNull(),
    kinds: text('kinds').array().notNull(),
    loanIds: jsonb('loan_ids').$type<string[]>().notNull(),
    amountPaise: bigint('amount_paise', { mode: 'bigint' }).notNull(),
    breakup: jsonb('breakup').$type<{ bucket: string; paise: string }[]>().notNull(),
    language: customerLanguageEnum('language').notNull(),
    templateId: uuid('template_id').references(() => messageTemplates.id),
    message: text('message'),
    /** Stage 11 · C: the template's field values (so the WhatsApp API can fill Meta's numbered variables in order). */
    templateValues: jsonb('template_values').$type<Record<string, string>>(),
    upiLink: text('upi_link'),
    /** DV 6.057: opted out of WhatsApp reminders (or no WhatsApp on the main number) — the collector calls. */
    callInstead: boolean('call_instead').notNull().default(false),
    collectorStaffId: uuid('collector_staff_id').references(() => staff.id),
    carriedFrom: date('carried_from'),
    status: reminderStatusEnum('status').notNull().default('QUEUED'),
    doneBy: uuid('done_by').references(() => staff.id),
    doneAt: ts('done_at'),
    skipReason: text('skip_reason'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('reminders_customer_day').on(t.customerId, t.businessDate),
    index('reminders_day').on(t.businessDate, t.status),
    check('reminders_message', sql`${t.callInstead} OR (${t.templateId} IS NOT NULL AND ${t.message} IS NOT NULL)`),
    check('reminders_skip', sql`(${t.status} = 'SKIPPED') = (${t.skipReason} IS NOT NULL)`),
  ],
);
