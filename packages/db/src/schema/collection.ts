// Stage 6 · B — the collector's morning list (PDF §10.1 step 5): who collects from each customer (append-only history; all
// of a customer's loans together, DV 6.090) and the list built each morning. Guards appended to the generated migration.
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, doublePrecision, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { FOLLOW_UP_CHANNELS, LIST_REASONS, PROMISE_STATUSES } from '@mmgc/domain';
import { complaints } from './customers';
import { customers } from './customers';
import { staff } from './org';

export const listReasonEnum = pgEnum('collection_list_reason', LIST_REASONS);
export const followUpChannelEnum = pgEnum('follow_up_channel', FOLLOW_UP_CHANNELS);
export const promiseStatusEnum = pgEnum('promise_status', PROMISE_STATUSES);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => bigint(name, { mode: 'bigint' });

/** Append-only: the latest row per customer is the current collector (null = the pool). */
export const collectionAssignments = pgTable(
  'collection_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    collectorStaffId: uuid('collector_staff_id').references(() => staff.id),
    assignedBy: uuid('assigned_by').notNull().references(() => staff.id),
    reason: text('reason'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('collection_assignments_customer').on(t.customerId, t.createdAt)],
);

/** One row per business date once the morning list is built (the build runs once a day). */
export const collectionListRuns = pgTable('collection_list_runs', {
  businessDate: date('business_date').primaryKey(),
  builtAt: ts('built_at').notNull().defaultNow(),
  itemCount: integer('item_count').notNull(),
});

/**
 * A customer on a business date's list — one list per customer per day: their collector's, or the pool (collector null:
 * no collector, or over the collector's cap). Written only by the build; done once (by C's follow-up log).
 */
export const collectionListItems = pgTable(
  'collection_list_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessDate: date('business_date').notNull(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    collectorStaffId: uuid('collector_staff_id').references(() => staff.id),
    /** The customer's collector when the item went to the pool because of the cap (null otherwise). */
    overflowFromStaffId: uuid('overflow_from_staff_id').references(() => staff.id),
    branchId: uuid('branch_id').notNull(),
    loanIds: jsonb('loan_ids').$type<string[]>().notNull(),
    reason: listReasonEnum('reason').notNull(),
    carried: boolean('carried').notNull().default(false),
    duePaise: money('due_paise').notNull(),
    daysOverdue: integer('days_overdue').notNull(),
    ltvBps: integer('ltv_bps'),
    band: integer('band'),
    scoreBps: integer('score_bps').notNull(),
    scoreParts: jsonb('score_parts').notNull(),
    rank: integer('rank').notNull(),
    /** C (DV 6.098): a home visit is due (unanswered calls or days since the last contact). */
    visitDue: boolean('visit_due').notNull().default(false),
    doneAt: ts('done_at'),
    doneBy: uuid('done_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('collection_list_items_day_customer').on(t.businessDate, t.customerId),
    index('collection_list_items_collector').on(t.businessDate, t.collectorStaffId, t.rank),
    check('collection_list_items_amounts', sql`${t.duePaise} >= 0 AND ${t.daysOverdue} >= 0 AND ${t.scoreBps} BETWEEN 0 AND 10000 AND ${t.rank} >= 1`),
    check('collection_list_items_done', sql`(${t.doneAt} IS NULL) = (${t.doneBy} IS NULL)`),
  ],
);

/**
 * C — the call / visit log (append-only, DV 6.109: corrections are a new note). Same business day only (DV 6.108).
 * outcome is a built-in code or one an MD added (collection.outcomes, snapshot in the service).
 */
export const followUps = pgTable(
  'follow_ups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    loanIds: jsonb('loan_ids').$type<string[]>().notNull(),
    channel: followUpChannelEnum('channel').notNull(),
    outcome: text('outcome').notNull(),
    note: text('note'),
    nextFollowUpAt: ts('next_follow_up_at'),
    /** DV 6.106: the phone's location for a visit. */
    geoLat: doublePrecision('geo_lat'),
    geoLng: doublePrecision('geo_lng'),
    geoAccuracyM: integer('geo_accuracy_m'),
    deviceAt: ts('device_at'),
    staffId: uuid('staff_id').notNull().references(() => staff.id),
    businessDate: date('business_date').notNull(),
    complaintId: uuid('complaint_id').references(() => complaints.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('follow_ups_customer').on(t.customerId, t.createdAt),
    check('follow_ups_outcome', sql`${t.outcome} ~ '^[A-Z][A-Z0-9_]{1,29}$'`),
    check('follow_ups_geo', sql`(${t.geoLat} IS NULL) = (${t.geoLng} IS NULL)`),
  ],
);

/** C — a promise to pay (DV 6.120–6.127): never edited; OPEN → KEPT or BROKEN once. */
export const promises = pgTable(
  'promises',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    loanIds: jsonb('loan_ids').$type<string[]>().notNull(),
    amountPaise: money('amount_paise').notNull(),
    dueAt: ts('due_at').notNull(),
    followUpId: uuid('follow_up_id').notNull().unique().references(() => followUps.id),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    status: promiseStatusEnum('status').notNull().default('OPEN'),
    settledAt: ts('settled_at'),
    paidPaise: money('paid_paise'),
  },
  (t) => [
    index('promises_open').on(t.dueAt).where(sql`${t.status} = 'OPEN'`),
    index('promises_customer').on(t.customerId, t.createdAt),
    check('promises_amount', sql`${t.amountPaise} > 0`),
    check('promises_settled', sql`(${t.status} = 'OPEN') = (${t.settledAt} IS NULL) AND (${t.settledAt} IS NULL) = (${t.paidPaise} IS NULL)`),
  ],
);

/** F — a collector's monthly target (incentive money is Stage 9). Append-only: the latest row per (collector, month) counts. */
export const collectionTargets = pgTable(
  'collection_targets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    collectorStaffId: uuid('collector_staff_id').notNull().references(() => staff.id),
    month: text('month').notNull(),
    amountPaise: money('amount_paise').notNull(),
    setBy: uuid('set_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('collection_targets_lookup').on(t.collectorStaffId, t.month, t.createdAt),
    check('collection_targets_month', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('collection_targets_amount', sql`${t.amountPaise} >= 0`),
  ],
);
