// Stage 7 · A — IPM members, their bank accounts, institutions, institution branches (each an INSTITUTION custody
// location), rate cards. Guards appended to the generated migration (0046).
import { sql } from 'drizzle-orm';
import { bigint, check, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { INSTITUTION_FLAGS, INSTITUTION_STATUSES, INSTITUTION_TYPES, IPM_MEMBER_STATUSES } from '@mmgc/domain';
import { customers } from './customers';
import { custodyLocations } from './gold';
import { ledgerAccounts } from './ledger';
import { branches, staff } from './org';
import { requests } from './workflow';

export const institutionTypeEnum = pgEnum('institution_type', INSTITUTION_TYPES);
export const ipmMemberStatusEnum = pgEnum('ipm_member_status', IPM_MEMBER_STATUSES);
export const institutionStatusEnum = pgEnum('institution_status', INSTITUTION_STATUSES);
export const institutionFlagEnum = pgEnum('institution_flag', INSTITUTION_FLAGS);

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
