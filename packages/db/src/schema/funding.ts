// Stage 7 · A — IPM members, their bank accounts, institutions, institution branches (each an INSTITUTION custody
// location), rate cards. Guards appended to the generated migration (0046).
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import {
  INSTITUTION_FLAGS, INSTITUTION_STATUSES, INSTITUTION_TYPES, IPM_MEMBER_STATUSES, MARGIN_CALL_OPTIONS, PLEDGE_DUE_PLANS, PLEDGE_EVENT_KINDS, PLEDGE_INTEREST_METHODS,
  IPM_STATEMENT_STATUSES, OPTIMISER_RECOMMENDATION_KINDS, OPTIMISER_RECOMMENDATION_STATUSES, PLEDGE_CHANGE_KINDS, PLEDGE_COMPLAINT_KINDS, PLEDGE_COMPLAINT_STATUSES, PLEDGE_NOTICE_KINDS, PLEDGE_NOTICE_STATUSES, PLEDGE_OPENING_STATUSES, PLEDGE_RATE_SOURCES, PLEDGE_STATUSES,
} from '@mmgc/domain';
import { customers } from './customers';
import { custodyHandovers } from './custody';
import { custodyLocations, goldLotStatusEnum, goldLots } from './gold';
import { loans } from './loans';
import { ledgerAccounts, ledgerTransactions } from './ledger';
import { branches, staff } from './org';
import { requests } from './workflow';

export const institutionTypeEnum = pgEnum('institution_type', INSTITUTION_TYPES);
export const ipmMemberStatusEnum = pgEnum('ipm_member_status', IPM_MEMBER_STATUSES);
export const institutionStatusEnum = pgEnum('institution_status', INSTITUTION_STATUSES);
export const institutionFlagEnum = pgEnum('institution_flag', INSTITUTION_FLAGS);
export const pledgeStatusEnum = pgEnum('pledge_status', PLEDGE_STATUSES);
export const pledgeEventKindEnum = pgEnum('pledge_event_kind', PLEDGE_EVENT_KINDS);
export const pledgeRateSourceEnum = pgEnum('pledge_rate_source', PLEDGE_RATE_SOURCES);
export const pledgeInterestMethodEnum = pgEnum('pledge_interest_method', PLEDGE_INTEREST_METHODS);
export const pledgeDuePlanEnum = pgEnum('pledge_due_plan', PLEDGE_DUE_PLANS);
export const pledgeNoticeKindEnum = pgEnum('pledge_notice_kind', PLEDGE_NOTICE_KINDS);
export const pledgeNoticeStatusEnum = pgEnum('pledge_notice_status', PLEDGE_NOTICE_STATUSES);
export const marginCallOptionEnum = pgEnum('margin_call_option', MARGIN_CALL_OPTIONS);
export const pledgeOpeningStatusEnum = pgEnum('pledge_opening_status', PLEDGE_OPENING_STATUSES);
export const pledgeChangeKindEnum = pgEnum('pledge_change_kind', PLEDGE_CHANGE_KINDS);
export const pledgeComplaintKindEnum = pgEnum('pledge_complaint_kind', PLEDGE_COMPLAINT_KINDS);
export const pledgeComplaintStatusEnum = pgEnum('pledge_complaint_status', PLEDGE_COMPLAINT_STATUSES);
export const ipmStatementStatusEnum = pgEnum('ipm_statement_status', IPM_STATEMENT_STATUSES);
export const optimiserRecKindEnum = pgEnum('optimiser_rec_kind', OPTIMISER_RECOMMENDATION_KINDS);
export const optimiserRecStatusEnum = pgEnum('optimiser_rec_status', OPTIMISER_RECOMMENDATION_STATUSES);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const paise = (name: string) => bigint(name, { mode: 'bigint' });

/**
 * The person in whose name MMGC pledges gold (PDF §2.1). PROPOSED by the Banker → ACTIVE once the IPM_MEMBER_CHANGE
 * (ADD) request is approved and applied; STOPPED at once by the OH or an MD (DV 7.040). Limits and the fee change only
 * through an approved IPM_MEMBER_CHANGE (named in `last_change_request_id`), or a cut made at once when
 * ipm.approvals.cutLimit allows it (DB guard). KYC is verified by Compliance (≠ who entered the member). Never deleted.
 */
