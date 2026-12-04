// Stage 11 · A — online payments (PDF §1, §3, §10.1 steps 3–4): payment links, gateway webhook events (stored once by
// the provider's event id, replay = no-op, unsigned = REJECTED and never processed) and the payments the gateway
// confirmed (one row per provider payment id; posted at most once through the 3b payment, by an Accounts person).
import { sql } from 'drizzle-orm';
import { bigint, check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { customers } from './customers';
import { loans } from './loans';
import { staff } from './org';
import { payments } from './servicing';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => bigint(name, { mode: 'bigint' });

export const paymentLinks = pgTable(
  'payment_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    loanId: uuid('loan_id').notNull().references(() => loans.id),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    amountPaise: money('amount_paise').notNull(),
    provider: text('provider').notNull(),
    providerLinkId: text('provider_link_id').notNull().unique(),
    shortUrl: text('short_url').notNull(),
    /** ACTIVE → PAID | CANCELLED | EXPIRED (once). */
    status: text('status').notNull().default('ACTIVE'),
    expiresAt: ts('expires_at').notNull(),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    cancelledBy: uuid('cancelled_by').references(() => staff.id),
    cancelReason: text('cancel_reason'),
    closedAt: ts('closed_at'),
  },
  (t) => [
    check('payment_links_status', sql`${t.status} IN ('ACTIVE', 'PAID', 'CANCELLED', 'EXPIRED')`),
    check('payment_links_amount', sql`${t.amountPaise} > 0`),
    check('payment_links_cancel', sql`(${t.status} = 'CANCELLED') = (${t.cancelledBy} IS NOT NULL AND ${t.cancelReason} IS NOT NULL)`),
    index('payment_links_loan').on(t.loanId),
  ],
);

/** One row per provider event id. Only ids, amounts and statuses are kept from the body — never the payer's details. */
export const gatewayEvents = pgTable(
  'gateway_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull(),
    providerEventId: text('provider_event_id').notNull(),
    event: text('event').notNull(),
    /** RECEIVED → PROCESSED | IGNORED | FAILED; REJECTED (bad signature) is final and never processed. */
    status: text('status').notNull(),
    providerPaymentId: text('provider_payment_id'),
    amountPaise: money('amount_paise'),
    facts: text('facts'),
    error: text('error'),
    receivedAt: ts('received_at').notNull().defaultNow(),
    processedAt: ts('processed_at'),
  },
  (t) => [
    check('gateway_events_status', sql`${t.status} IN ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED', 'REJECTED')`),
    // One stored event per provider id among the signed ones (a rejected forgery never blocks the real event).
    index('gateway_events_status_idx').on(t.status),
  ],
);

export const gatewayPayments = pgTable(
  'gateway_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull(),
    providerPaymentId: text('provider_payment_id').notNull().unique(),
    amountPaise: money('amount_paise').notNull(),
    method: text('method'),
    capturedAt: ts('captured_at').notNull(),
    linkId: uuid('link_id').references(() => paymentLinks.id),
    loanId: uuid('loan_id').references(() => loans.id),
    /** AWAITING_CHECK (a loan known; Accounts posts it) | UNMATCHED (no live loan; Accounts places it, another person posts) | POSTED;
     *  an UNMATCHED payment may instead be refunded: REFUNDING (a refund prepared / approved / sent) → REFUNDED. */
    status: text('status').notNull(),
    why: text('why'),
    placedBy: uuid('placed_by').references(() => staff.id),
    placeReason: text('place_reason'),
    paymentId: uuid('payment_id').unique().references(() => payments.id),
    postedBy: uuid('posted_by').references(() => staff.id),
    postedAt: ts('posted_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('gateway_payments_status', sql`${t.status} IN ('AWAITING_CHECK', 'UNMATCHED', 'POSTED', 'REFUNDING', 'REFUNDED')`),
    check('gateway_payments_amount', sql`${t.amountPaise} > 0`),
    check('gateway_payments_posted', sql`(${t.status} = 'POSTED') = (${t.paymentId} IS NOT NULL AND ${t.postedBy} IS NOT NULL)`),
    check('gateway_payments_two_people', sql`${t.placedBy} IS NULL OR ${t.postedBy} IS NULL OR ${t.placedBy} <> ${t.postedBy}`),
    index('gateway_payments_status').on(t.status),
  ],
);

/** Stage 11 · B — a refund of a gateway payment that is on no loan: prepared by one person, decided by another (the OH or
 *  an MD above onlinePayments.refunds.ohAbovePaise), sent to the gateway after approval, confirmed by its webhook. */
export const gatewayRefunds = pgTable(
  'gateway_refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    gatewayPaymentId: uuid('gateway_payment_id').notNull().references(() => gatewayPayments.id),
    amountPaise: money('amount_paise').notNull(),
    reason: text('reason').notNull(),
    /** PREPARED → REJECTED | APPROVED → SENT → DONE | FAILED. */
    status: text('status').notNull().default('PREPARED'),
    preparedBy: uuid('prepared_by').notNull().references(() => staff.id),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decisionNote: text('decision_note'),
    decidedAt: ts('decided_at'),
    providerRefundId: text('provider_refund_id').unique(),
    error: text('error'),
    createdAt: ts('created_at').notNull().defaultNow(),
    doneAt: ts('done_at'),
  },
  (t) => [
    check('gateway_refunds_status', sql`${t.status} IN ('PREPARED', 'REJECTED', 'APPROVED', 'SENT', 'DONE', 'FAILED')`),
    check('gateway_refunds_amount', sql`${t.amountPaise} > 0`),
    check('gateway_refunds_two_people', sql`${t.decidedBy} IS NULL OR ${t.decidedBy} <> ${t.preparedBy}`),
    index('gateway_refunds_payment').on(t.gatewayPaymentId),
  ],
);

/** Stage 11 · B — a chargeback the gateway reported: recorded and sent to Accounts and the OH. */
export const gatewayDisputes = pgTable(
  'gateway_disputes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    providerDisputeId: text('provider_dispute_id').notNull().unique(),
    providerPaymentId: text('provider_payment_id').notNull(),
    gatewayPaymentId: uuid('gateway_payment_id').references(() => gatewayPayments.id),
    amountPaise: money('amount_paise').notNull(),
    reasonCode: text('reason_code'),
    /** The latest event: OPEN | UNDER_REVIEW | WON | LOST | CLOSED. */
    status: text('status').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [check('gateway_disputes_status', sql`${t.status} IN ('OPEN', 'UNDER_REVIEW', 'WON', 'LOST', 'CLOSED')`)],
);
