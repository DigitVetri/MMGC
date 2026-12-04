// Stage 7 · D — investors, their holds and bank accounts, investments and their payout schedules (PDF §7.7). Guards
// appended to the generated migration (0053).
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import {
  INVESTMENT_LINE_STATUSES, INVESTMENT_MONEY_MODES, INVESTMENT_STATUSES, INVESTOR_ACCOUNT_PROOFS, INVESTOR_FORMS, INVESTOR_HOLD_KINDS,
  INVESTOR_PAN_STATUSES, INVESTOR_RELATIONS, INVESTOR_STATUSES, PAYOUT_FREQUENCIES,
} from '@mmgc/domain';
import { ledgerAccounts, ledgerTransactions } from './ledger';
import { branches, staff } from './org';
import { requests } from './workflow';

export const investorRelationEnum = pgEnum('investor_relation', INVESTOR_RELATIONS);
export const investorFormEnum = pgEnum('investor_form', INVESTOR_FORMS);
export const investorStatusEnum = pgEnum('investor_status', INVESTOR_STATUSES);
export const investorPanStatusEnum = pgEnum('investor_pan_status', INVESTOR_PAN_STATUSES);
export const investorHoldKindEnum = pgEnum('investor_hold_kind', INVESTOR_HOLD_KINDS);
export const investorAccountProofEnum = pgEnum('investor_account_proof', INVESTOR_ACCOUNT_PROOFS);
export const payoutFrequencyEnum = pgEnum('payout_frequency', PAYOUT_FREQUENCIES);
export const investmentStatusEnum = pgEnum('investment_status', INVESTMENT_STATUSES);
export const investmentLineStatusEnum = pgEnum('investment_line_status', INVESTMENT_LINE_STATUSES);
export const investmentMoneyModeEnum = pgEnum('investment_money_mode', INVESTMENT_MONEY_MODES);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const paise = (name: string) => bigint(name, { mode: 'bigint' });
const FILE = `'^investors/[0-9a-f-]{36}/[0-9a-f-]{36}\\.(jpg|png|webp|pdf)$'`;

/**
 * An investor (PDF §7.7). Entered by Investment; the relation and legal form must be ones investors.eligibility allows
 * (service). KYC (PAN, Aadhaar, bank proof, photo, nominee — DV 7.168) verified by Compliance ≠ who entered (DV 7.169).
 * The PAN is encrypted (last 4 shown). TDS profile set by Accounts (decision 28 Nov). WhatsApp statements only with
 * recorded consent (DV 7.234). Never deleted.
 */