export const ipmMembers = pgTable(
  'ipm_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ref: text('ref').notNull().unique(),
    fullName: text('full_name').notNull(),
    phone: text('phone').notNull(),
    /** The MMGC branch the member works with (approvals and lists are by branch). */
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    /** DV 7.021: a member who is also a customer is shown on both records. */
    customerId: uuid('customer_id').references(() => customers.id),
    /** The person who takes over if the member cannot act (spec §2.1). */
    standInName: text('stand_in_name'),
    standInPhone: text('stand_in_phone'),
    /** KYC (PAN, Aadhaar, bank proof, photo) and the signed agreement: S3 objects under ipm-members/<id>/. */
    kycFileKeys: text('kyc_file_keys').array().notNull().default(sql`'{}'::text[]`),
    agreementFileKey: text('agreement_file_key'),
    kycVerifiedBy: uuid('kyc_verified_by').references(() => staff.id),
    kycVerifiedAt: ts('kyc_verified_at'),
    /** DV 7.042: KYC and the agreement checked again by this date (12 months after each verification). */
    reviewDueOn: date('review_due_on', { mode: 'string' }),
    status: ipmMemberStatusEnum('status').notNull().default('PROPOSED'),
    outstandingCapPaise: paise('outstanding_cap_paise'),
    perInstitutionCapPaise: paise('per_institution_cap_paise'),
    /** ipmFeeSchema; null = not set yet (no fee accrues; the MD is told). */
    fee: jsonb('fee'),
    lastChangeRequestId: uuid('last_change_request_id').references(() => requests.id),
    stoppedBy: uuid('stopped_by').references(() => staff.id),
    stoppedAt: ts('stopped_at'),
    stopReason: text('stop_reason'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('ipm_members_ref', sql`${t.ref} ~ '^IPM[0-9]{4,}$'`),
    check('ipm_members_name', sql`length(trim(${t.fullName})) BETWEEN 2 AND 120`),
    check('ipm_members_phone', sql`${t.phone} ~ '^[6-9][0-9]{9}$'`),
    check('ipm_members_stand_in_phone', sql`${t.standInPhone} IS NULL OR ${t.standInPhone} ~ '^[6-9][0-9]{9}$'`),
    check('ipm_members_kyc_keys', sql`array_length(${t.kycFileKeys}, 1) IS NULL
      OR array_to_string(${t.kycFileKeys}, '|') ~ '^ipm-members/[0-9a-f-]{36}/[0-9a-f-]{36}\\.(jpg|png|webp|pdf)(\\|ipm-members/[0-9a-f-]{36}/[0-9a-f-]{36}\\.(jpg|png|webp|pdf))*$'`),
    check('ipm_members_agreement_key', sql`${t.agreementFileKey} IS NULL OR ${t.agreementFileKey} ~ '^ipm-members/[0-9a-f-]{36}/[0-9a-f-]{36}\\.(jpg|png|webp|pdf)$'`),
    check('ipm_members_kyc_two_person', sql`${t.kycVerifiedBy} IS NULL OR ${t.kycVerifiedBy} <> ${t.createdBy}`),
    check('ipm_members_kyc_verified', sql`(${t.kycVerifiedBy} IS NULL) = (${t.kycVerifiedAt} IS NULL) AND (${t.kycVerifiedBy} IS NULL) = (${t.reviewDueOn} IS NULL)`),
    check('ipm_members_limits', sql`(${t.outstandingCapPaise} IS NULL) = (${t.perInstitutionCapPaise} IS NULL)
      AND (${t.outstandingCapPaise} IS NULL OR (${t.outstandingCapPaise} > 0 AND ${t.perInstitutionCapPaise} > 0 AND ${t.perInstitutionCapPaise} <= ${t.outstandingCapPaise}))`),
    check('ipm_members_active_terms', sql`${t.status} <> 'ACTIVE' OR (${t.outstandingCapPaise} IS NOT NULL AND ${t.lastChangeRequestId} IS NOT NULL)`),
    check('ipm_members_stopped', sql`(${t.status} = 'STOPPED') = (${t.stoppedBy} IS NOT NULL AND ${t.stoppedAt} IS NOT NULL AND length(trim(coalesce(${t.stopReason}, ''))) >= 3)`),
    index('ipm_members_branch_idx').on(t.branchId),
  ],
);

/**
 * A member's bank account (where pledge money comes in): number in the vault (last 4 shown), proof photo, added by one
 * person and verified by another (DV 7.032); its ledger account (kind IPM) is created on verification. Never deleted;
 * retired once.
 */
export const ipmMemberAccounts = pgTable(
  'ipm_member_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberId: uuid('member_id').notNull().references(() => ipmMembers.id),
    holderName: text('holder_name').notNull(),
    /** encryptSecret(number, 'ipm-account:<memberId>') — "v2.…". */
    ciphertext: text('ciphertext').notNull(),
    lookupHash: text('lookup_hash').notNull(),
    last4: text('last4').notNull(),
    ifsc: text('ifsc').notNull(),
    bankName: text('bank_name').notNull(),
    proofFileKey: text('proof_file_key').notNull(),
    ledgerAccountId: uuid('ledger_account_id').references(() => ledgerAccounts.id),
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
    check('ipm_member_accounts_v2', sql`${t.ciphertext} LIKE 'v2.%'`),
    check('ipm_member_accounts_hash', sql`${t.lookupHash} ~ '^[0-9a-f]{64}$'`),
    check('ipm_member_accounts_last4', sql`${t.last4} ~ '^[0-9]{4}$'`),
    check('ipm_member_accounts_ifsc', sql`${t.ifsc} ~ '^[A-Z]{4}0[A-Z0-9]{6}$'`),
    check('ipm_member_accounts_holder', sql`length(trim(${t.holderName})) BETWEEN 1 AND 120`),
    check('ipm_member_accounts_proof', sql`${t.proofFileKey} ~ '^ipm-members/[0-9a-f-]{36}/[0-9a-f-]{36}\\.(jpg|png|webp|pdf)$'`),
    check('ipm_member_accounts_two_person', sql`${t.verifiedBy} IS NULL OR ${t.verifiedBy} <> ${t.addedBy}`),
    check('ipm_member_accounts_verified', sql`(${t.verifiedBy} IS NULL) = (${t.verifiedAt} IS NULL) AND (${t.verifiedBy} IS NULL) = (${t.ledgerAccountId} IS NULL)`),
    check('ipm_member_accounts_retired', sql`(${t.retiredBy} IS NULL) = (${t.retiredAt} IS NULL) AND (${t.retiredBy} IS NULL OR length(trim(coalesce(${t.retireReason}, ''))) >= 3)`),
    uniqueIndex('ipm_member_accounts_live').on(t.lookupHash).where(sql`${t.retiredAt} IS NULL`),
  ],
);

/**
 * A bank / NBFC / pawn broker (type allowed by pledging.enabled). PROPOSED by the Banker → ACTIVE when an MD approves
 * (≠ the Banker; DV 7.046); STOPPED for new pledges by the OH or an MD (DV 7.048); flag by an MD (DV 7.047).
 */
