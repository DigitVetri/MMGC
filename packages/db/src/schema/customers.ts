import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import {
  AADHAAR_QR_STATUSES, COMPLAINT_CATEGORIES, COMPLAINT_STATUSES, CUSTOMER_EVENT_KINDS, CUSTOMER_LANGUAGES,
  CUSTOMER_SOURCES, GENDERS, KYC_KINDS, MOBILE_MATCH_RESULTS, REFERRAL_PARTNER_TYPES, RISK_FLAGS,
} from '@mmgc/domain';
import { importBatches } from './imports';
import { branches, staff } from './org';

export const genderEnum = pgEnum('gender', GENDERS);
export const customerLanguageEnum = pgEnum('customer_language', CUSTOMER_LANGUAGES);
export const aadhaarQrStatusEnum = pgEnum('aadhaar_qr_status', AADHAAR_QR_STATUSES);
export const mobileMatchEnum = pgEnum('mobile_match', MOBILE_MATCH_RESULTS);
export const customerSourceEnum = pgEnum('customer_source', CUSTOMER_SOURCES);
export const kycKindEnum = pgEnum('kyc_kind', KYC_KINDS);
export const referralPartnerTypeEnum = pgEnum('referral_partner_type', REFERRAL_PARTNER_TYPES);
export const complaintStatusEnum = pgEnum('complaint_status', COMPLAINT_STATUSES);
export const complaintCategoryEnum = pgEnum('complaint_category', COMPLAINT_CATEGORIES);
export const customerEventKindEnum = pgEnum('customer_event_kind', CUSTOMER_EVENT_KINDS);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();
const updatedAt = () => ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date());
const MOBILE_RE = `'^[6-9][0-9]{9}$'`;
const RISK_FLAG_LIST = RISK_FLAGS.map((f) => `'${f}'`).join(', ');

/** Named counters with a row-locked increment (UPDATE … RETURNING). Row 'customer.cid' is created by the migration. */
export const counters = pgTable(
  'counters',
  {
    name: text('name').primaryKey(),
    nextValue: bigint('next_value', { mode: 'number' }).notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [check('counters_positive', sql`${t.nextValue} >= 1`)],
);

export const referralPartners = pgTable(
  'referral_partners',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    phone: text('phone'),
    type: referralPartnerTypeEnum('type').notNull(),
    /** Placeholder until commissions are paid in Stage 8, e.g. { kind: 'PERCENT_OF_PRINCIPAL', bps: 50 }. */
    commissionRule: jsonb('commission_rule'),
    notes: text('notes').notNull().default(''),
    active: boolean('active').notNull().default(true),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('referral_partners_phone', sql.raw(`phone IS NULL OR phone ~ ${MOBILE_RE}`)),
    check('referral_partners_name', sql`length(trim(${t.name})) > 0`),
  ],
);