export const investors = pgTable(
  'investors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ref: text('ref').notNull().unique(),
    fullName: text('full_name').notNull(),
    phone: text('phone').notNull(),
    email: text('email'),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    relation: investorRelationEnum('relation').notNull(),
    form: investorFormEnum('form').notNull(),
    dateOfBirth: date('date_of_birth', { mode: 'string' }),
    panCiphertext: text('pan_ciphertext'),
    panHash: text('pan_hash'),
    panLast4: text('pan_last4'),
    nomineeName: text('nominee_name'),
    nomineeRelation: text('nominee_relation'),
    nomineePhone: text('nominee_phone'),
    kycFileKeys: text('kyc_file_keys').array().notNull().default(sql`'{}'::text[]`),
    kycVerifiedBy: uuid('kyc_verified_by').references(() => staff.id),
    kycVerifiedAt: ts('kyc_verified_at'),
    /** DV 7.234: consent to statements on WhatsApp, recorded and dated (null = not given). */
    whatsappConsentAt: ts('whatsapp_consent_at'),
    whatsappConsentBy: uuid('whatsapp_consent_by').references(() => staff.id),
    /** An agent who brought the investor (PO: commission per person; ipmFeeSchema shape) — or null. */
    agent: jsonb('agent'),
    /** TDS profile, set by Accounts. */
    panStatus: investorPanStatusEnum('pan_status').notNull().default('NONE'),
    tdsRateBps: integer('tds_rate_bps'),
    form15Fy: date('form15_fy', { mode: 'string' }),
    form15FileKey: text('form15_file_key'),
    lowerCertRateBps: integer('lower_cert_rate_bps'),
    lowerCertFrom: date('lower_cert_from', { mode: 'string' }),
    lowerCertTo: date('lower_cert_to', { mode: 'string' }),
    tdsSetBy: uuid('tds_set_by').references(() => staff.id),
    tdsSetAt: ts('tds_set_at'),
    status: investorStatusEnum('status').notNull().default('ACTIVE'),
    diedOn: date('died_on', { mode: 'string' }),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('investors_ref', sql`${t.ref} ~ '^INV[0-9]{4,}$'`),
    check('investors_name', sql`length(trim(${t.fullName})) BETWEEN 2 AND 120`),
    check('investors_phone', sql`${t.phone} ~ '^[6-9][0-9]{9}$'`),
    check('investors_email', sql`${t.email} IS NULL OR ${t.email} ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'`),
    check('investors_pan', sql`(${t.panCiphertext} IS NULL) = (${t.panHash} IS NULL) AND (${t.panHash} IS NULL) = (${t.panLast4} IS NULL)
      AND (${t.panCiphertext} IS NULL OR ${t.panCiphertext} LIKE 'v2.%') AND (${t.panLast4} IS NULL OR ${t.panLast4} ~ '^[0-9]{3}[A-Z]$')
      AND (${t.panStatus} = 'NONE' OR ${t.panHash} IS NOT NULL)`),
    check('investors_kyc_keys', sql.raw(`array_length(kyc_file_keys, 1) IS NULL OR array_to_string(kyc_file_keys, '|') ~ '^investors/[0-9a-f-]{36}/[0-9a-f-]{36}\\.(jpg|png|webp|pdf)(\\|investors/[0-9a-f-]{36}/[0-9a-f-]{36}\\.(jpg|png|webp|pdf))*$'`)),
    check('investors_form15_key', sql.raw(`form15_file_key IS NULL OR form15_file_key ~ ${FILE}`)),
    check('investors_kyc_two_person', sql`${t.kycVerifiedBy} IS NULL OR ${t.kycVerifiedBy} <> ${t.createdBy}`),
    check('investors_kyc_verified', sql`(${t.kycVerifiedBy} IS NULL) = (${t.kycVerifiedAt} IS NULL)`),
    check('investors_consent', sql`(${t.whatsappConsentAt} IS NULL) = (${t.whatsappConsentBy} IS NULL)`),
    check('investors_tds_rate', sql`${t.tdsRateBps} IS NULL OR ${t.tdsRateBps} BETWEEN 0 AND 10000`),
    check('investors_lower_cert', sql`(${t.lowerCertRateBps} IS NULL) = (${t.lowerCertFrom} IS NULL) AND (${t.lowerCertFrom} IS NULL) = (${t.lowerCertTo} IS NULL)
      AND (${t.lowerCertRateBps} IS NULL OR (${t.lowerCertRateBps} BETWEEN 0 AND 10000 AND ${t.lowerCertTo} >= ${t.lowerCertFrom}))`),
    check('investors_form15_fy', sql`${t.form15Fy} IS NULL OR (extract(month from ${t.form15Fy}) = 4 AND extract(day from ${t.form15Fy}) = 1)`),
    check('investors_tds_set', sql`(${t.tdsSetBy} IS NULL) = (${t.tdsSetAt} IS NULL)`),
    check('investors_death', sql`(${t.status} = 'DECEASED') = (${t.diedOn} IS NOT NULL)`),
    uniqueIndex('investors_pan_once').on(t.panHash).where(sql`${t.panHash} IS NOT NULL`),
  ],
);

/** A hold on an investor's payouts (DV 7.216) — placed with a note, cleared once by someone else. Never deleted. */
export const investorHolds = pgTable(
  'investor_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    investorId: uuid('investor_id').notNull().references(() => investors.id),
    kind: investorHoldKindEnum('kind').notNull(),
    note: text('note').notNull(),
    placedBy: uuid('placed_by').notNull().references(() => staff.id),
    placedAt: ts('placed_at').notNull().defaultNow(),
    clearedBy: uuid('cleared_by').references(() => staff.id),
    clearedAt: ts('cleared_at'),
    clearNote: text('clear_note'),
  },
  (t) => [
    check('investor_holds_note', sql`length(trim(${t.note})) BETWEEN 3 AND 1000`),
    check('investor_holds_cleared', sql`(${t.clearedBy} IS NULL) = (${t.clearedAt} IS NULL) AND (${t.clearedBy} IS NULL OR length(trim(coalesce(${t.clearNote}, ''))) >= 3)`),
    check('investor_holds_two_person', sql`${t.clearedBy} IS NULL OR ${t.clearedBy} <> ${t.placedBy}`),
    uniqueIndex('investor_holds_open_kind').on(t.investorId, t.kind).where(sql`${t.clearedAt} IS NULL`),
  ],
);

/**
 * An investor's payout bank account (DV 7.175): added by Investment with a proof, verified by Accounts (≠). The number is
 * encrypted. A change is a new account (the old one retired with a reason); one live verified account per investor.
 */