export const institutions = pgTable(
  'institutions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: institutionTypeEnum('type').notNull(),
    name: text('name').notNull(),
    /** RBI registration / pawn-broker licence number, as the Banker records it. */
    registrationNo: text('registration_no'),
    status: institutionStatusEnum('status').notNull().default('PROPOSED'),
    flag: institutionFlagEnum('flag').notNull().default('NORMAL'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    approvedBy: uuid('approved_by').references(() => staff.id),
    approvedAt: ts('approved_at'),
    stoppedBy: uuid('stopped_by').references(() => staff.id),
    stoppedAt: ts('stopped_at'),
    stopReason: text('stop_reason'),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('institutions_name').on(t.name),
    check('institutions_name_len', sql`length(trim(${t.name})) BETWEEN 2 AND 120`),
    check('institutions_two_person', sql`${t.approvedBy} IS NULL OR ${t.approvedBy} <> ${t.createdBy}`),
    check('institutions_approved', sql`(${t.approvedBy} IS NULL) = (${t.approvedAt} IS NULL) AND (${t.status} = 'PROPOSED') = (${t.approvedBy} IS NULL)`),
    check('institutions_stopped', sql`(${t.status} = 'STOPPED') = (${t.stoppedBy} IS NOT NULL AND ${t.stoppedAt} IS NOT NULL AND length(trim(coalesce(${t.stopReason}, ''))) >= 3)`),
  ],
);

/**
 * A branch of an institution, served from one MMGC branch (the same-town rule, DV 7.045): its gold sits at the
 * INSTITUTION custody location made with it, in the same transaction (one each, never changed).
 */
export const institutionBranches = pgTable(
  'institution_branches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    institutionId: uuid('institution_id').notNull().references(() => institutions.id),
    name: text('name').notNull(),
    town: text('town').notNull(),
    contactName: text('contact_name'),
    contactPhone: text('contact_phone'),
    mmgcBranchId: uuid('mmgc_branch_id').notNull().references(() => branches.id),
    custodyLocationId: uuid('custody_location_id').notNull().unique().references(() => custodyLocations.id),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('institution_branches_name').on(t.institutionId, t.name),
    check('institution_branches_name_len', sql`length(trim(${t.name})) BETWEEN 2 AND 60 AND length(trim(${t.town})) BETWEEN 2 AND 60`),
    check('institution_branches_phone', sql`${t.contactPhone} IS NULL OR ${t.contactPhone} ~ '^[0-9]{10,12}$'`),
  ],
);

/**
 * An institution branch's rate card (7#12 + the margin rule 6#34), versioned 1, 2, 3 … per branch. The Banker proposes;
 * an MD approves (≠, DV 7.053) — set once; the approved version with the highest number in force on a date applies.
 * Terms never change (append-only apart from the approval / rejection, set once).
 */
export const institutionRateCards = pgTable(
  'institution_rate_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    branchId: uuid('branch_id').notNull().references(() => institutionBranches.id),
    version: integer('version').notNull(),
    /** rateCardTermsSchema. */
    terms: jsonb('terms').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    proposedBy: uuid('proposed_by').notNull().references(() => staff.id),
    proposedAt: ts('proposed_at').notNull().defaultNow(),
    note: text('note'),
    approvedBy: uuid('approved_by').references(() => staff.id),
    approvedAt: ts('approved_at'),
    rejectedBy: uuid('rejected_by').references(() => staff.id),
    rejectedAt: ts('rejected_at'),
    rejectReason: text('reject_reason'),
  },
  (t) => [
    unique('institution_rate_cards_version').on(t.branchId, t.version),
    check('institution_rate_cards_version_pos', sql`${t.version} >= 1`),
    check('institution_rate_cards_two_person', sql`(${t.approvedBy} IS NULL OR ${t.approvedBy} <> ${t.proposedBy}) AND (${t.rejectedBy} IS NULL OR ${t.rejectedBy} <> ${t.proposedBy})`),
    check('institution_rate_cards_decided', sql`(${t.approvedBy} IS NULL) = (${t.approvedAt} IS NULL) AND (${t.rejectedBy} IS NULL) = (${t.rejectedAt} IS NULL)
      AND NOT (${t.approvedBy} IS NOT NULL AND ${t.rejectedBy} IS NOT NULL) AND (${t.rejectedBy} IS NULL OR length(trim(coalesce(${t.rejectReason}, ''))) >= 3)`),
  ],
);

// ---------------------------------------------------------------- Stage 7 · B — pledges (guards in 0047)

/**
 * A pledge (PDF §7.6): whole lots of one MMGC branch handed to an institution branch in an IPM member's name. DRAFT
 * (its PLEDGE request open) → APPROVED → DELIVERING (first lot on its way) → ACTIVE (receipt confirmed by a second
 * person, money in posted) → RELEASING (release approved) → RELEASED (paid by two people, every lot back, slip on file);
 * CANCELLED before any lot is delivered. Status only moves forward (DB guard); never deleted. The interest terms are
 * the rate card's when proposed (or an override with a reason); the receipt fields are the institution's.
 */
