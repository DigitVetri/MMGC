import { sql } from 'drizzle-orm';
import {
  bigint, check, date, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { LOAN_EVENT_KINDS, LOAN_SOURCES, LOAN_STATUSES, OPENING_ANCHORS } from '@mmgc/domain';
import { customers } from './customers';
import { appraisals, goldLots } from './gold';
import { importBatches } from './imports';
import { goldRates, loanTypeEnum, schemeVersions, schemes } from './lending';
import { documentTemplateVersions } from './templates';
import { branches, concerns, staff } from './org';
import { takeovers } from './takeovers';

export const loanStatusEnum = pgEnum('loan_status', LOAN_STATUSES);
export const loanSourceEnum = pgEnum('loan_source', LOAN_SOURCES);
export const loanEventKindEnum = pgEnum('loan_event_kind', LOAN_EVENT_KINDS);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Minimal loan record for the import and Customer 360. Balances are derived from loan_events, never stored here. */
export const loans = pgTable(
  'loans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    concernId: uuid('concern_id').notNull().references(() => concerns.id),
    type: loanTypeEnum('type').notNull(),
    /** Loan number as MMGC writes it (GRC 5970, MAX578, BIKE-Bi013). Unique per concern. */
    subHead: text('sub_head').notNull(),
    /** S.No from the sheet, kept as written. */
    legacySno: text('legacy_sno'),
    status: loanStatusEnum('status').notNull().default('OPEN'),
    /** Original principal (paise). */
    principalPaise: bigint('principal_paise', { mode: 'bigint' }).notNull(),
    /** Rate in basis points per month (3% = 300). Null when the sheet does not say. */
    roiBpsPerMonth: integer('roi_bps_per_month'),
    loanDate: date('loan_date', { mode: 'string' }),
    billDate: date('bill_date', { mode: 'string' }),
    vehicleNo: text('vehicle_no'),
    vehicleName: text('vehicle_name'),
    followByStaffId: uuid('follow_by_staff_id').references(() => staff.id),
    supportStaffId: uuid('support_staff_id').references(() => staff.id),
    source: loanSourceEnum('source').notNull(),
    schemeId: uuid('scheme_id').references(() => schemes.id),
    schemeVersion: integer('scheme_version'),
    /** Imported loans keep the sheet's terms here ("legacy terms"), e.g. { interestText: '2%', emi: '…' }. */
    legacyTerms: jsonb('legacy_terms'),
    importBatchId: uuid('import_batch_id').references(() => importBatches.id),
    // Stage 3a (native gold loans; null for imported loans). The originating request is requests.loan_id.
    /** The appraisal the loan was booked on. */
    appraisalId: uuid('appraisal_id').references(() => appraisals.id),
    /** The gold lot holding this loan's jewels. A renewal points the new loan at the same lot. */
    goldLotId: uuid('gold_lot_id').references(() => goldLots.id),
    /** The agreement template version the loan was booked with. */
    agreementTemplateId: uuid('agreement_template_id').references(() => documentTemplateVersions.id),
    /**
     * Imported loans only (Stage 3a integration): where interest after the import is anchored, chosen by the MD when a
     * scheme is assigned (OPENING_ANCHORS). Null until then — the loan has no accrued balance, only its imported one.
     */
    openingAnchor: text('opening_anchor', { enum: OPENING_ANCHORS }),
    /**
     * Stage 3b renewal (answer 1.6: a new loan number linked to the old one): the loan this one renewed. Same gold lot
     * (RENEWAL_REPOINT, Stage 4); the old loan is CLOSED first in the same transaction. One renewal per old loan.
     * Maturity stays derived from the scheme tenure, never stored.
     */
    renewedFromLoanId: uuid('renewed_from_loan_id').references((): AnyPgColumn => loans.id),
    /** Stage 5: the takeover this loan was booked from (bookGoldLoan source TAKEOVER); set at insert only, same customer (DB). */
    takeoverId: uuid('takeover_id').references((): AnyPgColumn => takeovers.id),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    // One open loan per gold lot.
    uniqueIndex('loans_one_open_per_lot').on(t.goldLotId).where(sql`${t.goldLotId} IS NOT NULL AND ${t.status} <> 'CLOSED'`),
    unique('loans_concern_sub_head').on(t.concernId, t.subHead),
    foreignKey({ columns: [t.schemeId, t.schemeVersion], foreignColumns: [schemeVersions.schemeId, schemeVersions.version], name: 'loans_scheme_version_fk' }),
    check('loans_principal', sql`${t.principalPaise} >= 0`),
    check('loans_roi', sql`${t.roiBpsPerMonth} IS NULL OR ${t.roiBpsPerMonth} >= 0`),
    check('loans_sub_head', sql`length(trim(${t.subHead})) > 0`),
    check('loans_scheme_pair', sql`(${t.schemeId} IS NULL) = (${t.schemeVersion} IS NULL)`),
    check('loans_import_source', sql`(${t.source} = 'IMPORT') = (${t.importBatchId} IS NOT NULL)`),
    check('loans_opening_anchor', sql`${t.openingAnchor} IS NULL OR ${t.openingAnchor} IN ('AS_OF_DATE', 'ORIGINAL_LOAN_DATE')`),
    check('loans_opening_anchor_import', sql`${t.openingAnchor} IS NULL OR ${t.source} = 'IMPORT'`),
    // A unique business reference for a booked loan: one loan per appraisal (an appraisal with a loan is never freed).
    uniqueIndex('loans_one_per_appraisal').on(t.appraisalId).where(sql`${t.appraisalId} IS NOT NULL`),
    uniqueIndex('loans_one_renewal_per_loan').on(t.renewedFromLoanId).where(sql`${t.renewedFromLoanId} IS NOT NULL`),
    check('loans_renewed_from_other', sql`${t.renewedFromLoanId} IS NULL OR ${t.renewedFromLoanId} <> ${t.id}`),
    index('loans_takeover_idx').on(t.takeoverId),
    index('loans_customer_idx').on(t.customerId),
  ],
);