export const investorBankAccounts = pgTable(
  'investor_bank_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    investorId: uuid('investor_id').notNull().references(() => investors.id),
    holderName: text('holder_name').notNull(),
    ciphertext: text('ciphertext').notNull(),
    lookupHash: text('lookup_hash').notNull(),
    last4: text('last4').notNull(),
    ifsc: text('ifsc').notNull(),
    bankName: text('bank_name').notNull(),
    proofKind: investorAccountProofEnum('proof_kind').notNull(),
    proofFileKey: text('proof_file_key').notNull(),
    addedBy: uuid('added_by').notNull().references(() => staff.id),
    verifiedBy: uuid('verified_by').references(() => staff.id),
    verifiedAt: ts('verified_at'),
    retiredBy: uuid('retired_by').references(() => staff.id),
    retiredAt: ts('retired_at'),
    retireReason: text('retire_reason'),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('investor_bank_accounts_v2', sql`${t.ciphertext} LIKE 'v2.%'`),
    check('investor_bank_accounts_hash', sql`${t.lookupHash} ~ '^[0-9a-f]{64}$'`),
    check('investor_bank_accounts_last4', sql`${t.last4} ~ '^[0-9A-Z]{4}$'`),
    check('investor_bank_accounts_ifsc', sql`${t.ifsc} ~ '^[A-Z]{4}0[A-Z0-9]{6}$'`),
    check('investor_bank_accounts_holder', sql`length(trim(${t.holderName})) BETWEEN 1 AND 120`),
    check('investor_bank_accounts_proof', sql.raw(`proof_file_key ~ ${FILE}`)),
    check('investor_bank_accounts_two_person', sql`${t.verifiedBy} IS NULL OR ${t.verifiedBy} <> ${t.addedBy}`),
    check('investor_bank_accounts_verified', sql`(${t.verifiedBy} IS NULL) = (${t.verifiedAt} IS NULL)`),
    check('investor_bank_accounts_retired', sql`(${t.retiredBy} IS NULL) = (${t.retiredAt} IS NULL) AND (${t.retiredBy} IS NULL OR length(trim(coalesce(${t.retireReason}, ''))) >= 3)`),
    uniqueIndex('investor_bank_accounts_live').on(t.investorId, t.lookupHash).where(sql`${t.retiredAt} IS NULL`),
    uniqueIndex('investor_bank_accounts_one_verified').on(t.investorId).where(sql`${t.retiredAt} IS NULL AND ${t.verifiedAt} IS NOT NULL`),
  ],
);

/**
 * One investment (each new money is a new investment — DV 7.196). RECORDED by Investment → (AWAITING_APPROVAL when
 * investments.approvalLimits or a rate off the card asks for an MD) → CONFIRMED by Accounts (≠ the recorder) against the
 * bank line, with the date the money reached the bank (DV 7.205, 7.209); the terms are snapshotted at recording and never
 * change after confirmation (DB guard); the schedule is built at confirmation. CANCELLED before confirmation with a
 * reason, or from the start by two people (DV 7.207). Never deleted.
 */