export const pledges = pgTable(
  'pledges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ref: text('ref').notNull().unique(),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    memberId: uuid('member_id').notNull().references(() => ipmMembers.id),
    institutionBranchId: uuid('institution_branch_id').notNull().references(() => institutionBranches.id),
    /** Null only for an opening pledge (running at go-live — its terms come from the institution's statement). */
    rateCardId: uuid('rate_card_id').references(() => institutionRateCards.id),
    status: pledgeStatusEnum('status').notNull().default('DRAFT'),
    amountPaise: paise('amount_paise').notNull(),
    rateBpsPerYear: integer('rate_bps_per_year').notNull(),
    rateSource: pledgeRateSourceEnum('rate_source').notNull(),
    rateReason: text('rate_reason'),
    interestMethod: pledgeInterestMethodEnum('interest_method').notNull(),
    minimumDays: integer('minimum_days').notNull(),
    tenureDays: integer('tenure_days').notNull(),
    proposedBy: uuid('proposed_by').notNull().references(() => staff.id),
    proposedAt: ts('proposed_at').notNull().defaultNow(),
    requestId: uuid('request_id').references(() => requests.id),
    approvedAt: ts('approved_at'),
    cancelledBy: uuid('cancelled_by').references(() => staff.id),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    // The institution's receipt (DV 7.104), recorded by the Banker, confirmed by Accounts (≠, DV 7.105).
    receiptFileKey: text('receipt_file_key'),
    institutionPledgeNo: text('institution_pledge_no'),
    receiptDate: date('receipt_date', { mode: 'string' }),
    receivedPaise: paise('received_paise'),
    receiptRateBpsPerYear: integer('receipt_rate_bps_per_year'),
    chargesPaise: paise('charges_paise'),
    dueDate: date('due_date', { mode: 'string' }),
    institutionGrossMg: integer('institution_gross_mg'),
    institutionNetMg: integer('institution_net_mg'),
    institutionValuationPaise: paise('institution_valuation_paise'),
    nameOnReceipt: text('name_on_receipt'),
    receiptRecordedBy: uuid('receipt_recorded_by').references(() => staff.id),
    receiptRecordedAt: ts('receipt_recorded_at'),
    receiptConfirmedBy: uuid('receipt_confirmed_by').references(() => staff.id),
    receiptConfirmedAt: ts('receipt_confirmed_at'),
    /** DV 7.100–7.102: less than proposed by more than 5 %, or a higher rate — accepted by an MD. */
    gapAcceptedBy: uuid('gap_accepted_by').references(() => staff.id),
    gapAcceptedAt: ts('gap_accepted_at'),
    // Money in (DV 7.107): Accounts confirms from the bank statement; ledger PLEDGE_RECEIPT.
    moneyInDate: date('money_in_date', { mode: 'string' }),
    moneyInBy: uuid('money_in_by').references(() => staff.id),
    moneyInAccountId: uuid('money_in_account_id').references(() => ledgerAccounts.id),
    moneyInTransactionId: uuid('money_in_transaction_id').references(() => ledgerTransactions.id),
    loanAccountId: uuid('loan_account_id').references(() => ledgerAccounts.id),
    interestPayableAccountId: uuid('interest_payable_account_id').references(() => ledgerAccounts.id),
    // Release: request (or the customer's closing), payment recorded by one person and confirmed by another.
    releaseRequestId: uuid('release_request_id').references(() => requests.id),
    releaseForLoanId: uuid('release_for_loan_id').references(() => loans.id),
    releaseReason: text('release_reason'),
    releaseApprovedAt: ts('release_approved_at'),
    releasePaidOn: date('release_paid_on', { mode: 'string' }),
    releaseInterestPaise: paise('release_interest_paise'),
    releaseFromAccountId: uuid('release_from_account_id').references(() => ledgerAccounts.id),
    releasePaymentRef: text('release_payment_ref'),
    releasePaidBy: uuid('release_paid_by').references(() => staff.id),
    releaseConfirmedBy: uuid('release_confirmed_by').references(() => staff.id),
    releaseConfirmedAt: ts('release_confirmed_at'),
    releaseTransactionId: uuid('release_transaction_id').references(() => ledgerTransactions.id),
    releaseSlipFileKey: text('release_slip_file_key'),
    releasedAt: ts('released_at'),
    // Stage 7 · B2 (DV 7.127): the Banker's plan as the due date nears (renew or release).
    duePlan: pledgeDuePlanEnum('due_plan'),
    duePlanBy: uuid('due_plan_by').references(() => staff.id),
    duePlanAt: ts('due_plan_at'),
    /** Stage 7 · B2b: running at go-live (from pledge_openings; no PLEDGE request, lots opened at the institution). */
    opening: boolean('opening').notNull().default(false),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('pledges_member_idx').on(t.memberId),
    index('pledges_institution_branch_idx').on(t.institutionBranchId),
    index('pledges_status_idx').on(t.status),
    check('pledges_rate_card', sql`${t.opening} OR ${t.rateCardId} IS NOT NULL`),
    check('pledges_amount', sql`${t.amountPaise} > 0 AND ${t.rateBpsPerYear} BETWEEN 1 AND 10000 AND ${t.tenureDays} >= 1 AND ${t.minimumDays} >= 0`),
    check('pledges_rate_reason', sql`(${t.rateSource} = 'OVERRIDE') = (length(trim(coalesce(${t.rateReason}, ''))) >= 3)`),
    check('pledges_cancelled', sql`(${t.status} = 'CANCELLED') = (${t.cancelledBy} IS NOT NULL AND ${t.cancelledAt} IS NOT NULL AND length(trim(coalesce(${t.cancelReason}, ''))) >= 3)`),
    check('pledges_receipt_two_people', sql`${t.receiptConfirmedBy} IS NULL OR (${t.receiptRecordedBy} IS NOT NULL AND ${t.receiptConfirmedBy} <> ${t.receiptRecordedBy})`),
    check('pledges_release_two_people', sql`${t.releaseConfirmedBy} IS NULL OR (${t.releasePaidBy} IS NOT NULL AND ${t.releaseConfirmedBy} <> ${t.releasePaidBy})`),
    check('pledges_receipt_complete', sql`${t.receiptRecordedBy} IS NULL OR (${t.receiptFileKey} IS NOT NULL AND ${t.institutionPledgeNo} IS NOT NULL AND ${t.receiptDate} IS NOT NULL
      AND ${t.receivedPaise} > 0 AND ${t.receiptRateBpsPerYear} > 0 AND ${t.chargesPaise} >= 0 AND ${t.dueDate} IS NOT NULL AND ${t.dueDate} > ${t.receiptDate})`),
    check('pledges_active', sql`${t.status}::text NOT IN ('ACTIVE', 'RELEASING', 'RELEASED')
      OR (${t.receiptConfirmedBy} IS NOT NULL AND ${t.moneyInTransactionId} IS NOT NULL AND ${t.moneyInDate} IS NOT NULL)`),
    check('pledges_released', sql`(${t.status} = 'RELEASED') = (${t.releasedAt} IS NOT NULL) AND (${t.releasedAt} IS NULL OR (${t.releaseTransactionId} IS NOT NULL AND ${t.releaseSlipFileKey} IS NOT NULL))`),
  ],
);

