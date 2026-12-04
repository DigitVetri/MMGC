// Stage 11 · C — WhatsApp sending (PDF §4 "Customers never log in; they receive receipts, payment links, reminders and
// statements on WhatsApp"). A message is sent by the Cloud API only with an approved Meta template, inside the hours,
// under the daily cap, with consent and no stop; otherwise it stays with staff (wa.me). Statuses only move forward.
import { sql } from 'drizzle-orm';
import { boolean, check, index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { customerLanguageEnum, customers } from './customers';
import { staff } from './org';
import { reminders } from './reminders';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const whatsappMessages = pgTable(
  'whatsapp_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    /** REMINDER (Stage 6) or another registered kind. */
    kind: text('kind').notNull(),
    /** The Stage 6 template kind it uses (Meta template looked up by template kind + language). */
    templateKind: text('template_kind').notNull(),
    language: customerLanguageEnum('language').notNull(),
    reminderId: uuid('reminder_id').unique().references(() => reminders.id),
    body: text('body').notNull(),
    params: jsonb('params').$type<string[]>().notNull(),
    phone: text('phone'),
    /** QUEUED → SENT → DELIVERED → READ; FAILED; FALLBACK (staff send by wa.me); SKIPPED (stop / no WhatsApp / cap). */
    status: text('status').notNull().default('QUEUED'),
    reason: text('reason'),
    metaTemplate: text('meta_template'),
    providerMessageId: text('provider_message_id').unique(),
    createdAt: ts('created_at').notNull().defaultNow(),
    sentAt: ts('sent_at'),
    deliveredAt: ts('delivered_at'),
    readAt: ts('read_at'),
    failedAt: ts('failed_at'),
  },
  (t) => [
    check('whatsapp_messages_status', sql`${t.status} IN ('QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'FALLBACK', 'SKIPPED')`),
    check('whatsapp_messages_sent', sql`${t.status} NOT IN ('SENT', 'DELIVERED', 'READ') OR ${t.providerMessageId} IS NOT NULL`),
    index('whatsapp_messages_status_idx').on(t.status, t.createdAt),
    index('whatsapp_messages_customer').on(t.customerId),
  ],
);

/** Append-only consent history; the latest row is the customer's choice. */
export const whatsappConsents = pgTable(
  'whatsapp_consents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    given: boolean('given').notNull(),
    /** COUNTER (staff record it) | REPLY (customer replied YES) | STOP (customer sent STOP). */
    source: text('source').notNull(),
    note: text('note'),
    recordedBy: uuid('recorded_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('whatsapp_consents_source', sql`${t.source} IN ('COUNTER', 'REPLY', 'STOP')`),
    check('whatsapp_consents_staff', sql`${t.source} <> 'COUNTER' OR ${t.recordedBy} IS NOT NULL`),
    index('whatsapp_consents_customer').on(t.customerId, t.createdAt),
  ],
);

/** The Meta template for an MD-approved Stage 6 template kind + language; its status comes from Meta (hourly sync). */
export const whatsappMetaTemplates = pgTable(
  'whatsapp_meta_templates',
  {
    templateKind: text('template_kind').notNull(),
    language: customerLanguageEnum('language').notNull(),
    metaName: text('meta_name').notNull(),
    /** PENDING | APPROVED | REJECTED | PAUSED | DISABLED | UNKNOWN (not found at Meta). */
    metaStatus: text('meta_status').notNull().default('PENDING'),
    updatedBy: uuid('updated_by').references(() => staff.id),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    syncedAt: ts('synced_at'),
  },
  (t) => [primaryKey({ columns: [t.templateKind, t.language] }), check('whatsapp_meta_name', sql`${t.metaName} ~ '^[a-z0-9_]+$' AND length(${t.metaName}) <= 512`)],
);

/**
 * Stage 11 · D — messages customers send to MMGC's WhatsApp number (stored once per provider message id). The sender's
 * phone is matched to one customer (none / several → unlinked); the message goes to a team's inbox (whatsapp.routing);
 * a photo / PDF is fetched by the worker and Operations files it as the customer's document (AI only suggests).
 */
export const whatsappInbound = pgTable(
  'whatsapp_inbound',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    providerMessageId: text('provider_message_id').notNull().unique(),
    fromPhone: text('from_phone').notNull(),
    customerId: uuid('customer_id').references(() => customers.id),
    /** TEXT | IMAGE | DOCUMENT | AUDIO | OTHER */
    type: text('type').notNull(),
    text: text('text'),
    mediaId: text('media_id'),
    mediaMime: text('media_mime'),
    /** Set once the worker stored the media (S3 key). */
    mediaKey: text('media_key'),
    mediaError: text('media_error'),
    /** PAYMENTS | DOCUMENTS | COMPLAINTS | GENERAL */
    team: text('team').notNull(),
    assigneeRole: text('assignee_role').notNull(),
    complaintWords: boolean('complaint_words').notNull().default(false),
    /** NEW → DONE (handled) | FILED (its document filed). */
    status: text('status').notNull().default('NEW'),
    documentId: uuid('document_id'),
    handledBy: uuid('handled_by').references(() => staff.id),
    handledAt: ts('handled_at'),
    receivedAt: ts('received_at').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('whatsapp_inbound_type', sql`${t.type} IN ('TEXT', 'IMAGE', 'DOCUMENT', 'AUDIO', 'OTHER')`),
    check('whatsapp_inbound_status', sql`${t.status} IN ('NEW', 'DONE', 'FILED')`),
    check('whatsapp_inbound_team', sql`${t.team} IN ('PAYMENTS', 'DOCUMENTS', 'COMPLAINTS', 'GENERAL')`),
    check('whatsapp_inbound_filed', sql`(${t.status} = 'FILED') = (${t.documentId} IS NOT NULL)`),
    index('whatsapp_inbound_status_idx').on(t.status, t.team),
    index('whatsapp_inbound_phone').on(t.fromPhone, t.receivedAt),
  ],
);

/** Stage 11 · D — staff replies inside the 24-hour window (free text by Operations / Collection only). */
export const whatsappReplies = pgTable('whatsapp_replies', {
  id: uuid('id').primaryKey().defaultRandom(),
  inboundId: uuid('inbound_id').notNull().references(() => whatsappInbound.id),
  text: text('text').notNull(),
  providerMessageId: text('provider_message_id').unique(),
  sentBy: uuid('sent_by').notNull().references(() => staff.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});
