// Stage 6 · E1 — margin calls (PDF §10.1 step 7): one live call per loan, raised by the revaluation; the deadline moves only
// by extension rows (append-only). Guards appended to the generated migration.
import { sql } from 'drizzle-orm';
import { bigint, check, date, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { MARGIN_CALL_STATUSES } from '@mmgc/domain';
import { customers } from './customers';
import { loans } from './loans';
import { branches, staff } from './org';
import { loanRevaluations } from './risk';

export const marginCallStatusEnum = pgEnum('margin_call_status', MARGIN_CALL_STATUSES);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => bigint(name, { mode: 'bigint' });

export const marginCalls = pgTable(
  'margin_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ref: text('ref').notNull().unique(),
    loanId: uuid('loan_id').notNull().references(() => loans.id),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    status: marginCallStatusEnum('status').notNull(),
    raisedByRevaluationId: uuid('raised_by_revaluation_id').notNull().references(() => loanRevaluations.id),
    raisedAt: ts('raised_at').notNull().defaultNow(),
    /** The figures when raised (what the notice states). */
    ltvBps: integer('ltv_bps').notNull(),
    cureLtvBps: integer('cure_ltv_bps').notNull(),
    owedPaise: money('owed_paise').notNull(),
    valuePaise: money('value_paise').notNull(),
    paymentPaise: money('payment_paise').notNull(),
    goldMg: bigint('gold_mg', { mode: 'bigint' }),
    goldValuePaise: money('gold_value_paise').notNull(),
    noticeApprovedBy: uuid('notice_approved_by').references(() => staff.id),
    noticeApprovedAt: ts('notice_approved_at'),
    noticeSentBy: uuid('notice_sent_by').references(() => staff.id),
    noticeSentAt: ts('notice_sent_at'),
    /** Set when the notice is approved (or at once when notices are automatic); later only by an extension. */
    deadline: date('deadline', { mode: 'string' }),
    secondNotice: integer('second_notice').notNull().default(0),
    closedAt: ts('closed_at'),
    closedBy: uuid('closed_by').references(() => staff.id),
    closedByRevaluationId: uuid('closed_by_revaluation_id').references(() => loanRevaluations.id),
    closeNote: text('close_note'),
  },
  (t) => [
    uniqueIndex('margin_calls_one_live_per_loan').on(t.loanId).where(sql`${t.status} IN ('AWAITING_APPROVAL', 'OPEN')`),
    index('margin_calls_status').on(t.status, t.deadline),
    index('margin_calls_customer').on(t.customerId),
    check('margin_calls_live_open', sql`(${t.status} IN ('AWAITING_APPROVAL', 'OPEN')) = (${t.closedAt} IS NULL)`),
    check('margin_calls_open_deadline', sql`${t.status} <> 'OPEN' OR ${t.deadline} IS NOT NULL`),
    check('margin_calls_amounts', sql`${t.paymentPaise} >= 0 AND ${t.goldValuePaise} >= 0 AND ${t.owedPaise} >= 0 AND ${t.valuePaise} > 0`),
  ],
);

/** Append-only: each extension of a call's deadline (6.142–6.143), with who and why. */
export const marginCallExtensions = pgTable(
  'margin_call_extensions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    marginCallId: uuid('margin_call_id').notNull().references(() => marginCalls.id),
    fromDeadline: date('from_deadline', { mode: 'string' }).notNull(),
    toDeadline: date('to_deadline', { mode: 'string' }).notNull(),
    days: integer('days').notNull(),
    reason: text('reason').notNull(),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('margin_call_extensions_call').on(t.marginCallId),
    check('margin_call_extensions_days', sql`${t.days} >= 1 AND ${t.toDeadline} > ${t.fromDeadline}`),
  ],
);