/** The lots of a pledge (whole lots). `open` until the lot is back (or the pledge cancelled): one open pledge per lot. */
export const pledgeLots = pgTable(
  'pledge_lots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pledgeId: uuid('pledge_id').notNull().references(() => pledges.id),
    lotId: uuid('lot_id').notNull().references(() => goldLots.id),
    /** The customer loan the lot secures; null for MMGC's own stock (DV 7.083). */
    loanId: uuid('loan_id').references(() => loans.id),
    customerId: uuid('customer_id').references(() => customers.id),
    /** The lot's status before it went out; PLEDGE_RETURN puts it back. */
    statusBefore: goldLotStatusEnum('status_before').notNull(),
    grossMg: integer('gross_mg').notNull(),
    netMg: integer('net_mg').notNull(),
    open: boolean('open').notNull().default(true),
    deliveryHandoverId: uuid('delivery_handover_id').references(() => custodyHandovers.id),
    deliveredAt: ts('delivered_at'),
    returnHandoverId: uuid('return_handover_id').references(() => custodyHandovers.id),
    returnedAt: ts('returned_at'),
    /** Stage 7 · B2b: already at the institution at go-live (delivered with no hand-over). */
    opening: boolean('opening').notNull().default(false),
    /** Stage 7 · B2c: set when a confirmed part release frees this lot (it may then be collected while the pledge runs on). */
    releaseChangeId: uuid('release_change_id'),
  },
  (t) => [
    unique('pledge_lots_once').on(t.pledgeId, t.lotId),
    uniqueIndex('pledge_lots_one_open_per_lot').on(t.lotId).where(sql`${t.open}`),
    check('pledge_lots_weights', sql`${t.grossMg} > 0 AND ${t.netMg} > 0 AND ${t.netMg} <= ${t.grossMg}`),
    check('pledge_lots_loan_customer', sql`(${t.loanId} IS NULL) = (${t.customerId} IS NULL)`),
    check('pledge_lots_order', sql`(${t.deliveredAt} IS NULL) = (${t.deliveryHandoverId} IS NULL AND NOT ${t.opening}) AND (${t.returnedAt} IS NULL) = (${t.returnHandoverId} IS NULL)
      AND (${t.returnedAt} IS NULL OR ${t.deliveredAt} IS NOT NULL) AND (${t.returnedAt} IS NULL OR NOT ${t.open})`),
  ],
);

/** Append-only history of a pledge; INTEREST_ACCRUED once per pledge per day (cumulative = owed if released that day). */
export const pledgeEvents = pgTable(
  'pledge_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pledgeId: uuid('pledge_id').notNull().references(() => pledges.id),
    kind: pledgeEventKindEnum('kind').notNull(),
    onDate: date('on_date', { mode: 'string' }).notNull(),
    amountPaise: paise('amount_paise'),
    cumulativePaise: paise('cumulative_paise'),
    transactionId: uuid('transaction_id').references(() => ledgerTransactions.id),
    recordedBy: uuid('recorded_by').references(() => staff.id),
    note: text('note'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('pledge_events_pledge_idx').on(t.pledgeId, t.onDate),
    uniqueIndex('pledge_events_one_accrual_per_day').on(t.pledgeId, t.onDate).where(sql`${t.kind} = 'INTEREST_ACCRUED'`),
    check('pledge_events_accrual', sql`${t.kind} <> 'INTEREST_ACCRUED' OR (${t.amountPaise} > 0 AND ${t.cumulativePaise} >= ${t.amountPaise} AND ${t.transactionId} IS NOT NULL)`),
  ],
);

// ---------------------------------------------------------------- Stage 7 · B2 — renewals, interest paid, notices (guards in 0048)

/**
 * A renewal (DV 7.128): the gold stays, the same pledge gets a new due date (and the institution's new number, if any).
 * Recorded by the Banker with the renewal receipt, confirmed by Accounts (≠) — only then does the pledge's due date move.
 */
export const pledgeRenewals = pgTable(
  'pledge_renewals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pledgeId: uuid('pledge_id').notNull().references(() => pledges.id),
    oldDueDate: date('old_due_date', { mode: 'string' }).notNull(),
    newDueDate: date('new_due_date', { mode: 'string' }).notNull(),
    oldInstitutionPledgeNo: text('old_institution_pledge_no'),
    newInstitutionPledgeNo: text('new_institution_pledge_no'),
    receiptFileKey: text('receipt_file_key').notNull(),
    note: text('note'),
    /** Stage 7 · B2c: the approved amount change this renewal carries (DV 7.130); null = same amount. */
    changeId: uuid('change_id'),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    recordedAt: ts('recorded_at').notNull().defaultNow(),
    confirmedBy: uuid('confirmed_by').references(() => staff.id),
    confirmedAt: ts('confirmed_at'),
  },
  (t) => [
    index('pledge_renewals_pledge_idx').on(t.pledgeId),
    uniqueIndex('pledge_renewals_one_open').on(t.pledgeId).where(sql`${t.confirmedBy} IS NULL`),
    check('pledge_renewals_later', sql`${t.newDueDate} > ${t.oldDueDate}`),
    check('pledge_renewals_two_people', sql`${t.confirmedBy} IS NULL OR ${t.confirmedBy} <> ${t.recordedBy}`),
    check('pledge_renewals_confirmed', sql`(${t.confirmedBy} IS NULL) = (${t.confirmedAt} IS NULL)`),
  ],
);

/**
 * Interest paid to the institution while the pledge runs (at a renewal or when the institution asks): recorded by one
 * Accounts person with the bank reference and slip, confirmed by another; the posting clears what is owed (to_payable)
 * and books any more the institution charged as a pledge charge (extra).
 */
