// Stage 7 · D — investors, their holds and bank accounts, investments and their payout schedules (PDF §7.7). Guards
// appended to the generated migration (0053).
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import {
  INVESTMENT_LINE_STATUSES, INVESTMENT_MONEY_MODES, INVESTMENT_STATUSES, INVESTOR_ACCOUNT_PROOFS, INVESTOR_FORMS, INVESTOR_HOLD_KINDS,
  INVESTOR_PAN_STATUSES, INVESTOR_PAYOUT_HOLD_CODES, INVESTOR_PAYOUT_RUN_STATUSES, INVESTOR_PAYOUT_STATUSES, INVESTOR_RELATIONS, INVESTOR_STATUSES,
  PAYOUT_FREQUENCIES,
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
export const investorPayoutRunStatusEnum = pgEnum('investor_payout_run_status', INVESTOR_PAYOUT_RUN_STATUSES);
export const investorPayoutStatusEnum = pgEnum('investor_payout_status', INVESTOR_PAYOUT_STATUSES);
export const investorPayoutHoldCodeEnum = pgEnum('investor_payout_hold_code', INVESTOR_PAYOUT_HOLD_CODES);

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
    /** D4: an investment running at go-live (opening = true) — from the old register: interest paid up to (date) or paid so far
     *  (amount), per investments.openingInterestFrom; this financial year's interest paid and TDS deducted before go-live
     *  (for the TDS threshold); the register / agreement scan. */
    openingPaidUpTo: date('opening_paid_up_to', { mode: 'string' }),
    openingPaidPaise: paise('opening_paid_paise'),
    openingFyStart: date('opening_fy_start', { mode: 'string' }),
    openingFyInterestPaise: paise('opening_fy_interest_paise'),
    openingFyTdsPaise: paise('opening_fy_tds_paise'),
    openingFileKey: text('opening_file_key'),
    /** D3: the investor's instruction at maturity (REPAY / RENEW / HOLD), who recorded it and when; null = none yet (investments.maturity.noInstruction applies). */
    maturityInstruction: text('maturity_instruction'),
    maturityInstructionNote: text('maturity_instruction_note'),
    maturityInstructionBy: uuid('maturity_instruction_by').references(() => staff.id),
    maturityInstructionAt: ts('maturity_instruction_at'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('investments_opening', sql`${t.opening} OR (${t.openingPaidUpTo} IS NULL AND ${t.openingPaidPaise} IS NULL AND ${t.openingFyStart} IS NULL AND ${t.openingFileKey} IS NULL)`),
    check('investments_opening_fy', sql`(${t.openingFyStart} IS NULL) = (${t.openingFyInterestPaise} IS NULL) AND (${t.openingFyStart} IS NULL) = (${t.openingFyTdsPaise} IS NULL)
      AND (${t.openingFyTdsPaise} IS NULL OR (${t.openingFyTdsPaise} >= 0 AND ${t.openingFyInterestPaise} >= ${t.openingFyTdsPaise}))`),
    check('investments_maturity_instruction', sql`(${t.maturityInstruction} IS NULL OR ${t.maturityInstruction} IN ('REPAY', 'RENEW', 'HOLD')) AND (${t.maturityInstruction} IS NULL) = (${t.maturityInstructionBy} IS NULL) AND (${t.maturityInstructionBy} IS NULL) = (${t.maturityInstructionAt} IS NULL)`),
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

/**
 * Stage 7 · D2 — an investor payout run (PDF §7.7 "payouts prepared for approval"): Accounts prepares it for a branch,
 * taking every due (or earlier held) schedule line paid on or before `up_to`; the totals are of the lines to pay. An MD
 * approves it through its INVESTOR_PAYOUT_RUN request when investments.payoutApproval asks. One open run per branch.
 * Never deleted (guard in 0054).
 */
export const investorPayoutRuns = pgTable(
  'investor_payout_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ref: text('ref').notNull().unique(),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    upTo: date('up_to', { mode: 'string' }).notNull(),
    status: investorPayoutRunStatusEnum('status').notNull(),
    /** investments.payoutApproval as it stood when the run was prepared. */
    approvalRule: jsonb('approval_rule').notNull(),
    requestId: uuid('request_id').references(() => requests.id),
    toPay: integer('to_pay').notNull(),
    held: integer('held').notNull(),
    interestPaise: paise('interest_paise').notNull(),
    principalPaise: paise('principal_paise').notNull(),
    tdsPaise: paise('tds_paise').notNull(),
    netPaise: paise('net_paise').notNull(),
    preparedBy: uuid('prepared_by').notNull().references(() => staff.id),
    preparedAt: ts('prepared_at').notNull().defaultNow(),
    completedAt: ts('completed_at'),
    cancelledBy: uuid('cancelled_by').references(() => staff.id),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('investor_payout_runs_totals', sql`${t.toPay} >= 0 AND ${t.held} >= 0 AND ${t.toPay} + ${t.held} > 0 AND ${t.interestPaise} >= 0 AND ${t.principalPaise} >= 0
      AND ${t.tdsPaise} >= 0 AND ${t.tdsPaise} <= ${t.interestPaise} AND ${t.netPaise} = ${t.interestPaise} + ${t.principalPaise} - ${t.tdsPaise}`),
    check('investor_payout_runs_completed', sql`(${t.status} = 'COMPLETED') = (${t.completedAt} IS NOT NULL)`),
    check('investor_payout_runs_cancelled', sql`(${t.status} = 'CANCELLED') = (${t.cancelledBy} IS NOT NULL AND ${t.cancelledAt} IS NOT NULL
      AND length(trim(coalesce(${t.cancelReason}, ''))) > 0)`),
    uniqueIndex('investor_payout_runs_one_open').on(t.branchId).where(sql`${t.status} IN ('AWAITING_APPROVAL', 'APPROVED')`),
  ],
);

/**
 * Stage 7 · D2 — one schedule line in a run: held (with why) or paid. The TDS is worked out when the run is prepared
 * (tdsForRun) and kept with its reason. One Accounts person records the transfer (the MMGC account it left, the date, the
 * UTR and the bank's slip) into the investor's verified account; a different one confirms it against the bank statement,
 * which posts INVESTOR_PAYOUT (Dr interest expense and, at maturity, the deposit; Cr TDS payable and the bank). One live
 * payout per schedule line. Never deleted (guard in 0054).
 */
export const investorPayouts = pgTable(
  'investor_payouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id').notNull().references(() => investorPayoutRuns.id),
    scheduleLineId: uuid('schedule_line_id').notNull().references(() => investmentScheduleLines.id),
    investmentId: uuid('investment_id').notNull().references(() => investments.id),
    investorId: uuid('investor_id').notNull().references(() => investors.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    payDate: date('pay_date', { mode: 'string' }).notNull(),
    interestPaise: paise('interest_paise').notNull(),
    principalPaise: paise('principal_paise').notNull(),
    tdsPaise: paise('tds_paise').notNull(),
    netPaise: paise('net_paise').notNull(),
    tdsRateBps: integer('tds_rate_bps'),
    tdsSection: text('tds_section'),
    /** Why this TDS (or none) — shown to Accounts and on the payout advice. */
    tdsWhy: text('tds_why').notNull(),
    status: investorPayoutStatusEnum('status').notNull(),
    holdCode: investorPayoutHoldCodeEnum('hold_code'),
    holdNote: text('hold_note'),
    /** The investor's verified payout account at the time the run was prepared (re-checked when the payment is recorded). */
    bankAccountId: uuid('bank_account_id').references(() => investorBankAccounts.id),
    fromAccountId: uuid('from_account_id').references(() => ledgerAccounts.id),
    paidOn: date('paid_on', { mode: 'string' }),
    paymentRef: text('payment_ref'),
    proofFileKey: text('proof_file_key'),
    paidBy: uuid('paid_by').references(() => staff.id),
    paidAt: ts('paid_at'),
    checkedBy: uuid('checked_by').references(() => staff.id),
    checkedAt: ts('checked_at'),
    ledgerTransactionId: uuid('ledger_transaction_id').unique().references(() => ledgerTransactions.id),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('investor_payouts_amounts', sql`${t.interestPaise} >= 0 AND ${t.principalPaise} >= 0 AND ${t.tdsPaise} >= 0 AND ${t.tdsPaise} <= ${t.interestPaise}
      AND ${t.netPaise} = ${t.interestPaise} + ${t.principalPaise} - ${t.tdsPaise}`),
    check('investor_payouts_tds_rate', sql`(${t.tdsRateBps} IS NULL) = (${t.tdsSection} IS NULL) AND (${t.tdsRateBps} IS NULL OR ${t.tdsRateBps} BETWEEN 0 AND 10000)`),
    check('investor_payouts_held', sql`(${t.status} = 'HELD') = (${t.holdCode} IS NOT NULL) AND (${t.holdCode} IS NULL OR length(trim(coalesce(${t.holdNote}, ''))) > 0)`),
    check('investor_payouts_account', sql`${t.status} IN ('HELD', 'CANCELLED') OR ${t.bankAccountId} IS NOT NULL`),
    check('investor_payouts_recorded', sql`(${t.status} IN ('PAYMENT_RECORDED', 'PAID')) = (${t.paidBy} IS NOT NULL)
      AND (${t.paidBy} IS NULL) = (${t.paidAt} IS NULL) AND (${t.paidBy} IS NULL) = (${t.paidOn} IS NULL) AND (${t.paidBy} IS NULL) = (${t.fromAccountId} IS NULL)
      AND (${t.paidBy} IS NULL OR (length(trim(coalesce(${t.paymentRef}, ''))) >= 3 AND ${t.proofFileKey} IS NOT NULL))`),
    check('investor_payouts_proof_key', sql.raw(`proof_file_key IS NULL OR proof_file_key ~ ${FILE}`)),
    check('investor_payouts_two_person', sql`${t.checkedBy} IS NULL OR ${t.checkedBy} <> ${t.paidBy}`),
    check('investor_payouts_paid', sql`(${t.status} = 'PAID') = (${t.checkedBy} IS NOT NULL AND ${t.checkedAt} IS NOT NULL AND ${t.ledgerTransactionId} IS NOT NULL)`),
    uniqueIndex('investor_payouts_line_live').on(t.scheduleLineId).where(sql`${t.status} NOT IN ('CANCELLED', 'HELD')`),
    uniqueIndex('investor_payouts_line_in_run').on(t.runId, t.scheduleLineId),
    uniqueIndex('investor_payouts_ref_once').on(sql`upper(${t.paymentRef})`).where(sql`${t.paymentRef} IS NOT NULL AND ${t.status} <> 'CANCELLED'`),
    index('investor_payouts_investor_idx').on(t.investorId, t.status),
  ],
);

/**
 * Stage 7 · E — money set aside for an approved request until its payout is prepared (DV 7.260: 24 hours). Written by the
 * funding check when an approval that moves money passes it; counted against "available today" while live (not
 * released, not expired, and no payout prepared or paid for the request yet). Never deleted.
 */
export const fundingEarmarks = pgTable(
  'funding_earmarks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id').notNull().references(() => requests.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    amountPaise: paise('amount_paise').notNull(),
    /** What was available (before this earmark) when it was written — the evidence of the check. */
    availablePaise: paise('available_paise').notNull(),
    expiresAt: ts('expires_at').notNull(),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('funding_earmarks_amount', sql`${t.amountPaise} > 0 AND ${t.availablePaise} >= ${t.amountPaise} AND ${t.expiresAt} > ${t.createdAt}`),
    index('funding_earmarks_request_idx').on(t.requestId),
  ],
);
