import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid, type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  APPRAISAL_STATUSES, CUSTODY_LOCATION_KINDS, GOLD_LOT_LOCATIONS, GOLD_LOT_OWNER_KINDS, GOLD_LOT_STATUSES, PURITY_TEST_METHODS,
} from '@mmgc/domain';
import { customers } from './customers';
import { goldRates } from './lending';
import { branches, staff } from './org';
import { requests } from './workflow';

export const appraisalStatusEnum = pgEnum('appraisal_status', APPRAISAL_STATUSES);
export const purityTestMethodEnum = pgEnum('purity_test_method', PURITY_TEST_METHODS);
export const goldLotOwnerKindEnum = pgEnum('gold_lot_owner_kind', GOLD_LOT_OWNER_KINDS);
export const goldLotStatusEnum = pgEnum('gold_lot_status', GOLD_LOT_STATUSES);
export const goldLotLocationEnum = pgEnum('gold_lot_location', GOLD_LOT_LOCATIONS);
/** Stage 4 (here, not in custody.ts, so gold_lots can reference it without a module cycle). */
export const custodyLocationKindEnum = pgEnum('custody_location_kind', CUSTODY_LOCATION_KINDS);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const HEX64 = `'^[0-9a-f]{64}$'`;

// Stage 4 (contracts).
/**
 * Places that hold gold: one COUNTER per branch (seeded for every branch; ensureCounterLocation for new ones), the
 * branch's LOCKERs (track B), INSTITUTION rows (Stage 7 — refused by the insert guard until then). Never deleted;
 * deactivated only when no lot is there (guard). Branch, kind and code never change.
 */
export const custodyLocations = pgTable(
  'custody_locations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    kind: custodyLocationKindEnum('kind').notNull(),
    /** e.g. COUNTER, L1, STRONGROOM-2 (unique per branch). */
    code: text('code').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    /** Null for seeded counters. */
    createdBy: uuid('created_by').references(() => staff.id),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    unique('custody_locations_branch_code').on(t.branchId, t.code),
    uniqueIndex('custody_locations_one_counter').on(t.branchId).where(sql`${t.kind} = 'COUNTER'`),
    check('custody_locations_code', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'`),
    check('custody_locations_name', sql`length(trim(${t.name})) BETWEEN 1 AND 60`),
  ],
);

/**
 * The gold held for one loan (or a stock / pledge lot). No packet, seal or QR label (decided 28 Nov 2026): the lot is
 * found by its lot number, its loan or its customer, and checked at every hand-over against the reference weight and
 * reference photos. A loan points to its lot (loans.gold_lot_id), so a renewal can move the same gold to the new loan.
 * Never deleted (DB guard). Stage 4: its place (location, location_id, holder), frozen flag, reference, status and owner
 * are a cache that only the custody kernel changes, in the same transaction as the append-only row that explains it
 * (custody_events / gold_lot_freezes / approved unfreeze / gold_lot_changes) — gold_lots_custody_guard; at commit the
 * place must equal the to-side of the lot's last event and seq 1 must be INTAKE / OPENING / COLLECTION (deferred trigger).
 */