export const pledgeInterestPayments = pgTable(
  'pledge_interest_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pledgeId: uuid('pledge_id').notNull().references(() => pledges.id),
    paidOn: date('paid_on', { mode: 'string' }).notNull(),
    amountPaise: paise('amount_paise').notNull(),
    fromAccountId: uuid('from_account_id').notNull().references(() => ledgerAccounts.id),
    paymentRef: text('payment_ref').notNull(),
    slipFileKey: text('slip_file_key').notNull(),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    recordedAt: ts('recorded_at').notNull().defaultNow(),
    confirmedBy: uuid('confirmed_by').references(() => staff.id),
    confirmedAt: ts('confirmed_at'),
    toPayablePaise: paise('to_payable_paise'),
    extraPaise: paise('extra_paise'),
    transactionId: uuid('transaction_id').references(() => ledgerTransactions.id),
  },
  (t) => [
    index('pledge_interest_payments_pledge_idx').on(t.pledgeId),
    uniqueIndex('pledge_interest_payments_one_open').on(t.pledgeId).where(sql`${t.confirmedBy} IS NULL`),
    check('pledge_interest_payments_amount', sql`${t.amountPaise} > 0`),
    check('pledge_interest_payments_two_people', sql`${t.confirmedBy} IS NULL OR ${t.confirmedBy} <> ${t.recordedBy}`),
    check('pledge_interest_payments_confirmed', sql`(${t.confirmedBy} IS NULL) = (${t.transactionId} IS NULL)
      AND (${t.confirmedBy} IS NULL) = (${t.toPayablePaise} IS NULL) AND (${t.confirmedBy} IS NULL) = (${t.extraPaise} IS NULL)
      AND (${t.toPayablePaise} IS NULL OR ${t.toPayablePaise} + ${t.extraPaise} = ${t.amountPaise})`),
  ],
);

/**
 * A notice (auction / demand, DV 7.132) or a margin call (DV 7.134, 7.135) from the institution, forwarded by the member
 * as a photo. A margin call carries its shortfall, MMGC's deadline and the options with their costs; an MD chooses one
 * (DECIDED); the Banker closes it with what was done (RESOLVED).
 */
export const pledgeNotices = pgTable(
  'pledge_notices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pledgeId: uuid('pledge_id').notNull().references(() => pledges.id),
    kind: pledgeNoticeKindEnum('kind').notNull(),
    status: pledgeNoticeStatusEnum('status').notNull().default('OPEN'),
    receivedOn: date('received_on', { mode: 'string' }).notNull(),
    photoFileKey: text('photo_file_key').notNull(),
    summary: text('summary').notNull(),
    institutionDeadline: date('institution_deadline', { mode: 'string' }),
    deadline: date('deadline', { mode: 'string' }),
    shortfallPaise: paise('shortfall_paise'),
    /** [{ option, costPaise, note }] — the ways to meet a margin call, with their costs (DV 7.134). */
    options: jsonb('options'),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    recordedAt: ts('recorded_at').notNull().defaultNow(),
    chosenOption: marginCallOptionEnum('chosen_option'),
    chosenBy: uuid('chosen_by').references(() => staff.id),
    chosenAt: ts('chosen_at'),
    choiceReason: text('choice_reason'),
    resolvedBy: uuid('resolved_by').references(() => staff.id),
    resolvedAt: ts('resolved_at'),
    resolution: text('resolution'),
  },
  (t) => [
    index('pledge_notices_pledge_idx').on(t.pledgeId),
    index('pledge_notices_open_idx').on(t.status),
    check('pledge_notices_margin_call', sql`(${t.kind} = 'MARGIN_CALL') = (${t.deadline} IS NOT NULL AND ${t.shortfallPaise} IS NOT NULL AND ${t.options} IS NOT NULL)`),
    check('pledge_notices_decided', sql`(${t.chosenBy} IS NULL) = (${t.chosenOption} IS NULL) AND (${t.chosenBy} IS NULL) = (${t.chosenAt} IS NULL)
      AND (${t.kind} = 'MARGIN_CALL' OR ${t.chosenBy} IS NULL)`),
    check('pledge_notices_resolved', sql`(${t.resolvedBy} IS NULL) = (${t.resolvedAt} IS NULL) AND (${t.resolvedBy} IS NULL) = (${t.status} <> 'RESOLVED')
      AND (${t.status} = 'OPEN') = (${t.chosenBy} IS NULL AND ${t.resolvedBy} IS NULL)
      AND (${t.kind} = 'NOTICE' OR ${t.resolvedBy} IS NULL OR ${t.chosenBy} IS NOT NULL)`),
  ],
);

// ---------------------------------------------------------------- Stage 7 · B2b — opening pledges (guards in 0049)

/**
 * A pledge running at go-live (DV 7.356–7.360): the Banker lists it from the old register with the institution's statement
 * (the statement wins — DV 7.357), Accounts confirms it (≠), the OH signs any differences, an MD signs it off. Sign-off makes
 * the pledge (same id), the lots of the imported loans at the institution and the opening balances.
 */
export const pledgeOpenings = pgTable(
  'pledge_openings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    status: pledgeOpeningStatusEnum('status').notNull().default('REGISTERED'),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    memberId: uuid('member_id').notNull().references(() => ipmMembers.id),
    institutionBranchId: uuid('institution_branch_id').notNull().references(() => institutionBranches.id),
    institutionPledgeNo: text('institution_pledge_no').notNull(),
    receiptDate: date('receipt_date', { mode: 'string' }).notNull(),
    amountPaise: paise('amount_paise').notNull(),
    rateBpsPerYear: integer('rate_bps_per_year').notNull(),
    interestMethod: pledgeInterestMethodEnum('interest_method').notNull(),
    minimumDays: integer('minimum_days').notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    goLiveDate: date('go_live_date', { mode: 'string' }).notNull(),
    accruedPaise: paise('accrued_paise').notNull(),
    statementFileKey: text('statement_file_key').notNull(),
    /** [{ loanId, grossMg, netMg }] — the imported loans whose gold is in this pledge, weights from the statement. */
    lines: jsonb('lines').notNull(),
    registerNote: text('register_note'),
    registeredBy: uuid('registered_by').notNull().references(() => staff.id),
    registeredAt: ts('registered_at').notNull().defaultNow(),
    confirmedBy: uuid('confirmed_by').references(() => staff.id),
    confirmedAt: ts('confirmed_at'),
    /** What differed between the old register and the institution's statement (the statement wins); the OH signs it. */
    differences: text('differences'),
    differencesSignedBy: uuid('differences_signed_by').references(() => staff.id),
    differencesSignedAt: ts('differences_signed_at'),
    signedOffBy: uuid('signed_off_by').references(() => staff.id),
    signedOffAt: ts('signed_off_at'),
    rejectedBy: uuid('rejected_by').references(() => staff.id),
    rejectReason: text('reject_reason'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('pledge_openings_status_idx').on(t.status),
    check('pledge_openings_amounts', sql`${t.amountPaise} > 0 AND ${t.accruedPaise} >= 0 AND ${t.rateBpsPerYear} BETWEEN 1 AND 10000 AND ${t.minimumDays} >= 0
      AND ${t.dueDate} > ${t.receiptDate} AND ${t.goLiveDate} >= ${t.receiptDate}`),
    check('pledge_openings_people', sql`(${t.confirmedBy} IS NULL OR ${t.confirmedBy} <> ${t.registeredBy})
      AND (${t.signedOffBy} IS NULL OR ${t.signedOffBy} NOT IN (${t.registeredBy}, ${t.confirmedBy}))`),
    check('pledge_openings_flow', sql`(${t.status} = 'REGISTERED') = (${t.confirmedBy} IS NULL AND ${t.rejectedBy} IS NULL)
      AND (${t.status} = 'SIGNED_OFF') = (${t.signedOffBy} IS NOT NULL)
      AND (${t.status} <> 'SIGNED_OFF' OR length(trim(coalesce(${t.differences}, ''))) = 0 OR ${t.differencesSignedBy} IS NOT NULL)
      AND (${t.status} = 'REJECTED') = (${t.rejectedBy} IS NOT NULL)`),
  ],
);