export const customers = pgTable(
  'customers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cid: text('cid').notNull().unique(),
    /** S.No from MMGC's sheets, kept as written. */
    legacySno: text('legacy_sno'),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    fullName: text('full_name').notNull(),
    /** normaliseName(fullName) — for search and duplicate checks. */
    nameNormalised: text('name_normalised').notNull(),
    nickname: text('nickname'),
    /** Name exactly as on the Aadhaar (QR or card). */
    aadhaarName: text('aadhaar_name'),
    careOf: text('care_of'),
    dob: date('dob', { mode: 'string' }),
    gender: genderEnum('gender'),
    address: text('address').notNull().default(''),
    pincode: text('pincode'),
    /** Only the last 4 Aadhaar digits live here; the full number (if typed) is in kyc_secrets. */
    aadhaarLast4: text('aadhaar_last4'),
    aadhaarQrStatus: aadhaarQrStatusEnum('aadhaar_qr_status').notNull().default('NOT_SCANNED'),
    aadhaarQrScannedAt: ts('aadhaar_qr_scanned_at'),
    preferredLanguage: customerLanguageEnum('preferred_language').notNull().default('ta'),
    referralPartnerId: uuid('referral_partner_id').references(() => referralPartners.id),
    riskFlags: text('risk_flags').array().notNull().default(sql`'{}'::text[]`),
    /** Reason typed when staff confirmed "this is a different person" past a duplicate warning. */
    duplicateOverrideReason: text('duplicate_override_reason'),
    source: customerSourceEnum('source').notNull().default('NATIVE'),
    importBatchId: uuid('import_batch_id').references(() => importBatches.id),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** Optimistic concurrency for edits (StaleEditError). */
    version: integer('version').notNull().default(1),
    /** Consent to marketing messages (Stage 7 win-back). Off unless the customer said yes; when and how is recorded. */
    marketingOptIn: boolean('marketing_opt_in').notNull().default(false),
    marketingOptInAt: ts('marketing_opt_in_at'),
    /** Where the consent was given, e.g. 'REGISTRATION', 'CALL', 'WHATSAPP'. */
    marketingOptInSource: text('marketing_opt_in_source'),
  },
  (t) => [
    check('customers_cid_format', sql`${t.cid} ~ '^CID[0-9]{4,}$'`),
    check('customers_aadhaar_last4', sql`${t.aadhaarLast4} IS NULL OR ${t.aadhaarLast4} ~ '^[0-9]{4}$'`),
    check('customers_pincode', sql`${t.pincode} IS NULL OR ${t.pincode} ~ '^[1-9][0-9]{5}$'`),
    check('customers_name', sql`length(trim(${t.fullName})) > 0`),
    check('customers_import_source', sql`(${t.source} = 'IMPORT') = (${t.importBatchId} IS NOT NULL)`),
    check('customers_risk_flags', sql.raw(`risk_flags <@ ARRAY[${RISK_FLAG_LIST}]::text[]`)),
    check('customers_marketing_opt_in', sql`NOT ${t.marketingOptIn} OR (${t.marketingOptInAt} IS NOT NULL AND ${t.marketingOptInSource} IS NOT NULL)`),
    index('customers_branch_idx').on(t.branchId),
    index('customers_name_idx').on(t.nameNormalised),
    index('customers_dob_idx').on(t.dob),
    index('customers_last4_dob_idx').on(t.aadhaarLast4, t.dob),
  ],
);

export const customerPhones = pgTable(
  'customer_phones',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    phone: text('phone').notNull(),
    /** lookupHash('PHONE', phone) — search by phone without putting it in URLs or logs. */
    phoneHash: text('phone_hash').notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
    whatsapp: boolean('whatsapp').notNull().default(false),
    aadhaarMatch: mobileMatchEnum('aadhaar_match').notNull().default('UNCHECKED'),
    label: text('label'),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: createdAt(),
  },
  (t) => [
    check('customer_phones_format', sql.raw(`phone ~ ${MOBILE_RE}`)),
    check('customer_phones_hash', sql`${t.phoneHash} ~ '^[0-9a-f]{64}$'`),
    unique('customer_phones_customer_phone').on(t.customerId, t.phone),
    uniqueIndex('customer_phones_one_primary').on(t.customerId).where(sql`${t.isPrimary}`),
    index('customer_phones_hash_idx').on(t.phoneHash),
  ],
);

/** KYC vault: AES-256-GCM v2 ciphertext bound to (customer id, kind). Only kyc.reveal (Compliance) decrypts. */
export const kycSecrets = pgTable(
  'kyc_secrets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    kind: kycKindEnum('kind').notNull(),
    /** encryptSecret(value, vaultAad(customerId, kind)) — "v2.…" */
    ciphertext: text('ciphertext').notNull(),
    last4: text('last4').notNull(),
    /** lookupHash(kind, value) — duplicate checks without decrypting. */
    lookupHash: text('lookup_hash').notNull(),
    /** BANK_ACCOUNT only (not secret). */
    ifsc: text('ifsc'),
    bankName: text('bank_name'),
    /** UPI_ID only (decision Q5): the handle after '@' (the bank / app, not secret), shown with last4 as a mask. */
    upiHandle: text('upi_handle'),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: createdAt(),
    /** Set when a newer value of the same kind replaces this one (history kept). */
    supersededAt: ts('superseded_at'),
  },
  (t) => [
    check('kyc_secrets_v2', sql`${t.ciphertext} LIKE 'v2.%'`),
    // ::text comparisons: UPI_ID is added to the enum in the same migration (a new enum value cannot be cast there).
    check('kyc_secrets_last4', sql`(${t.kind}::text = 'PAN' AND ${t.last4} ~ '^[0-9]{3}[A-Z]$')
      OR (${t.kind}::text = 'UPI_ID' AND ${t.last4} ~ '^[a-z0-9._-]{1,4}$')
      OR (${t.kind}::text NOT IN ('PAN', 'UPI_ID') AND ${t.last4} ~ '^[0-9]{4}$')`),
    check('kyc_secrets_upi_handle', sql`(${t.kind}::text = 'UPI_ID') = (${t.upiHandle} IS NOT NULL)
      AND (${t.upiHandle} IS NULL OR ${t.upiHandle} ~ '^[a-z][a-z0-9]{1,63}$')`),
    check('kyc_secrets_ifsc', sql`${t.ifsc} IS NULL OR (${t.kind} = 'BANK_ACCOUNT' AND ${t.ifsc} ~ '^[A-Z]{4}0[A-Z0-9]{6}$')`),
    check('kyc_secrets_hash', sql`${t.lookupHash} ~ '^[0-9a-f]{64}$'`),
    // One current AADHAAR and one current PAN per customer; several bank accounts and UPI ids are allowed.
    uniqueIndex('kyc_secrets_one_current').on(t.customerId, t.kind).where(sql`${t.supersededAt} IS NULL AND ${t.kind} IN ('AADHAAR', 'PAN')`),
    index('kyc_secrets_lookup_idx').on(t.kind, t.lookupHash),
    index('kyc_secrets_customer_idx').on(t.customerId),
  ],
);

