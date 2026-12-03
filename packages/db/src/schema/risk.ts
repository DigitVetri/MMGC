// Stage 6 · live gold value (PDF §9.1): revaluations (append-only), the outbox a gold-rate approval writes, and band tasks.
// Guards are appended by hand to the generated migration 0035_stage6_risk.sql.
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, customType, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { BAND_SUBJECT_KINDS, BAND_TASK_CLOSE_REASONS, REVALUATION_TRIGGERS } from '@mmgc/domain';
import { customers } from './customers';
import { goldRates } from './lending';
import { loans } from './loans';

export const revaluationTriggerEnum = pgEnum('revaluation_trigger', REVALUATION_TRIGGERS);
export const bandTaskCloseReasonEnum = pgEnum('band_task_close_reason', BAND_TASK_CLOSE_REASONS);
export const bandSubjectKindEnum = pgEnum('band_subject_kind', BAND_SUBJECT_KINDS);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => bigint(name, { mode: 'bigint' });
const xid8 = customType<{ data: string; driverData: string }>({ dataType: () => 'xid8' });
const txid = (name: string) => xid8(name).notNull().default(sql`pg_current_xact_id()`);

/** Written by decideGoldRate on APPROVE (same transaction); the revaluation job processes each row once. */
export const revaluationOutbox = pgTable(
  'revaluation_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    goldRateId: uuid('gold_rate_id').notNull().references(() => goldRates.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    processedAt: ts('processed_at'),
  },
  (t) => [index('revaluation_outbox_pending').on(t.createdAt).where(sql`${t.processedAt} IS NULL`)],
);

/**
 * One loan's value, owed and LTV at a moment (append-only). The rate set key names the approved rate versions used, so the
 * same rates on the same day and trigger never write twice. value_known false = no net weight (DV 6.005): no LTV, no band.
 */
export const loanRevaluations = pgTable(
  'loan_revaluations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    loanId: uuid('loan_id').notNull().references(() => loans.id),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    trigger: revaluationTriggerEnum('trigger').notNull(),
    rateSetKey: text('rate_set_key').notNull(),
    rateIds: jsonb('rate_ids').notNull(),
    valueKnown: boolean('value_known').notNull(),
    /** Market value (Σ net mg × approved rate per purity), before the selling deduction. */
    marketValuePaise: money('market_value_paise'),
    /** Value for LTV (after risk.ltvBasis' selling deduction). */
    valuePaise: money('value_paise'),
    owedPaise: money('owed_paise').notNull(),
    basis: jsonb('basis').notNull(),
    ltvBps: integer('ltv_bps'),
    customerLtvBps: integer('customer_ltv_bps'),
    /** The band of the subject the scope names (the loan or its customer); null while ltv.bands is unset or no LTV. */
    band: integer('band'),
    bands: jsonb('bands'),
    previousBand: integer('previous_band'),
    scope: text('scope'),
    createdAt: ts('created_at').notNull().defaultNow(),
    createdTxid: txid('created_txid'),
  },
  (t) => [
    uniqueIndex('loan_revaluations_once').on(t.loanId, t.rateSetKey, t.businessDate, t.trigger),
    index('loan_revaluations_latest').on(t.loanId, t.createdAt),
    index('loan_revaluations_customer').on(t.customerId, t.createdAt),
    check('loan_revaluations_amounts', sql`${t.owedPaise} >= 0 AND (${t.valuePaise} IS NULL OR ${t.valuePaise} >= 0) AND (${t.marketValuePaise} IS NULL OR ${t.marketValuePaise} >= 0)`),
    check('loan_revaluations_known', sql`${t.valueKnown} OR (${t.ltvBps} IS NULL AND ${t.valuePaise} IS NULL AND ${t.marketValuePaise} IS NULL)`),
    check('loan_revaluations_band_bands', sql`${t.band} IS NULL OR ${t.bands} IS NOT NULL`),
    check('loan_revaluations_band_range', sql`(${t.band} IS NULL OR ${t.band} BETWEEN 0 AND 4) AND (${t.previousBand} IS NULL OR ${t.previousBand} BETWEEN 0 AND 4)`),
  ],
);

/** A band task: one open per subject (the loan, or the customer per risk.ltvScope); closed once, with its reason. */
export const riskBandTasks = pgTable(
  'risk_band_tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subjectKind: bandSubjectKindEnum('subject_kind').notNull(),
    subjectId: uuid('subject_id').notNull(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    loanId: uuid('loan_id').references(() => loans.id),
    branchId: uuid('branch_id').notNull(),
    band: integer('band').notNull(),
    ltvBps: integer('ltv_bps').notNull(),
    revaluationId: uuid('revaluation_id').notNull().references(() => loanRevaluations.id),
    raisedAt: ts('raised_at').notNull().defaultNow(),
    lastRemindedAt: ts('last_reminded_at').notNull().defaultNow(),
    closedAt: ts('closed_at'),
    closeReason: bandTaskCloseReasonEnum('close_reason'),
    closedByRevaluationId: uuid('closed_by_revaluation_id').references(() => loanRevaluations.id),
    note: text('note'),
  },
  (t) => [
    uniqueIndex('risk_band_tasks_one_open').on(t.subjectKind, t.subjectId).where(sql`${t.closedAt} IS NULL`),
    index('risk_band_tasks_customer').on(t.customerId),
    check('risk_band_tasks_close', sql`(${t.closedAt} IS NULL) = (${t.closeReason} IS NULL)`),
    check('risk_band_tasks_subject', sql`(${t.subjectKind} = 'LOAN') = (${t.loanId} IS NOT NULL)`),
  ],
);