// ------------------------------------------------------------- Stage 7 · B2c — principal changes, complaints (0050)

/**
 * A change to what is borrowed on an ACTIVE pledge (DV 7.130, 7.153), approved by its request (PLEDGE_AMOUNT_CHANGE /
 * PLEDGE_PART_RELEASE) before the money moves. AMOUNT_CHANGE is confirmed with the renewal that carries it; PART_RELEASE
 * is paid by one Accounts person and confirmed by another. Confirmation posts PLEDGE_PRINCIPAL_CHANGE and records the
 * interest owed to the effective day (carried forward; interest then runs on the new amount from that day).
 */
export const pledgeChanges = pgTable(
  'pledge_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pledgeId: uuid('pledge_id').notNull().references(() => pledges.id),
    kind: pledgeChangeKindEnum('kind').notNull(),
    oldPrincipalPaise: paise('old_principal_paise').notNull(),
    newPrincipalPaise: paise('new_principal_paise').notNull(),
    lotIds: uuid('lot_ids').array().notNull().default(sql`'{}'::uuid[]`),
    reason: text('reason').notNull(),
    requestId: uuid('request_id').notNull().references(() => requests.id),
    raisedBy: uuid('raised_by').notNull().references(() => staff.id),
    raisedAt: ts('raised_at').notNull().defaultNow(),
    effectiveDate: date('effective_date', { mode: 'string' }),
    accountId: uuid('account_id').references(() => ledgerAccounts.id),
    paymentRef: text('payment_ref'),
    slipFileKey: text('slip_file_key'),
    paidBy: uuid('paid_by').references(() => staff.id),
    confirmedBy: uuid('confirmed_by').references(() => staff.id),
    confirmedAt: ts('confirmed_at'),
    carriedInterestPaise: paise('carried_interest_paise'),
    transactionId: uuid('transaction_id').references(() => ledgerTransactions.id),
    cancelledBy: uuid('cancelled_by').references(() => staff.id),
    cancelledAt: ts('cancelled_at'),
  },
  (t) => [
    index('pledge_changes_pledge_idx').on(t.pledgeId),
    uniqueIndex('pledge_changes_one_open').on(t.pledgeId).where(sql`${t.confirmedAt} IS NULL AND ${t.cancelledAt} IS NULL`),
    check('pledge_changes_amounts', sql`${t.oldPrincipalPaise} > 0 AND ${t.newPrincipalPaise} > 0 AND ${t.newPrincipalPaise} <> ${t.oldPrincipalPaise}
      AND (${t.kind} <> 'PART_RELEASE' OR (${t.newPrincipalPaise} < ${t.oldPrincipalPaise} AND cardinality(${t.lotIds}) >= 1))
      AND (${t.kind} <> 'AMOUNT_CHANGE' OR cardinality(${t.lotIds}) = 0)`),
    check('pledge_changes_reason', sql`length(trim(${t.reason})) >= 3`),
    check('pledge_changes_confirmed', sql`(${t.confirmedAt} IS NULL) = (${t.confirmedBy} IS NULL) AND (${t.confirmedAt} IS NULL) = (${t.transactionId} IS NULL)
      AND (${t.confirmedAt} IS NULL) = (${t.carriedInterestPaise} IS NULL) AND (${t.confirmedAt} IS NULL OR (${t.effectiveDate} IS NOT NULL AND ${t.accountId} IS NOT NULL))
      AND NOT (${t.confirmedAt} IS NOT NULL AND ${t.cancelledAt} IS NOT NULL) AND (${t.cancelledAt} IS NULL) = (${t.cancelledBy} IS NULL)`),
    check('pledge_changes_part_paid', sql`${t.kind} <> 'PART_RELEASE' OR ((${t.paidBy} IS NULL) = (${t.paymentRef} IS NULL) AND (${t.paidBy} IS NULL) = (${t.slipFileKey} IS NULL)
      AND (${t.paidBy} IS NULL OR ${t.effectiveDate} IS NOT NULL) AND (${t.confirmedBy} IS NULL OR (${t.paidBy} IS NOT NULL AND ${t.confirmedBy} <> ${t.paidBy})))`),
  ],
);

/**
 * DV 7.145: a jewel missing or damaged when gold came back from an institution. The lot is frozen (the customer's closing
 * waits); the OH and MDs are told; the Banker writes the complaint letter the same day, an MD approves it (no Legal role
 * in MMGC-360 — the MD stands in), the Banker records it sent, an MD records how it was resolved.
 */
