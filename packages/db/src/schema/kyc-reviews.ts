// Stage 8 · F — re-KYC reviews and deceased borrowers. Both append-only (a death is confirmed once by a second person).
import { sql } from 'drizzle-orm';
import { check, date, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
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

// Stage 10 · B — Compliance clears a customer's document mismatches with a reason; remembered for exactly these mismatches on
// exactly these documents (a new document or a changed mismatch brings it back).
export const kycMismatchClearances = pgTable(
  'kyc_mismatch_clearances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    fingerprint: text('fingerprint').notNull(),
    codes: jsonb('codes').$type<string[]>().notNull(),
    reason: text('reason').notNull(),
    clearedBy: uuid('cleared_by').notNull().references(() => staff.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('kyc_mismatch_clearances_one').on(t.customerId, t.fingerprint)],
);

// Stage 10 · B — risk signals: one row per finding (fingerprint unique, so a nightly scan never repeats one); routed to a
// role; dismissed once, with a reason.
export const riskSignals = pgTable(
  'risk_signals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    routeRole: text('route_role').notNull(),
    customerId: uuid('customer_id').references(() => customers.id),
    fingerprint: text('fingerprint').notNull().unique(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull().default('OPEN'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    dismissedBy: uuid('dismissed_by').references(() => staff.id),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true, mode: 'date' }),
    dismissReason: text('dismiss_reason'),
  },
  (t) => [
    check('risk_signals_status', sql`${t.status} IN ('OPEN', 'DISMISSED')`),
    check('risk_signals_dismissed', sql`(${t.status} = 'DISMISSED') = (${t.dismissedAt} IS NOT NULL) AND (${t.dismissedAt} IS NULL OR (${t.dismissedBy} IS NOT NULL AND ${t.dismissReason} IS NOT NULL))`),
    index('risk_signals_open').on(t.status, t.routeRole),
  ],
);
