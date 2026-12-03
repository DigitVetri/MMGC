// Stage 6 · B — the collector's morning list (PDF §10.1 step 5): who collects from each customer (append-only history; all
// of a customer's loans together, DV 6.090) and the list built each morning. Guards appended to the generated migration.
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { LIST_REASONS } from '@mmgc/domain';
import { customers } from './customers';
import { staff } from './org';

export const listReasonEnum = pgEnum('collection_list_reason', LIST_REASONS);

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