export const pledgeComplaints = pgTable(
  'pledge_complaints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pledgeId: uuid('pledge_id').notNull().references(() => pledges.id),
    lotId: uuid('lot_id').notNull().references(() => goldLots.id),
    kind: pledgeComplaintKindEnum('kind').notNull(),
    status: pledgeComplaintStatusEnum('status').notNull().default('LETTER_TO_APPROVE'),
    description: text('description').notNull(),
    photoFileKey: text('photo_file_key'),
    letterText: text('letter_text').notNull(),
    freezeId: uuid('freeze_id'),
    raisedBy: uuid('raised_by').notNull().references(() => staff.id),
    raisedAt: ts('raised_at').notNull().defaultNow(),
    letterApprovedBy: uuid('letter_approved_by').references(() => staff.id),
    letterApprovedAt: ts('letter_approved_at'),
    sentBy: uuid('sent_by').references(() => staff.id),
    sentOn: date('sent_on', { mode: 'string' }),
    resolvedBy: uuid('resolved_by').references(() => staff.id),
    resolvedAt: ts('resolved_at'),
    resolution: text('resolution'),
  },
  (t) => [
    index('pledge_complaints_pledge_idx').on(t.pledgeId),
    check('pledge_complaints_text', sql`length(trim(${t.description})) >= 3 AND length(trim(${t.letterText})) >= 10`),
    check('pledge_complaints_flow', sql`(${t.status} = 'LETTER_TO_APPROVE') = (${t.letterApprovedBy} IS NULL)
      AND (${t.letterApprovedBy} IS NULL OR ${t.letterApprovedBy} <> ${t.raisedBy})
      AND (${t.status} IN ('SENT', 'RESOLVED')) = (${t.sentBy} IS NOT NULL AND ${t.sentOn} IS NOT NULL)
      AND (${t.status} = 'RESOLVED') = (${t.resolvedBy} IS NOT NULL AND length(trim(coalesce(${t.resolution}, ''))) >= 3)`),
  ],
);

/**
 * DV 7.037 / 7.039: each period, the list of pledges in an IPM member's name (a snapshot at the period end), sent to the
 * member on WhatsApp by the Banker and signed back (CONFIRMED with the signed copy) or disputed (an MD is told). One per
 * member per period. The lines never change; the status only moves forward (DB guard).
 */
export const ipmMemberStatements = pgTable(
  'ipm_member_statements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberId: uuid('member_id').notNull().references(() => ipmMembers.id),
    periodFrom: date('period_from', { mode: 'string' }).notNull(),
    periodTo: date('period_to', { mode: 'string' }).notNull(),
    /** ipmStatementLineSchema[]. */
    lines: jsonb('lines').notNull(),
    totalPaise: paise('total_paise').notNull(),
    status: ipmStatementStatusEnum('status').notNull().default('TO_SEND'),
    generatedAt: ts('generated_at').notNull().defaultNow(),
    sentBy: uuid('sent_by').references(() => staff.id),
    sentAt: ts('sent_at'),
    answeredBy: uuid('answered_by').references(() => staff.id),
    answeredAt: ts('answered_at'),
    signedFileKey: text('signed_file_key'),
    note: text('note'),
  },
  (t) => [
    uniqueIndex('ipm_member_statements_period_uq').on(t.memberId, t.periodFrom),
    check('ipm_member_statements_period', sql`${t.periodTo} >= ${t.periodFrom}`),
    check('ipm_member_statements_total', sql`${t.totalPaise} >= 0`),
    check('ipm_member_statements_flow', sql`(${t.status} = 'TO_SEND') = (${t.sentBy} IS NULL)
      AND (${t.sentBy} IS NULL) = (${t.sentAt} IS NULL)
      AND (${t.status} IN ('CONFIRMED', 'DISPUTED')) = (${t.answeredBy} IS NOT NULL AND ${t.answeredAt} IS NOT NULL)
      AND (${t.status} <> 'CONFIRMED' OR ${t.signedFileKey} IS NOT NULL)
      AND (${t.status} <> 'DISPUTED' OR length(trim(coalesce(${t.note}, ''))) >= 3)`),
  ],
);

/**
 * Stage 7 · C (DV 7.160–7.165): the morning's release / move recommendations. The figures never change; an OPEN one is
 * dismissed with a reason (the saving lost is reported monthly), done (the pledge was released / moved) or superseded
 * by a later morning's. At most one OPEN per pledge and kind (DB).
 */
export const optimiserRecommendations = pgTable(
  'optimiser_recommendations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runDate: date('run_date', { mode: 'string' }).notNull(),
    kind: optimiserRecKindEnum('kind').notNull(),
    pledgeId: uuid('pledge_id').notNull().references(() => pledges.id),
    toInstitutionBranchId: uuid('to_institution_branch_id').references(() => institutionBranches.id),
    rateBps: integer('rate_bps').notNull(),
    toRateBps: integer('to_rate_bps'),
    monthlySavingPaise: paise('monthly_saving_paise').notNull(),
    cashNeededPaise: paise('cash_needed_paise').notNull(),
    status: optimiserRecStatusEnum('status').notNull().default('OPEN'),
    dismissedBy: uuid('dismissed_by').references(() => staff.id),
    dismissedAt: ts('dismissed_at'),
    dismissReason: text('dismiss_reason'),
    closedAt: ts('closed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('optimiser_recommendations_open_uq').on(t.pledgeId, t.kind).where(sql`${t.status} = 'OPEN'`),
    index('optimiser_recommendations_run_idx').on(t.runDate),
    check('optimiser_recommendations_move', sql`(${t.kind} = 'MOVE') = (${t.toInstitutionBranchId} IS NOT NULL AND ${t.toRateBps} IS NOT NULL)`),
    check('optimiser_recommendations_money', sql`${t.cashNeededPaise} >= 0`),
    check('optimiser_recommendations_dismissed', sql`(${t.status} = 'DISMISSED') = (${t.dismissedBy} IS NOT NULL AND ${t.dismissedAt} IS NOT NULL AND length(trim(coalesce(${t.dismissReason}, ''))) >= 3)
      AND (${t.status} IN ('DONE', 'SUPERSEDED')) = (${t.closedAt} IS NOT NULL)`),
  ],
);