export const nominees = pgTable(
  'nominees',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    name: text('name').notNull(),
    relation: text('relation').notNull(),
    phone: text('phone'),
    dob: date('dob', { mode: 'string' }),
    address: text('address').notNull().default(''),
    /** Share in basis points: 100% = 10000. The service keeps the customer's total at or under 10000. */
    shareBps: integer('share_bps').notNull().default(10000),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('nominees_share', sql`${t.shareBps} BETWEEN 1 AND 10000`),
    check('nominees_phone', sql.raw(`phone IS NULL OR phone ~ ${MOBILE_RE}`)),
    index('nominees_customer_idx').on(t.customerId),
  ],
);

export const complaints = pgTable(
  'complaints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    category: complaintCategoryEnum('category').notNull(),
    description: text('description').notNull(),
    ownerStaffId: uuid('owner_staff_id').references(() => staff.id),
    /** Business date (IST) by which it should be resolved; overdue goes to My actions. */
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    status: complaintStatusEnum('status').notNull().default('OPEN'),
    resolution: text('resolution'),
    resolvedBy: uuid('resolved_by').references(() => staff.id),
    resolvedAt: ts('resolved_at'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('complaints_description', sql`length(trim(${t.description})) > 0`),
    check('complaints_resolution', sql`${t.status} IN ('OPEN', 'IN_PROGRESS') OR (${t.resolution} IS NOT NULL AND ${t.resolvedBy} IS NOT NULL AND ${t.resolvedAt} IS NOT NULL)`),
    index('complaints_customer_idx').on(t.customerId),
    index('complaints_open_due_idx').on(t.dueDate).where(sql`${t.status} IN ('OPEN', 'IN_PROGRESS')`),
  ],
);

export const customerNotes = pgTable(
  'customer_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    body: text('body').notNull(),
    pinned: boolean('pinned').notNull().default(false),
    authorStaffId: uuid('author_staff_id').notNull().references(() => staff.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('customer_notes_body', sql`length(trim(${t.body})) BETWEEN 1 AND 4000`),
    index('customer_notes_customer_idx').on(t.customerId, t.createdAt),
  ],
);

export const noteMentions = pgTable(
  'note_mentions',
  {
    noteId: uuid('note_id').notNull().references(() => customerNotes.id, { onDelete: 'cascade' }),
    staffId: uuid('staff_id').notNull().references(() => staff.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.noteId, t.staffId] }), index('note_mentions_staff_idx').on(t.staffId)],
);

/** Append-only customer timeline (DB trigger rejects UPDATE/DELETE/TRUNCATE). `summary` never holds full KYC values. */
export const customerEvents = pgTable(
  'customer_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    kind: customerEventKindEnum('kind').notNull(),
    at: ts('at').notNull().defaultNow(),
    actorStaffId: uuid('actor_staff_id').references(() => staff.id),
    /** Optional link to the thing the event is about (document, note, complaint, import_batch …). */
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    /** Small, non-secret details for the timeline line (passed through toAuditJson). */
    summary: jsonb('summary').notNull().default({}),
  },
  (t) => [index('customer_events_customer_idx').on(t.customerId, t.at)],
);