export const goldLots = pgTable(
  'gold_lots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** LOT000001 — counter `gold.lot` (nextGoldLotNo). */
    lotNo: text('lot_no').notNull().unique(),
    ownerKind: goldLotOwnerKindEnum('owner_kind').notNull(),
    /** The customer whose gold it is (LOAN lots). */
    customerId: uuid('customer_id').references(() => customers.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    status: goldLotStatusEnum('status').notNull().default('UNDER_LOAN'),
    /** Reference totals set at booking (Σ jewels); changed only by an approved event (3b part release). */
    referenceGrossMg: integer('reference_gross_mg').notNull(),
    referenceNetMg: integer('reference_net_mg').notNull(),
    /** S3 keys of the reference photos of the whole lot (taken at booking). */
    referencePhotoKeys: text('reference_photo_keys').array().notNull().default(sql`'{}'::text[]`),
    location: goldLotLocationEnum('location').notNull().default('COUNTER'),
    /** Unused (Stage 4 names the place with location_id). */
    locationRef: text('location_ref'),
    /** Stage 4: the counter / locker row (COUNTER and LOCKER only). */
    locationId: uuid('location_id').references(() => custodyLocations.id),
    /** Stage 4: the seq of the lot's last custody event (gap-free; trigger-checked). */
    lastEventSeq: integer('last_event_seq').notNull().default(0),
    holderStaffId: uuid('holder_staff_id').references(() => staff.id),
    /** Frozen gold cannot be released, pledged or moved (hard block, Stage 4). */
    frozen: boolean('frozen').notNull().default(false),
    frozenReason: text('frozen_reason'),
    frozenAt: ts('frozen_at'),
    frozenBy: uuid('frozen_by').references(() => staff.id),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    check('gold_lots_lot_no', sql`${t.lotNo} ~ '^LOT[0-9]{6,}$'`),
    check('gold_lots_weights', sql`${t.referenceNetMg} > 0 AND ${t.referenceNetMg} <= ${t.referenceGrossMg}`),
    check('gold_lots_frozen', sql`${t.frozen} = (${t.frozenReason} IS NOT NULL AND ${t.frozenAt} IS NOT NULL)`),
    check('gold_lots_frozen_reason', sql`${t.frozenReason} IS NULL OR length(trim(${t.frozenReason})) > 0`),
    check('gold_lots_loan_customer', sql`${t.ownerKind} <> 'LOAN' OR ${t.customerId} IS NOT NULL`),
    // Stage 5: a takeover lot is the customer's gold (::text — TAKEOVER is added to the enum in the same migration).
    check('gold_lots_takeover_customer', sql`${t.ownerKind}::text <> 'TAKEOVER' OR ${t.customerId} IS NOT NULL`),
    // Stage 4: a counter / locker is a row; a person on the move is the holder; IN_TRANSIT is never written (§9.3 —
    // "in transit" = location STAFF). Added in 0021 after the backfill (0020 cannot add them over 3a rows).
    check('gold_lots_location_row', sql`(${t.location} IN ('COUNTER', 'LOCKER')) = (${t.locationId} IS NOT NULL)`),
    check('gold_lots_staff_holder', sql`${t.location} <> 'STAFF' OR ${t.holderStaffId} IS NOT NULL`),
    check('gold_lots_not_in_transit', sql`${t.status} <> 'IN_TRANSIT'`),
    check('gold_lots_last_event_seq', sql`${t.lastEventSeq} >= 0`),
    index('gold_lots_location_idx').on(t.locationId),
    index('gold_lots_holder_idx').on(t.holderStaffId),
    index('gold_lots_customer_idx').on(t.customerId),
    index('gold_lots_branch_idx').on(t.branchId, t.status),
  ],
);

/**
 * One appraisal of a customer's jewels (PDF §7.1, §9.2). DRAFT while jewels are added; COMPLETED stores the valuation
 * at the day's APPROVED gold rate and the eligibility under every active scheme; USED once a request uses it (locked).
 * USED goes back to COMPLETED (reuse) or CANCELLED only while no loan references it and every request on it is
 * RETURNED / REJECTED / CANCELLED (DB guard appraisals_guard).
 * Operations hand-off: requested_by = the Operations person who asked for it (requestAppraisal); appraiser_staff_id is
 * empty until an appraiser takes it (DRAFT only) and is the appraiser of record from then on.
 */
export const appraisals = pgTable(
  'appraisals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    status: appraisalStatusEnum('status').notNull().default('DRAFT'),
    /** The appraiser of record (null only while a requested appraisal is waiting in the queue, DRAFT). */
    appraiserStaffId: uuid('appraiser_staff_id').references(() => staff.id),
    /** Operations person who queued it (requestAppraisal); null when the appraiser started it directly. */
    requestedBy: uuid('requested_by').references(() => staff.id),
    /** The approved gold-rate date the valuation used (appraisal_gold_rates holds the rate ids). */
    rateDate: date('rate_date', { mode: 'string' }),
    /** appraisalValuationSchema (paise as strings). */
    valuation: jsonb('valuation'),
    /** appraisalEligibilitySchema: per scheme version + best fit. */
    eligibility: jsonb('eligibility'),
    totalNetMg: integer('total_net_mg'),
    metalValuePaise: bigint('metal_value_paise', { mode: 'bigint' }),
    completedAt: ts('completed_at'),
    cancelReason: text('cancel_reason'),
    notes: text('notes'),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    check('appraisals_completed', sql`${t.status} NOT IN ('COMPLETED', 'USED') OR (${t.completedAt} IS NOT NULL AND ${t.rateDate} IS NOT NULL
      AND ${t.valuation} IS NOT NULL AND ${t.eligibility} IS NOT NULL AND ${t.totalNetMg} IS NOT NULL AND ${t.metalValuePaise} IS NOT NULL)`),
    check('appraisals_draft', sql`${t.status} <> 'DRAFT' OR ${t.completedAt} IS NULL`),
    // A waiting appraisal (no appraiser yet) may be cancelled or withdrawn with the appraiser left empty (integration).
    check('appraisals_appraiser', sql`${t.status} IN ('DRAFT', 'CANCELLED') OR ${t.appraiserStaffId} IS NOT NULL`),
    check('appraisals_cancelled', sql`(${t.status} = 'CANCELLED') = (${t.cancelReason} IS NOT NULL)`),
    check('appraisals_values', sql`(${t.totalNetMg} IS NULL OR ${t.totalNetMg} >= 0) AND (${t.metalValuePaise} IS NULL OR ${t.metalValuePaise} >= 0)`),
    index('appraisals_customer_idx').on(t.customerId, t.status),
  ],
);