export const investments = pgTable(
  'investments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ref: text('ref').notNull().unique(),
    investorId: uuid('investor_id').notNull().references(() => investors.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    amountPaise: paise('amount_paise').notNull(),
    rateBpsPerYear: integer('rate_bps_per_year').notNull(),
    /** The card's rate when the rate card applies (null = negotiated). */
    cardRateBps: integer('card_rate_bps'),
    tenureMonths: integer('tenure_months').notNull(),
    frequency: payoutFrequencyEnum('frequency').notNull(),
    /** investments.terms as it stood when recorded (investmentTermsSchema). */
    terms: jsonb('terms').notNull(),
    mode: investmentMoneyModeEnum('mode').notNull(),
    /** MMGC's bank / cash ledger account the money came into. */
    intoAccountId: uuid('into_account_id').notNull().references(() => ledgerAccounts.id),
    paymentRef: text('payment_ref').notNull(),
    /** The date the investor says the money was sent (the recorder's); Accounts confirms moneyDate from the bank line. */
    claimedDate: date('claimed_date', { mode: 'string' }).notNull(),
    receiptDate: date('receipt_date', { mode: 'string' }).notNull(),
    payoutAccountId: uuid('payout_account_id').references(() => investorBankAccounts.id),
    status: investmentStatusEnum('status').notNull().default('RECORDED'),
    approvalRequestId: uuid('approval_request_id').references(() => requests.id),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    recordedAt: ts('recorded_at').notNull().defaultNow(),
    moneyDate: date('money_date', { mode: 'string' }),
    startDate: date('start_date', { mode: 'string' }),
    maturityDate: date('maturity_date', { mode: 'string' }),
    confirmedBy: uuid('confirmed_by').references(() => staff.id),
    confirmedAt: ts('confirmed_at'),
    receiptTransactionId: uuid('receipt_transaction_id').references(() => ledgerTransactions.id),
    cancelledBy: uuid('cancelled_by').references(() => staff.id),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    /** A note only (D3 handles renewals): the investment this one renews. */
    renewsInvestmentId: uuid('renews_investment_id'),
    /** Opening investments (D3) carry their history. */
    opening: boolean('opening').notNull().default(false),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('investments_ref', sql`${t.ref} ~ '^INVT[0-9]{5,}$'`),
    check('investments_amount', sql`${t.amountPaise} > 0`),
    check('investments_rate', sql`${t.rateBpsPerYear} BETWEEN 1 AND 10000 AND (${t.cardRateBps} IS NULL OR ${t.cardRateBps} BETWEEN 1 AND 10000)`),
    check('investments_tenure', sql`${t.tenureMonths} BETWEEN 1 AND 240`),
    check('investments_payment_ref', sql`length(trim(${t.paymentRef})) BETWEEN 3 AND 60`),
    check('investments_two_person', sql`${t.confirmedBy} IS NULL OR ${t.confirmedBy} <> ${t.recordedBy}`),
    check('investments_confirmed', sql`(${t.confirmedBy} IS NULL) = (${t.confirmedAt} IS NULL)
      AND (${t.confirmedBy} IS NULL) = (${t.moneyDate} IS NULL) AND (${t.moneyDate} IS NULL) = (${t.startDate} IS NULL)
      AND (${t.startDate} IS NULL) = (${t.maturityDate} IS NULL) AND (${t.maturityDate} IS NULL OR ${t.maturityDate} > ${t.startDate})
      AND (${t.status} NOT IN ('CONFIRMED', 'MATURED', 'CLOSED') OR ${t.confirmedBy} IS NOT NULL)`),
    check('investments_receipt_posted', sql`${t.opening} OR (${t.confirmedBy} IS NULL) = (${t.receiptTransactionId} IS NULL)`),
    check('investments_cancelled', sql`(${t.cancelledBy} IS NULL) = (${t.cancelledAt} IS NULL) AND (${t.cancelledBy} IS NULL) = (${t.status} <> 'CANCELLED')
      AND (${t.cancelledBy} IS NULL OR length(trim(coalesce(${t.cancelReason}, ''))) >= 3)`),
    index('investments_investor_idx').on(t.investorId),
    index('investments_status_idx').on(t.status),
  ],
);

/**
 * The payout schedule of a confirmed investment (domain investorInterestSchedule): one line per payout, the principal on
 * the last. payDate = dueDate moved off Sundays / holidays (investments.notices.holiday). Lines never change their
 * amounts; D2's payout runs move a line DUE → IN_RUN → PAID (or HELD). Never deleted.
 */
export const investmentScheduleLines = pgTable(
  'investment_schedule_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    investmentId: uuid('investment_id').notNull().references(() => investments.id),
    seq: integer('seq').notNull(),
    periodFrom: date('period_from', { mode: 'string' }).notNull(),
    periodTo: date('period_to', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    payDate: date('pay_date', { mode: 'string' }).notNull(),
    days: integer('days').notNull(),
    interestPaise: paise('interest_paise').notNull(),
    principalPaise: paise('principal_paise').notNull(),
    basis: text('basis').notNull(),
    status: investmentLineStatusEnum('status').notNull().default('DUE'),
    tdsPaise: paise('tds_paise'),
    payoutRunId: uuid('payout_run_id'),
    payoutId: uuid('payout_id'),
    paidOn: date('paid_on', { mode: 'string' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('investment_schedule_lines_seq').on(t.investmentId, t.seq),
    check('investment_schedule_lines_amounts', sql`${t.interestPaise} >= 0 AND ${t.principalPaise} >= 0 AND ${t.days} > 0 AND ${t.periodTo} >= ${t.periodFrom} AND ${t.dueDate} > ${t.periodTo}`),
    check('investment_schedule_lines_tds', sql`${t.tdsPaise} IS NULL OR (${t.tdsPaise} >= 0 AND ${t.tdsPaise} <= ${t.interestPaise})`),
    index('investment_schedule_lines_pay_idx').on(t.payDate, t.status),
  ],
);
