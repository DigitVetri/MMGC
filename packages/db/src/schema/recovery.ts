// Stage 6 · E2 — recovery cases (PDF §10.1 step 8): one live case per loan; the process copied at opening (set once);
// steps append-only in that order; valuations append-only. Guards appended to the generated migration.
import { sql } from 'drizzle-orm';
import { bigint, check, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { NOTICE_DELIVERY_MODES, RECOVERY_SOURCES, RECOVERY_STATUSES, RECOVERY_STEP_KINDS, VALUER_KINDS } from '@mmgc/domain';
import { customers } from './customers';
import { loans } from './loans';
import { marginCalls } from './margin-calls';
import { branches, staff } from './org';

export const recoveryStatusEnum = pgEnum('recovery_status', RECOVERY_STATUSES);
export const recoverySourceEnum = pgEnum('recovery_source', RECOVERY_SOURCES);
export const recoveryStepKindEnum = pgEnum('recovery_step_kind', RECOVERY_STEP_KINDS);
export const noticeDeliveryEnum = pgEnum('notice_delivery', NOTICE_DELIVERY_MODES);
export const valuerKindEnum = pgEnum('valuer_kind', VALUER_KINDS);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const recoveryCases = pgTable(
  'recovery_cases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ref: text('ref').notNull().unique(),
    loanId: uuid('loan_id').notNull().references(() => loans.id),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    status: recoveryStatusEnum('status').notNull().default('OPEN'),
    source: recoverySourceEnum('source').notNull(),
    marginCallId: uuid('margin_call_id').references(() => marginCalls.id),
    /** The process (recovery.process), valuation rule and delivery modes when the case opened — never changed. */
    process: jsonb('process').notNull(),
    reason: text('reason').notNull(),
    openedBy: uuid('opened_by').notNull().references(() => staff.id),
    openedAt: ts('opened_at').notNull().defaultNow(),
    closedAt: ts('closed_at'),
    closeNote: text('close_note'),
  },
  (t) => [
    uniqueIndex('recovery_cases_one_live_per_loan').on(t.loanId).where(sql`${t.status} IN ('OPEN', 'PAUSED')`),
    index('recovery_cases_status').on(t.status),
    check('recovery_cases_closed', sql`(${t.status} IN ('OPEN', 'PAUSED')) = (${t.closedAt} IS NULL)`),
    check('recovery_cases_source', sql`(${t.source} = 'MARGIN_CALL') = (${t.marginCallId} IS NOT NULL)`),
  ],
);

export const recoverySteps = pgTable(
  'recovery_steps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    caseId: uuid('case_id').notNull().references(() => recoveryCases.id),
    seq: integer('seq').notNull(),
    kind: recoveryStepKindEnum('kind').notNull(),
    doneOn: date('done_on', { mode: 'string' }).notNull(),
    delivery: noticeDeliveryEnum('delivery'),
    /** Postal / courier reference, newspaper and edition, … */
    reference: text('reference'),
    note: text('note'),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    recordedAt: ts('recorded_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('recovery_steps_case_seq').on(t.caseId, t.seq), check('recovery_steps_seq', sql`${t.seq} >= 1`)],
);

export const recoveryValuations = pgTable(
  'recovery_valuations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    caseId: uuid('case_id').notNull().references(() => recoveryCases.id),
    valuerKind: valuerKindEnum('valuer_kind').notNull(),
    /** The appraiser (a staff member) or the independent valuer's name. */
    valuerStaffId: uuid('valuer_staff_id').references(() => staff.id),
    valuerName: text('valuer_name').notNull(),
    valuePaise: bigint('value_paise', { mode: 'bigint' }).notNull(),
    valuedOn: date('valued_on', { mode: 'string' }).notNull(),
    note: text('note'),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    recordedAt: ts('recorded_at').notNull().defaultNow(),
  },
  (t) => [
    index('recovery_valuations_case').on(t.caseId),
    check('recovery_valuations_value', sql`${t.valuePaise} > 0`),
    check('recovery_valuations_appraiser', sql`(${t.valuerKind} = 'APPRAISER') = (${t.valuerStaffId} IS NOT NULL)`),
  ],
);

/** 6.177: each MD's approval of a case's sale (one, or two different MDs, per recovery.saleApproval). Append-only. */
export const recoverySaleApprovals = pgTable(
  'recovery_sale_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    caseId: uuid('case_id').notNull().references(() => recoveryCases.id),
    mdStaffId: uuid('md_staff_id').notNull().references(() => staff.id),
    note: text('note'),
    approvedAt: ts('approved_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('recovery_sale_approvals_once').on(t.caseId, t.mdStaffId)],
);
