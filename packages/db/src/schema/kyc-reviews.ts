// Stage 8 · F — re-KYC reviews and deceased borrowers. Both append-only (a death is confirmed once by a second person).
import { sql } from 'drizzle-orm';
import { check, date, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { customers } from './customers';
import { staff } from './org';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** A customer's KYC risk level set (with a reason) or a re-KYC completed; the latest row gives the level and the next due date. */
export const customerKycReviews = pgTable(
  'customer_kyc_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    kind: text('kind').notNull(),
    riskLevel: text('risk_level').notNull(),
    /** When the KYC this row counts from was done (the re-KYC date, or the last one for a risk change). */
    kycDate: date('kyc_date', { mode: 'string' }).notNull(),
    nextDueDate: date('next_due_date', { mode: 'string' }).notNull(),
    note: text('note').notNull(),
    byStaff: uuid('by_staff').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('customer_kyc_reviews_kind', sql`${t.kind} IN ('RISK_SET', 'REKYC_DONE')`),
    check('customer_kyc_reviews_level', sql`${t.riskLevel} IN ('LOW', 'MEDIUM', 'HIGH')`),
    check('customer_kyc_reviews_note', sql`length(trim(${t.note})) >= 3`),
    check('customer_kyc_reviews_due', sql`${t.nextDueDate} > ${t.kycDate}`),
    index('customer_kyc_reviews_customer_idx').on(t.customerId, t.createdAt),
  ],
);

/** A borrower reported deceased by any staff member and confirmed by the OH (a different person). */
export const customerDeaths = pgTable(
  'customer_deaths',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    diedOn: date('died_on', { mode: 'string' }).notNull(),
    note: text('note').notNull(),
    reportedBy: uuid('reported_by').notNull().references(() => staff.id),
    confirmedBy: uuid('confirmed_by').references(() => staff.id),
    confirmedAt: ts('confirmed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('customer_deaths_customer_uq').on(t.customerId),
    check('customer_deaths_confirm', sql`(${t.confirmedBy} IS NULL) = (${t.confirmedAt} IS NULL) AND (${t.confirmedBy} IS NULL OR ${t.confirmedBy} <> ${t.reportedBy})`),
    check('customer_deaths_note', sql`length(trim(${t.note})) >= 3`),
  ],
);