/** Append-only (DB trigger). Stage 2 writes only OPENING_BALANCE; the balance is deriveLoanBalance(events). */
export const loanEvents = pgTable(
  'loan_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    loanId: uuid('loan_id').notNull().references(() => loans.id),
    /** Per-loan order 1, 2, 3 … */
    seq: integer('seq').notNull(),
    kind: loanEventKindEnum('kind').notNull(),
    /** Business date (IST). For OPENING_BALANCE: the as-of date. */
    eventDate: date('event_date', { mode: 'string' }).notNull(),
    principalPaise: bigint('principal_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    interestPaise: bigint('interest_paise', { mode: 'bigint' }).notNull().default(sql`0`),
    /** Kind-specific details; OPENING_BALANCE: openingBalancePayloadSchema. */
    payload: jsonb('payload').notNull().default({}),
    importBatchId: uuid('import_batch_id').references(() => importBatches.id),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('loan_events_loan_seq').on(t.loanId, t.seq),
    uniqueIndex('loan_events_one_opening').on(t.loanId).where(sql`${t.kind} = 'OPENING_BALANCE'`),
    check('loan_events_seq', sql`${t.seq} >= 1`),
    check('loan_events_opening_non_negative', sql`${t.kind} <> 'OPENING_BALANCE' OR (${t.principalPaise} >= 0 AND ${t.interestPaise} >= 0)`),
    // Stage 3b: one REVERSAL per reversed event (only REVERSAL payloads carry reversesEventId — the predicate cannot
    // name the REVERSAL value added in the same migration).
    uniqueIndex('loan_events_one_reversal_per_event').on(sql`(${t.payload}->>'reversesEventId')`).where(sql`${t.payload} ? 'reversesEventId'`),
  ],
);

/**
 * The approved gold_rates rows a loan was booked with, one per purity (D8: loans pin the gold-rate id they used).
 * Append-only (DB guard).
 */
export const loanGoldRates = pgTable(
  'loan_gold_rates',
  {
    loanId: uuid('loan_id').notNull().references(() => loans.id),
    purity: integer('purity').notNull(),
    goldRateId: uuid('gold_rate_id').notNull().references(() => goldRates.id),
  },
  (t) => [primaryKey({ columns: [t.loanId, t.purity] })],
);

// Stage 10 · D — a photo check before a return to the customer: new photos compared with the pledge photos. PASS goes;
// a warning or no AI needs the giver's reason; a mismatch is held for an OH (not the person who checked) or needs a reason
// under ai.jewelMismatchAction = WARN_ONLY. Used once, by the hand-back it was for.
export const jewelPhotoChecks = pgTable(
  'jewel_photo_checks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    loanId: uuid('loan_id').notNull().references(() => loans.id),
    lotId: uuid('lot_id').notNull().references(() => goldLots.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    photoKeys: text('photo_keys').array().notNull(),
    verdict: text('verdict'),
    matchPct: integer('match_pct'),
    note: text('note'),
    outcome: text('outcome').notNull(),
    status: text('status').notNull(),
    checkedBy: uuid('checked_by').notNull().references(() => staff.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    reason: text('reason'),
    handoverId: uuid('handover_id'),
    reviewedBy: uuid('reviewed_by').references(() => staff.id),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true, mode: 'date' }),
    reviewReason: text('review_reason'),
  },
  (t) => [
    check('jewel_photo_checks_outcome', sql`${t.outcome} IN ('PASS', 'WARN', 'MISMATCH', 'NOT_CHECKED')`),
    check('jewel_photo_checks_status', sql`${t.status} IN ('PASS', 'NEEDS_REASON', 'HELD', 'CLEARED', 'REFUSED')`),
    check('jewel_photo_checks_reviewer', sql`${t.reviewedBy} IS NULL OR ${t.reviewedBy} <> ${t.checkedBy}`),
    check('jewel_photo_checks_photos', sql`cardinality(${t.photoKeys}) BETWEEN 1 AND 8`),
    index('jewel_photo_checks_lot').on(t.lotId, t.createdAt),
  ],
);