/** The approved gold_rates rows an appraisal was valued with (one per purity). B replaces them while not USED (DB guard). */
export const appraisalGoldRates = pgTable(
  'appraisal_gold_rates',
  {
    appraisalId: uuid('appraisal_id').notNull().references(() => appraisals.id),
    purity: integer('purity').notNull(),
    goldRateId: uuid('gold_rate_id').notNull().references(() => goldRates.id),
  },
  (t) => [primaryKey({ columns: [t.appraisalId, t.purity] })],
);

/**
 * Every jewel (PDF §9.2): description, category, photos, gross / stone / net mg (net = gross − stone, DB CHECK),
 * declared + tested purity, the purity used for valuation (differs from tested only with a reason), test method, HUID.
 * Editable only while its appraisal is DRAFT; once in a gold lot it never changes (DB guard) — except that a release
 * (3b part release / closure) sets released_at + released_by_request_id once.
 */
export const jewels = pgTable(
  'jewels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appraisalId: uuid('appraisal_id').notNull().references(() => appraisals.id),
    /** 1, 2, 3 … within the appraisal (shown on the slip). */
    lineNo: integer('line_no').notNull(),
    /** Set once, at booking. */
    goldLotId: uuid('gold_lot_id').references(() => goldLots.id),
    description: text('description').notNull(),
    /** Code from setting `appraisal.jewelCategories` (e.g. CHAIN). */
    category: text('category').notNull(),
    /** S3 keys (jewelPhotoS3Key). */
    photoKeys: text('photo_keys').array().notNull().default(sql`'{}'::text[]`),
    /** sha256 of the main photo — duplicate-jewel hook (AI photo match is Stage 10). */
    photoSha256: text('photo_sha256'),
    grossMg: integer('gross_mg').notNull(),
    stoneMg: integer('stone_mg').notNull().default(0),
    netMg: integer('net_mg').notNull(),
    /** What the customer says (null = not declared). */
    declaredPurityPpt: integer('declared_purity_ppt'),
    /** The test reading. */
    testedPurityPpt: integer('tested_purity_ppt').notNull(),
    /** The purity the jewel is valued at (a purity from setting gold.purities). */
    purityPpt: integer('purity_ppt').notNull(),
    testMethod: purityTestMethodEnum('test_method').notNull(),
    /** Required when purity_ppt differs from the tested reading. */
    purityOverrideReason: text('purity_override_reason'),
    huid: text('huid'),
    /** Set once when the jewel is handed back (3b part release / closure); with the request that released it. */
    releasedAt: timestamp('released_at', { withTimezone: true, mode: 'date' }),
    releasedByRequestId: uuid('released_by_request_id').references((): AnyPgColumn => requests.id),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow().$onUpdate(() => new Date()),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('jewels_appraisal_line').on(t.appraisalId, t.lineNo),
    check('jewels_line', sql`${t.lineNo} >= 1`),
    check('jewels_weights', sql`${t.grossMg} > 0 AND ${t.stoneMg} >= 0 AND ${t.stoneMg} < ${t.grossMg} AND ${t.netMg} = ${t.grossMg} - ${t.stoneMg}`),
    check('jewels_purity', sql`${t.testedPurityPpt} BETWEEN 1 AND 999 AND ${t.purityPpt} BETWEEN 1 AND 999
      AND (${t.declaredPurityPpt} IS NULL OR ${t.declaredPurityPpt} BETWEEN 1 AND 999)`),
    check('jewels_purity_override', sql`${t.purityPpt} = ${t.testedPurityPpt}
      OR (${t.purityOverrideReason} IS NOT NULL AND length(trim(${t.purityOverrideReason})) > 0)`),
    check('jewels_huid', sql`${t.huid} IS NULL OR ${t.huid} ~ '^[A-Z0-9]{6}$'`),
    check('jewels_released', sql`(${t.releasedAt} IS NULL) = (${t.releasedByRequestId} IS NULL) AND (${t.releasedAt} IS NULL OR ${t.goldLotId} IS NOT NULL)`),
    check('jewels_category', sql`${t.category} ~ '^[A-Z][A-Z0-9_]{1,29}$'`),
    check('jewels_description', sql`length(trim(${t.description})) > 0`),
    check('jewels_photo_hash', sql.raw(`photo_sha256 IS NULL OR photo_sha256 ~ ${HEX64}`)),
    index('jewels_photo_hash_idx').on(t.photoSha256),
    index('jewels_lot_idx').on(t.goldLotId),
  ],
);
