// Stage 4 (gold custody) — contracts. Every table, CHECK and index of plan §3.1; the guards (triggers, grants, seeds,
// backfill) are hand-written in migration 0021_stage4_guards.sql. Controller-owned: tracks never add migrations.
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, customType, date, doublePrecision, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  AUDIT_ITEM_RESULTS, CUSTODY_EVENT_KINDS, CUSTODY_PARTY_KINDS, CUSTODY_WEIGHT_SOURCES, FREEZE_CAUSES, GEO_STATUSES,
  HANDOVER_PURPOSES, HANDOVER_STATUSES, INSURANCE_CHECK_STATUSES, INSURANCE_CHECK_TRIGGERS, INSURANCE_POLICY_STATUSES, INSURANCE_SCOPES,
  LOCKER_AUDIT_STATUSES, LOT_CHANGE_KINDS, OFFLINE_ACTION_KINDS, OFFLINE_ACTION_RESULTS, OPENING_STATUSES, TRANSIT_PING_KINDS, UNFREEZE_DECISIONS,
} from '@mmgc/domain';
import { custodyLocations, goldLotOwnerKindEnum, goldLotStatusEnum, goldLots } from './gold';
import { loans } from './loans';
import { branches, roleEnum, staff } from './org';
import { requests } from './workflow';

export const custodyPartyKindEnum = pgEnum('custody_party_kind', CUSTODY_PARTY_KINDS);
export const custodyEventKindEnum = pgEnum('custody_event_kind', CUSTODY_EVENT_KINDS);
export const custodyWeightSourceEnum = pgEnum('custody_weight_source', CUSTODY_WEIGHT_SOURCES);
export const handoverPurposeEnum = pgEnum('handover_purpose', HANDOVER_PURPOSES);
export const handoverStatusEnum = pgEnum('handover_status', HANDOVER_STATUSES);
export const freezeCauseEnum = pgEnum('freeze_cause', FREEZE_CAUSES);
export const lotChangeKindEnum = pgEnum('lot_change_kind', LOT_CHANGE_KINDS);
export const lockerAuditStatusEnum = pgEnum('locker_audit_status', LOCKER_AUDIT_STATUSES);
export const auditItemResultEnum = pgEnum('audit_item_result', AUDIT_ITEM_RESULTS);
export const insuranceScopeEnum = pgEnum('insurance_scope', INSURANCE_SCOPES);
export const insuranceCheckStatusEnum = pgEnum('insurance_check_status', INSURANCE_CHECK_STATUSES);
export const insuranceCheckTriggerEnum = pgEnum('insurance_check_trigger', INSURANCE_CHECK_TRIGGERS);
export const insurancePolicyStatusEnum = pgEnum('insurance_policy_status', INSURANCE_POLICY_STATUSES);
export const geoStatusEnum = pgEnum('geo_status', GEO_STATUSES);
export const offlineActionKindEnum = pgEnum('offline_action_kind', OFFLINE_ACTION_KINDS);
export const offlineActionResultEnum = pgEnum('offline_action_result', OFFLINE_ACTION_RESULTS);
export const transitPingKindEnum = pgEnum('transit_ping_kind', TRANSIT_PING_KINDS);
export const unfreezeDecisionEnum = pgEnum('unfreeze_decision', UNFREEZE_DECISIONS);
export const openingStatusEnum = pgEnum('opening_status', OPENING_STATUSES);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
/** Postgres xid8 (the top-level transaction id), read as decimal text. Trigger-owned wherever it appears. */
const xid8 = customType<{ data: string; driverData: string }>({ dataType: () => 'xid8' });
const txid = (name: string) => xid8(name).notNull().default(sql`pg_current_xact_id()`);
const HEX64 = `'^[0-9a-f]{64}$'`;

/** Geo columns of one side (OK ⇔ a position; lat/lng in range). */
const geoChecks = (prefix: string) => [
  sql.raw(`(${prefix}geo_status = 'OK') = (${prefix}geo_lat IS NOT NULL AND ${prefix}geo_lng IS NOT NULL)`),
  sql.raw(`(${prefix}geo_lat IS NULL OR ${prefix}geo_lat BETWEEN -90 AND 90) AND (${prefix}geo_lng IS NULL OR ${prefix}geo_lng BETWEEN -180 AND 180)`),
];

/**
 * The two-phone hand-over (plan §0): the giver starts it on their phone (PENDING_RECEIPT, giver device), the receiver —
 * another person, on another device — re-weighs, photographs and confirms (RECEIVED, or RECEIVED_FROZEN on a mismatch,
 * receive_event_id = the event the kernel wrote). The giver may cancel before receipt (reason). One open hand-over per
 * lot. Set-once columns and the state machine are DB-guarded; a frozen lot only takes a VERIFICATION hand-over to the
 * OH who designated it.
 */
export const custodyHandovers = pgTable(
  'custody_handovers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** HO000001 — counter `custody.handover`. */
    ref: text('ref').notNull().unique(),
    lotId: uuid('lot_id').notNull().references(() => goldLots.id),
    purpose: handoverPurposeEnum('purpose').notNull(),
    fromKind: custodyPartyKindEnum('from_kind').notNull(),
    fromLocationId: uuid('from_location_id').references(() => custodyLocations.id),
    /** The giver (accountable; starts it on their own phone). */
    fromStaffId: uuid('from_staff_id').notNull().references(() => staff.id),
    toKind: custodyPartyKindEnum('to_kind').notNull(),
    toLocationId: uuid('to_location_id').references(() => custodyLocations.id),
    /** A named receiver, or … */
    toStaffId: uuid('to_staff_id').references(() => staff.id),
    /** … anyone with this role at the destination (the receiver picks it from their pending hand-overs). */
    toRole: roleEnum('to_role'),
    /** Null = the whole lot (partial only for a 3b part release). */
    jewelIds: uuid('jewel_ids').array(),
    giverDeviceId: text('giver_device_id').notNull(),
    startGeoStatus: geoStatusEnum('start_geo_status').notNull().default('NOT_REQUIRED'),
    startGeoLat: doublePrecision('start_geo_lat'),
    startGeoLng: doublePrecision('start_geo_lng'),
    startGeoAccuracyM: doublePrecision('start_geo_accuracy_m'),
    startGeoReason: text('start_geo_reason'),
    /** Optional giver photos (keys under vault/gold-lots/<lot>/custody/<handover>/). */
    giverPhotoKeys: text('giver_photo_keys').array().notNull().default(sql`'{}'::text[]`),
    /** The lot's reference when the hand-over started (the receiver's weighing is compared with the reference at receipt). */
    referenceGrossMg: integer('reference_gross_mg').notNull(),
    referenceNetMg: integer('reference_net_mg').notNull(),
    status: handoverStatusEnum('status').notNull().default('PENDING_RECEIPT'),
    startedAt: ts('started_at').notNull().defaultNow(),
    receivedBy: uuid('received_by').references(() => staff.id),
    receivedDeviceId: text('received_device_id'),
    receivedAt: ts('received_at'),
    receiveEventId: uuid('receive_event_id').references((): AnyPgColumn => custodyEvents.id),
    cancelledBy: uuid('cancelled_by').references(() => staff.id),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    /** Offline start (C): the client action id (a replay is a no-op) and the phone's clock. */
    clientActionId: uuid('client_action_id').unique(),
    deviceRecordedAt: ts('device_recorded_at'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    uniqueIndex('custody_handovers_one_open_per_lot').on(t.lotId).where(sql`${t.status} = 'PENDING_RECEIPT'`),
    check('custody_handovers_ref', sql`${t.ref} ~ '^HO[0-9]{6,}$'`),
    // Stage 7 · B: a pledge collection starts at the institution (a Banker starts it for the institution).
    check('custody_handovers_from', sql`(${t.fromKind} IN ('LOCATION', 'STAFF') OR (${t.fromKind} = 'INSTITUTION' AND ${t.purpose} = 'PLEDGE_COLLECTION'))
      AND (${t.fromKind} = 'LOCATION') = (${t.fromLocationId} IS NOT NULL)`),
    // Stage 5: only a funded takeover's delivery goes to the new lender (EXTERNAL_LENDER); a collection from a lender is
    // the lot's first event, never a hand-over (the lender is not staff).
    // Stage 6 · E2: likewise only a recovery sale's delivery goes to its buyer (EXTERNAL_BUYER).
    check('custody_handovers_external', sql`(${t.toKind}::text = 'EXTERNAL_LENDER') = (${t.purpose}::text = 'TAKEOVER_FUNDING_DELIVERY')
      AND (${t.toKind}::text = 'EXTERNAL_BUYER') = (${t.purpose}::text = 'RECOVERY_SALE_DELIVERY')
      AND ${t.purpose}::text <> 'TAKEOVER_COLLECTION'`),
    check('custody_handovers_to', sql`(${t.toKind} = 'LOCATION') = (${t.toLocationId} IS NOT NULL)
      AND (${t.toKind} <> 'STAFF' OR ${t.toStaffId} IS NOT NULL) AND (${t.toStaffId} IS NOT NULL OR ${t.toRole} IS NOT NULL)`),
    check('custody_handovers_two_people', sql`${t.toStaffId} IS DISTINCT FROM ${t.fromStaffId} AND ${t.receivedBy} IS DISTINCT FROM ${t.fromStaffId}`),
    check('custody_handovers_two_devices', sql`${t.receivedDeviceId} IS DISTINCT FROM ${t.giverDeviceId}`),
    check('custody_handovers_named_receiver', sql`${t.toStaffId} IS NULL OR ${t.receivedBy} IS NULL OR ${t.receivedBy} = ${t.toStaffId}`),
    check('custody_handovers_device', sql`length(${t.giverDeviceId}) BETWEEN 16 AND 64 AND (${t.receivedDeviceId} IS NULL OR length(${t.receivedDeviceId}) BETWEEN 16 AND 64)`),
    check('custody_handovers_reference', sql`${t.referenceNetMg} > 0 AND ${t.referenceNetMg} <= ${t.referenceGrossMg}`),
    check('custody_handovers_partial', sql`${t.jewelIds} IS NULL OR (${t.purpose} = 'RETURN_TO_CUSTOMER' AND cardinality(${t.jewelIds}) > 0)`),
    check('custody_handovers_state', sql`CASE ${t.status}
      WHEN 'PENDING_RECEIPT' THEN ${t.receivedBy} IS NULL AND ${t.receivedDeviceId} IS NULL AND ${t.receivedAt} IS NULL AND ${t.receiveEventId} IS NULL
        AND ${t.cancelledBy} IS NULL AND ${t.cancelledAt} IS NULL AND ${t.cancelReason} IS NULL
      WHEN 'CANCELLED' THEN ${t.receivedBy} IS NULL AND ${t.receivedDeviceId} IS NULL AND ${t.receivedAt} IS NULL AND ${t.receiveEventId} IS NULL
        AND ${t.cancelledBy} IS NOT NULL AND ${t.cancelledAt} IS NOT NULL AND length(trim(coalesce(${t.cancelReason}, ''))) > 0
      ELSE ${t.receivedBy} IS NOT NULL AND ${t.receivedDeviceId} IS NOT NULL AND ${t.receivedAt} IS NOT NULL AND ${t.receiveEventId} IS NOT NULL
        AND ${t.cancelledBy} IS NULL AND ${t.cancelledAt} IS NULL AND ${t.cancelReason} IS NULL END`),
    check('custody_handovers_geo', geoChecks('start_')[0]!),
    check('custody_handovers_geo_range', geoChecks('start_')[1]!),
    index('custody_handovers_to_idx').on(t.status, t.toStaffId),
    index('custody_handovers_from_idx').on(t.fromStaffId, t.status),
  ],
);

/**
 * Append-only (forbid_mutation; the app user has no UPDATE / DELETE): one row per physical fact about a lot. seq is
 * gap-free per lot (= last_event_seq + 1, trigger); the first event is INTAKE / OPENING / COLLECTION; the lot's place is
 * the to-side of its last event (deferred consistency trigger). The weighed GROSS is compared with the reference gross
 * at that moment (difference and tolerance stored, CHECKed). Written only by the custody kernel (recordCustodyEventInTx).
 */
export const custodyEvents = pgTable(
  'custody_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    lotId: uuid('lot_id').notNull().references(() => goldLots.id),
    seq: integer('seq').notNull(),
    kind: custodyEventKindEnum('kind').notNull(),
    handoverId: uuid('handover_id').references((): AnyPgColumn => custodyHandovers.id),
    auditItemId: uuid('audit_item_id').references((): AnyPgColumn => lockerAuditItems.id),
    offlineActionId: uuid('offline_action_id').references((): AnyPgColumn => custodyOfflineActions.id),
    fromKind: custodyPartyKindEnum('from_kind').notNull(),
    fromLocationId: uuid('from_location_id').references(() => custodyLocations.id),
    fromStaffId: uuid('from_staff_id').references(() => staff.id),
    toKind: custodyPartyKindEnum('to_kind').notNull(),
    toLocationId: uuid('to_location_id').references(() => custodyLocations.id),
    toStaffId: uuid('to_staff_id').references(() => staff.id),
    weighedGrossMg: integer('weighed_gross_mg').notNull(),
    weightSource: custodyWeightSourceEnum('weight_source').notNull(),
    /** The lot's reference at this moment (checked against gold_lots by trigger). */
    referenceGrossMg: integer('reference_gross_mg').notNull(),
    referenceNetMg: integer('reference_net_mg').notNull(),
    /** Signed: weighed − reference gross. */
    differenceMg: integer('difference_mg').notNull(),
    toleranceMg: integer('tolerance_mg').notNull(),
    withinTolerance: boolean('within_tolerance').notNull(),
    photoKeys: text('photo_keys').array().notNull(),
    photoMismatch: boolean('photo_mismatch').notNull().default(false),
    photoMismatchNote: text('photo_mismatch_note'),
    geoStatus: geoStatusEnum('geo_status').notNull().default('NOT_REQUIRED'),
    geoLat: doublePrecision('geo_lat'),
    geoLng: doublePrecision('geo_lng'),
    geoAccuracyM: doublePrecision('geo_accuracy_m'),
    geoReason: text('geo_reason'),
    /** The server-made device id of the recording session (actor.deviceId). */
    deviceId: text('device_id'),
    /** Offline actions: the phone's clock (server time is created_at, authoritative). */
    deviceRecordedAt: ts('device_recorded_at'),
    offline: boolean('offline').notNull().default(false),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    createdTxid: txid('created_txid'),
  },
  (t) => [
    unique('custody_events_lot_seq').on(t.lotId, t.seq),
    check('custody_events_seq', sql`${t.seq} >= 1 AND (${t.seq} = 1) = (${t.kind} IN ('INTAKE', 'OPENING', 'COLLECTION'))`),
    check('custody_events_difference', sql`${t.differenceMg} = ${t.weighedGrossMg} - ${t.referenceGrossMg}`),
    check('custody_events_tolerance', sql`${t.toleranceMg} >= 0 AND ${t.withinTolerance} = (abs(${t.differenceMg}) <= ${t.toleranceMg})`),
    check('custody_events_weights', sql`${t.weighedGrossMg} > 0 AND ${t.referenceNetMg} > 0 AND ${t.referenceNetMg} <= ${t.referenceGrossMg}`),
    check('custody_events_source', sql`(${t.weightSource} = 'APPRAISAL') = (${t.kind} = 'INTAKE')`),
    // Stage 7 · B2b: STATEMENT only for the go-live opening of a lot already pledged at an institution.
    check('custody_events_statement', sql`${t.weightSource}::text <> 'STATEMENT' OR (${t.kind} = 'OPENING' AND ${t.toKind}::text = 'INSTITUTION')`),
    check('custody_events_photos', sql`cardinality(${t.photoKeys}) >= 1`),
    check('custody_events_photo_mismatch', sql`NOT ${t.photoMismatch} OR length(trim(coalesce(${t.photoMismatchNote}, ''))) > 0`),
    check('custody_events_from', sql`(${t.fromKind} = 'LOCATION') = (${t.fromLocationId} IS NOT NULL) AND (${t.fromKind} <> 'STAFF' OR ${t.fromStaffId} IS NOT NULL)
      AND (${t.fromKind} IN ('LOCATION', 'STAFF') OR ${t.fromStaffId} IS NULL)`),
    // Stage 5: EXTERNAL_LENDER is the from-side of a COLLECTION (the lot's first event, no hand-over) and the to-side of a
    // RELEASE_TO_LENDER (a funded takeover's delivery hand-over) only.
    check('custody_events_external', sql`(${t.fromKind}::text = 'EXTERNAL_LENDER') = (${t.kind}::text = 'COLLECTION')
      AND (${t.toKind}::text = 'EXTERNAL_LENDER') = (${t.kind}::text = 'RELEASE_TO_LENDER')
      AND (${t.toKind}::text = 'EXTERNAL_BUYER') = (${t.kind}::text = 'RELEASE_TO_BUYER') AND ${t.fromKind}::text <> 'EXTERNAL_BUYER'
      AND (${t.kind}::text <> 'COLLECTION' OR (${t.handoverId} IS NULL AND ${t.toKind}::text = 'STAFF'))`),
    check('custody_events_to', sql`(${t.toKind} = 'LOCATION') = (${t.toLocationId} IS NOT NULL)
      AND (${t.toKind} <> 'STAFF' OR ${t.toStaffId} IS NOT NULL) AND (${t.toKind} IN ('LOCATION', 'STAFF') OR ${t.toStaffId} IS NULL)`),
    check('custody_events_two_people', sql`${t.handoverId} IS NULL OR ${t.fromStaffId} IS DISTINCT FROM ${t.toStaffId}`),
    check('custody_events_links', sql`(${t.kind}::text NOT IN ('HANDOVER', 'RELEASE_TO_CUSTOMER', 'RELEASE_TO_LENDER', 'RELEASE_TO_BUYER') OR ${t.handoverId} IS NOT NULL)
      AND (${t.handoverId} IS NULL OR ${t.kind}::text IN ('HANDOVER', 'VERIFICATION_WEIGH', 'RELEASE_TO_CUSTOMER', 'COLLECTION', 'RELEASE_TO_LENDER', 'RELEASE_TO_BUYER'))
      AND ((${t.kind} = 'AUDIT_WEIGH') = (${t.auditItemId} IS NOT NULL))`),
    // No move: an audit re-weigh, and a verification re-weigh by the OH already holding the lot (no hand-over).
    check('custody_events_no_move', sql`NOT (${t.kind} = 'AUDIT_WEIGH' OR (${t.kind} = 'VERIFICATION_WEIGH' AND ${t.handoverId} IS NULL))
      OR (${t.fromKind} = ${t.toKind} AND ${t.fromLocationId} IS NOT DISTINCT FROM ${t.toLocationId} AND ${t.fromStaffId} IS NOT DISTINCT FROM ${t.toStaffId})`),
    check('custody_events_device', sql`${t.kind} = 'INTAKE' OR ${t.deviceId} IS NOT NULL`),
    check('custody_events_offline', sql`NOT ${t.offline} OR (${t.offlineActionId} IS NOT NULL AND ${t.deviceRecordedAt} IS NOT NULL)`),
    check('custody_events_geo', geoChecks('')[0]!),
    check('custody_events_geo_range', geoChecks('')[1]!),
    index('custody_events_handover_idx').on(t.handoverId),
    index('custody_events_to_staff_idx').on(t.toStaffId),
  ],
);

/**
 * A freeze (PDF §9.4 "instant freeze"): written by the kernel in the same transaction as the weighing that caused it
 * (or a staff flag / missing audit lot / sync conflict). One open freeze per lot. Never deleted; only the verification
 * designation (an OH, once) and the unfreeze columns (once, with an approved unfreeze request in the same transaction)
 * change.
 */
export const goldLotFreezes = pgTable(
  'gold_lot_freezes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    lotId: uuid('lot_id').notNull().references(() => goldLots.id),
    cause: freezeCauseEnum('cause').notNull(),
    eventId: uuid('event_id').references(() => custodyEvents.id),
    handoverId: uuid('handover_id').references(() => custodyHandovers.id),
    auditItemId: uuid('audit_item_id').references((): AnyPgColumn => lockerAuditItems.id),
    offlineActionId: uuid('offline_action_id').references((): AnyPgColumn => custodyOfflineActions.id),
    differenceMg: integer('difference_mg'),
    /** Null = the system (a weighing beyond tolerance). */
    raisedBy: uuid('raised_by').references(() => staff.id),
    raisedAt: ts('raised_at').notNull().defaultNow(),
    note: text('note'),
    /** The OH who will verify it (designateVerification); the holder then hands it over with purpose VERIFICATION. */
    verificationDesignatedBy: uuid('verification_designated_by').references(() => staff.id),
    verificationDesignatedAt: ts('verification_designated_at'),
    unfrozenByRequestId: uuid('unfrozen_by_request_id').references((): AnyPgColumn => goldLotUnfreezeRequests.id),
    unfrozenAt: ts('unfrozen_at'),
    createdTxid: txid('created_txid'),
  },
  (t) => [
    uniqueIndex('gold_lot_freezes_one_open').on(t.lotId).where(sql`${t.unfrozenAt} IS NULL`),
    check('gold_lot_freezes_unfrozen', sql`(${t.unfrozenAt} IS NULL) = (${t.unfrozenByRequestId} IS NULL)`),
    check('gold_lot_freezes_designated', sql`(${t.verificationDesignatedBy} IS NULL) = (${t.verificationDesignatedAt} IS NULL)`),
    check('gold_lot_freezes_cause', sql`CASE ${t.cause}
      WHEN 'WEIGHT_MISMATCH' THEN ${t.eventId} IS NOT NULL AND coalesce(${t.differenceMg}, 0) <> 0
      WHEN 'AUDIT_MISMATCH' THEN ${t.eventId} IS NOT NULL AND ${t.auditItemId} IS NOT NULL
      WHEN 'AUDIT_MISSING' THEN ${t.auditItemId} IS NOT NULL AND ${t.eventId} IS NULL
      WHEN 'SYNC_CONFLICT' THEN ${t.offlineActionId} IS NOT NULL
      WHEN 'PHOTO_MISMATCH' THEN ${t.eventId} IS NOT NULL AND length(trim(coalesce(${t.note}, ''))) > 0
      ELSE ${t.raisedBy} IS NOT NULL AND length(trim(coalesce(${t.note}, ''))) > 0 END`),
    index('gold_lot_freezes_lot_idx').on(t.lotId),
  ],
);

/**
 * Unfreezing (two people, Q7): the OH proposes with an investigation note and a VERIFICATION_WEIGH made after the
 * freeze (optionally a reference correction, Q7c); a different person, an MD, decides once. Approval unfreezes the lot
 * (and writes the REFERENCE_CORRECTION lot change) in the same transaction. One open request per freeze.
 */
export const goldLotUnfreezeRequests = pgTable(
  'gold_lot_unfreeze_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    freezeId: uuid('freeze_id').notNull().references(() => goldLotFreezes.id),
    proposedBy: uuid('proposed_by').notNull().references(() => staff.id),
    proposedAt: ts('proposed_at').notNull().defaultNow(),
    investigationNote: text('investigation_note').notNull(),
    verificationEventId: uuid('verification_event_id').notNull().references(() => custodyEvents.id),
    proposedReferenceGrossMg: integer('proposed_reference_gross_mg'),
    proposedReferenceNetMg: integer('proposed_reference_net_mg'),
    proposedReferencePhotoKeys: text('proposed_reference_photo_keys').array(),
    referenceCorrectionReason: text('reference_correction_reason'),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decision: unfreezeDecisionEnum('decision'),
    decidedAt: ts('decided_at'),
    decisionNote: text('decision_note'),
    /** Trigger-owned: the transaction the decision was made in (gold_lots_custody_guard checks it). */
    decidedTxid: xid8('decided_txid'),
    createdTxid: txid('created_txid'),
  },
  (t) => [
    uniqueIndex('gold_lot_unfreeze_requests_one_open').on(t.freezeId).where(sql`${t.decision} IS NULL`),
    check('gold_lot_unfreeze_requests_two_people', sql`${t.decidedBy} IS DISTINCT FROM ${t.proposedBy}`),
    check('gold_lot_unfreeze_requests_note', sql`length(trim(${t.investigationNote})) >= 10`),
    check('gold_lot_unfreeze_requests_decided', sql`(${t.decision} IS NULL) = (${t.decidedBy} IS NULL) AND (${t.decision} IS NULL) = (${t.decidedAt} IS NULL)`),
    check('gold_lot_unfreeze_requests_reject_note', sql`${t.decision} IS DISTINCT FROM 'REJECT' OR length(trim(coalesce(${t.decisionNote}, ''))) > 0`),
    check('gold_lot_unfreeze_requests_correction', sql`(${t.proposedReferenceGrossMg} IS NULL) = (${t.proposedReferenceNetMg} IS NULL)
      AND (${t.proposedReferenceGrossMg} IS NULL) = (${t.proposedReferencePhotoKeys} IS NULL)
      AND (${t.proposedReferenceGrossMg} IS NULL) = (${t.referenceCorrectionReason} IS NULL)
      AND (${t.proposedReferenceGrossMg} IS NULL OR (${t.proposedReferenceNetMg} > 0 AND ${t.proposedReferenceNetMg} <= ${t.proposedReferenceGrossMg}
        AND cardinality(${t.proposedReferencePhotoKeys}) >= 1 AND length(trim(${t.referenceCorrectionReason})) > 0))`),
    // Q7(c): a reference correction is approved only with the MD's written reason.
    check('gold_lot_unfreeze_requests_correction_note', sql`${t.proposedReferenceGrossMg} IS NULL OR ${t.decision} IS DISTINCT FROM 'APPROVE'
      OR length(trim(coalesce(${t.decisionNote}, ''))) > 0`),
  ],
);

/**
 * Append-only: the only way a lot's reference weight / photos, owner or status change. Stage 4 writes
 * REFERENCE_CORRECTION (unfreeze outcome, two people) and OPENING_REFERENCE (Q14); 3b writes PART_RELEASE,
 * CLOSURE_RELEASE, TO_STOCK, RENEWAL_REPOINT; Stage 7 PLEDGE_OUT / PLEDGE_RETURN.
 */
export const goldLotChanges = pgTable(
  'gold_lot_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    lotId: uuid('lot_id').notNull().references(() => goldLots.id),
    kind: lotChangeKindEnum('kind').notNull(),
    referenceGrossBeforeMg: integer('reference_gross_before_mg'),
    referenceGrossAfterMg: integer('reference_gross_after_mg'),
    referenceNetBeforeMg: integer('reference_net_before_mg'),
    referenceNetAfterMg: integer('reference_net_after_mg'),
    /** Jewels that left the lot (part release / closure). */
    jewelIds: uuid('jewel_ids').array(),
    /** The new reference photos (null = unchanged). */
    referencePhotoKeysAfter: text('reference_photo_keys_after').array(),
    ownerKindBefore: goldLotOwnerKindEnum('owner_kind_before'),
    ownerKindAfter: goldLotOwnerKindEnum('owner_kind_after'),
    statusBefore: goldLotStatusEnum('status_before'),
    statusAfter: goldLotStatusEnum('status_after'),
    loanFromId: uuid('loan_from_id').references(() => loans.id),
    loanToId: uuid('loan_to_id').references(() => loans.id),
    requestId: uuid('request_id').references(() => requests.id),
    unfreezeRequestId: uuid('unfreeze_request_id').references(() => goldLotUnfreezeRequests.id),
    reason: text('reason').notNull(),
    recordedBy: uuid('recorded_by').notNull().references(() => staff.id),
    confirmedBy: uuid('confirmed_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    createdTxid: txid('created_txid'),
  },
  (t) => [
    check('gold_lot_changes_reason', sql`length(trim(${t.reason})) > 0`),
    check('gold_lot_changes_pairs', sql`(${t.referenceGrossBeforeMg} IS NULL) = (${t.referenceGrossAfterMg} IS NULL)
      AND (${t.referenceNetBeforeMg} IS NULL) = (${t.referenceNetAfterMg} IS NULL)
      AND (${t.referenceGrossAfterMg} IS NULL) = (${t.referenceNetAfterMg} IS NULL)
      AND (${t.ownerKindBefore} IS NULL) = (${t.ownerKindAfter} IS NULL) AND (${t.statusBefore} IS NULL) = (${t.statusAfter} IS NULL)`),
    check('gold_lot_changes_after_weights', sql`${t.referenceGrossAfterMg} IS NULL OR ${t.statusAfter} IS NOT DISTINCT FROM 'RELEASED'
      OR (${t.referenceNetAfterMg} > 0 AND ${t.referenceNetAfterMg} <= ${t.referenceGrossAfterMg})`),
    check('gold_lot_changes_correction', sql`${t.kind} <> 'REFERENCE_CORRECTION' OR (${t.confirmedBy} IS NOT NULL AND ${t.confirmedBy} <> ${t.recordedBy}
      AND ${t.unfreezeRequestId} IS NOT NULL AND ${t.referenceGrossAfterMg} IS NOT NULL)`),
    check('gold_lot_changes_two_people', sql`${t.confirmedBy} IS NULL OR ${t.confirmedBy} <> ${t.recordedBy}`),
    check('gold_lot_changes_repoint', sql`${t.kind} <> 'RENEWAL_REPOINT' OR (${t.loanFromId} IS NOT NULL AND ${t.loanToId} IS NOT NULL AND ${t.loanFromId} <> ${t.loanToId})`),
    check('gold_lot_changes_photos', sql`${t.referencePhotoKeysAfter} IS NULL OR cardinality(${t.referencePhotoKeysAfter}) >= 1`),
    index('gold_lot_changes_lot_idx').on(t.lotId),
  ],
);

/**
 * A surprise locker audit (track B) per branch per period: the sample is drawn at creation from a random seed whose
 * sha256 is committed (seed_hash) and revealed at completion (the DB checks sha256(seed) = seed_hash). The lot list is
 * hidden from everyone but the MD until the Locker person starts it. A second person countersigns on their own phone.
 */
export const lockerAudits = pgTable(
  'locker_audits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** AUD000001 — counter `custody.audit`. */
    ref: text('ref').notNull().unique(),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    /** 2026-W49 (weekly), 2026-12 (monthly), 2026-12-01 (daily). */
    periodKey: text('period_key').notNull(),
    status: lockerAuditStatusEnum('status').notNull().default('SCHEDULED'),
    /** The custody.audit setting as it was when the audit was created. */
    sampleRule: jsonb('sample_rule').notNull(),
    seedHash: text('seed_hash').notNull(),
    seed: text('seed'),
    lotsInScope: integer('lots_in_scope').notNull(),
    sampleSize: integer('sample_size').notNull(),
    windowFrom: ts('window_from').notNull(),
    windowTo: ts('window_to').notNull(),
    dueAt: ts('due_at').notNull(),
    startedBy: uuid('started_by').references(() => staff.id),
    startedAt: ts('started_at'),
    startedDeviceId: text('started_device_id'),
    secondPersonId: uuid('second_person_id').references(() => staff.id),
    secondPersonDeviceId: text('second_person_device_id'),
    countersignedAt: ts('countersigned_at'),
    completedAt: ts('completed_at'),
    cancelledBy: uuid('cancelled_by').references(() => staff.id),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('locker_audits_branch_period').on(t.branchId, t.periodKey),
    check('locker_audits_ref', sql`${t.ref} ~ '^AUD[0-9]{6,}$'`),
    check('locker_audits_period', sql`${t.periodKey} ~ '^[0-9]{4}-(W[0-9]{2}|[0-9]{2}|[0-9]{2}-[0-9]{2})$'`),
    check('locker_audits_seed_hash', sql.raw(`seed_hash ~ ${HEX64}`)),
    check('locker_audits_seed', sql`(${t.seed} IS NULL OR ${t.status} IN ('COMPLETED', 'CANCELLED')) AND (${t.status} <> 'COMPLETED' OR ${t.seed} IS NOT NULL)`),
    check('locker_audits_counts', sql`${t.lotsInScope} >= 0 AND ${t.sampleSize} >= 0 AND ${t.sampleSize} <= ${t.lotsInScope}`),
    check('locker_audits_window', sql`${t.windowFrom} < ${t.windowTo} AND ${t.windowFrom} < ${t.dueAt}`),
    check('locker_audits_two_people', sql`(${t.secondPersonId} IS NULL OR ${t.secondPersonId} IS DISTINCT FROM ${t.startedBy})
      AND (${t.secondPersonDeviceId} IS NULL OR ${t.secondPersonDeviceId} IS DISTINCT FROM ${t.startedDeviceId})`),
    check('locker_audits_started', sql`(${t.startedBy} IS NULL) = (${t.startedAt} IS NULL) AND (${t.startedBy} IS NULL) = (${t.startedDeviceId} IS NULL)
      AND (${t.status} NOT IN ('IN_PROGRESS', 'AWAITING_COUNTERSIGN', 'COMPLETED') OR ${t.startedBy} IS NOT NULL)`),
    check('locker_audits_completed', sql`(${t.status} = 'COMPLETED') = (${t.completedAt} IS NOT NULL)
      AND (${t.status} <> 'COMPLETED' OR (${t.secondPersonId} IS NOT NULL AND ${t.countersignedAt} IS NOT NULL))
      AND (${t.secondPersonId} IS NULL) = (${t.countersignedAt} IS NULL) AND (${t.secondPersonId} IS NULL) = (${t.secondPersonDeviceId} IS NULL)`),
    check('locker_audits_cancelled', sql`(${t.status} = 'CANCELLED') = (${t.cancelledBy} IS NOT NULL AND ${t.cancelledAt} IS NOT NULL
      AND length(trim(coalesce(${t.cancelReason}, ''))) > 0)`),
  ],
);

/** The sampled lots of an audit (inserted at creation only). Result, event and countersign are set once (guard). */
export const lockerAuditItems = pgTable(
  'locker_audit_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    auditId: uuid('audit_id').notNull().references(() => lockerAudits.id),
    lotId: uuid('lot_id').notNull().references(() => goldLots.id),
    /** Where the lot was when it was sampled. */
    locationId: uuid('location_id').notNull().references(() => custodyLocations.id),
    result: auditItemResultEnum('result'),
    eventId: uuid('event_id').references((): AnyPgColumn => custodyEvents.id),
    /** MOVED (decision 1 Dec): the custody event that put the lot where it now is — its last event when recorded. */
    movedEventId: uuid('moved_event_id').references((): AnyPgColumn => custodyEvents.id),
    note: text('note'),
    recordedBy: uuid('recorded_by').references(() => staff.id),
    recordedAt: ts('recorded_at'),
    countersignedBy: uuid('countersigned_by').references(() => staff.id),
    countersignedAt: ts('countersigned_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('locker_audit_items_audit_lot').on(t.auditId, t.lotId),
    check('locker_audit_items_recorded', sql`(${t.result} IS NULL) = (${t.recordedBy} IS NULL) AND (${t.result} IS NULL) = (${t.recordedAt} IS NULL)`),
    check('locker_audit_items_event', sql`(${t.result} IN ('MATCH', 'MISMATCH')) = (${t.eventId} IS NOT NULL)`),
    check('locker_audit_items_moved', sql`(${t.result}::text = 'MOVED') = (${t.movedEventId} IS NOT NULL)`),
    check('locker_audit_items_missing_note', sql`${t.result} IS DISTINCT FROM 'MISSING' OR length(trim(coalesce(${t.note}, ''))) > 0`),
    check('locker_audit_items_countersigned', sql`(${t.countersignedBy} IS NULL) = (${t.countersignedAt} IS NULL)
      AND (${t.countersignedBy} IS NULL OR (${t.result} IS NOT NULL AND ${t.countersignedBy} <> ${t.recordedBy}))`),
  ],
);

/**
 * Q14 (product owner, 1 Dec: yes): the gold of an imported open gold loan, registered by one person (gross / net per
 * purity, jewel count, descriptions, ≥ 1 photo) and confirmed by a second person on their own phone; confirmation
 * creates the lot + OPENING event and sets loans.gold_lot_id in one transaction. One live registration per loan.
 */
export const goldLotOpenings = pgTable(
  'gold_lot_openings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    loanId: uuid('loan_id').notNull().references(() => loans.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    status: openingStatusEnum('status').notNull().default('PENDING_CONFIRMATION'),
    grossMg: integer('gross_mg').notNull(),
    netMg: integer('net_mg').notNull(),
    jewelCount: integer('jewel_count').notNull(),
    photoKeys: text('photo_keys').array().notNull(),
    /** The GOLD MASTERSHEET's weights for the loan, when the import had them (custody.openingLots.sheetWeightDifference). */
    sheetGrossMg: integer('sheet_gross_mg'),
    sheetNetMg: integer('sheet_net_mg'),
    registeredBy: uuid('registered_by').notNull().references(() => staff.id),
    registeredDeviceId: text('registered_device_id').notNull(),
    registeredAt: ts('registered_at').notNull().defaultNow(),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decidedDeviceId: text('decided_device_id'),
    decidedAt: ts('decided_at'),
    decisionNote: text('decision_note'),
    /** The lot made at confirmation. */
    lotId: uuid('lot_id').references(() => goldLots.id),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    uniqueIndex('gold_lot_openings_one_live_per_loan').on(t.loanId).where(sql`${t.status} <> 'REJECTED'`),
    check('gold_lot_openings_weights', sql`${t.netMg} > 0 AND ${t.netMg} <= ${t.grossMg} AND ${t.jewelCount} >= 1
      AND (${t.sheetNetMg} IS NULL OR ${t.sheetNetMg} > 0) AND (${t.sheetGrossMg} IS NULL OR ${t.sheetGrossMg} > 0)`),
    check('gold_lot_openings_photos', sql`cardinality(${t.photoKeys}) >= 1`),
    check('gold_lot_openings_two_people', sql`${t.decidedBy} IS DISTINCT FROM ${t.registeredBy} AND ${t.decidedDeviceId} IS DISTINCT FROM ${t.registeredDeviceId}`),
    check('gold_lot_openings_state', sql`CASE ${t.status}
      WHEN 'PENDING_CONFIRMATION' THEN ${t.decidedBy} IS NULL AND ${t.decidedAt} IS NULL AND ${t.decidedDeviceId} IS NULL AND ${t.lotId} IS NULL
      WHEN 'CONFIRMED' THEN ${t.decidedBy} IS NOT NULL AND ${t.decidedAt} IS NOT NULL AND ${t.decidedDeviceId} IS NOT NULL AND ${t.lotId} IS NOT NULL
      ELSE ${t.decidedBy} IS NOT NULL AND ${t.decidedAt} IS NOT NULL AND ${t.decidedDeviceId} IS NOT NULL AND ${t.lotId} IS NULL
        AND length(trim(coalesce(${t.decisionNote}, ''))) > 0 END`),
  ],
);

/** Append-only: one purity line of an opening registration (Σ lines = the registration's gross / net — deferred trigger). */
export const goldLotOpeningLines = pgTable(
  'gold_lot_opening_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    openingId: uuid('opening_id').notNull().references(() => goldLotOpenings.id),
    lineNo: integer('line_no').notNull(),
    purityPpt: integer('purity_ppt').notNull(),
    grossMg: integer('gross_mg').notNull(),
    netMg: integer('net_mg').notNull(),
    jewelCount: integer('jewel_count').notNull(),
    description: text('description').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('gold_lot_opening_lines_line').on(t.openingId, t.lineNo),
    unique('gold_lot_opening_lines_purity').on(t.openingId, t.purityPpt),
    check('gold_lot_opening_lines_values', sql`${t.lineNo} >= 1 AND ${t.purityPpt} BETWEEN 1 AND 999 AND ${t.netMg} > 0 AND ${t.netMg} <= ${t.grossMg}
      AND ${t.jewelCount} >= 1 AND length(trim(${t.description})) > 0`),
  ],
);

/** Insurance policies (MD): never deleted; an edit is withdraw (reason, once) + a new row. */
export const insurancePolicies = pgTable(
  'insurance_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    insurer: text('insurer').notNull(),
    policyNo: text('policy_no').notNull(),
    coverPaise: bigint('cover_paise', { mode: 'bigint' }).notNull(),
    scope: insuranceScopeEnum('scope').notNull(),
    /** Null = every branch. */
    branchId: uuid('branch_id').references(() => branches.id),
    /** LOCATIONS scope: the lockers / counters covered. */
    locationIds: uuid('location_ids').array(),
    validFrom: date('valid_from', { mode: 'string' }).notNull(),
    validTo: date('valid_to', { mode: 'string' }).notNull(),
    /** The policy document in the vault (set once). */
    fileKey: text('file_key'),
    status: insurancePolicyStatusEnum('status').notNull().default('ACTIVE'),
    replacesPolicyId: uuid('replaces_policy_id').references((): AnyPgColumn => insurancePolicies.id),
    withdrawnBy: uuid('withdrawn_by').references(() => staff.id),
    withdrawnAt: ts('withdrawn_at'),
    withdrawReason: text('withdraw_reason'),
    createdBy: uuid('created_by').notNull().references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('insurance_policies_cover', sql`${t.coverPaise} > 0`),
    check('insurance_policies_text', sql`length(trim(${t.insurer})) > 0 AND length(trim(${t.policyNo})) > 0`),
    check('insurance_policies_validity', sql`${t.validFrom} <= ${t.validTo}`),
    check('insurance_policies_scope', sql`(${t.scope} = 'LOCATIONS') = (${t.locationIds} IS NOT NULL AND cardinality(${t.locationIds}) >= 1)`),
    check('insurance_policies_withdrawn', sql`(${t.status} = 'WITHDRAWN') = (${t.withdrawnBy} IS NOT NULL AND ${t.withdrawnAt} IS NOT NULL
      AND length(trim(coalesce(${t.withdrawReason}, ''))) > 0)`),
  ],
);

/** Append-only: one insurance check result per (day, scope, coverage, trigger, trigger ref). */
export const insuranceChecks = pgTable(
  'insurance_checks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    checkDate: date('check_date', { mode: 'string' }).notNull(),
    scope: insuranceScopeEnum('scope').notNull(),
    /** What was compared, e.g. LOCATION:<id>, BRANCH:<id>, TRANSIT. */
    coverageKey: text('coverage_key').notNull(),
    triggerKind: insuranceCheckTriggerEnum('trigger_kind').notNull(),
    /** PICKUP: the hand-over that put gold on the road; null for DAILY. */
    triggerRef: text('trigger_ref'),
    policyIds: uuid('policy_ids').array().notNull().default(sql`'{}'::uuid[]`),
    heldNetMg: bigint('held_net_mg', { mode: 'number' }).notNull(),
    heldValuePaise: bigint('held_value_paise', { mode: 'bigint' }),
    rateDate: date('rate_date', { mode: 'string' }),
    coverPaise: bigint('cover_paise', { mode: 'bigint' }),
    status: insuranceCheckStatusEnum('status').notNull(),
    /** The insurance.check setting used (or null when not set). */
    valuationBasis: text('valuation_basis'),
    details: jsonb('details').notNull().default({}),
    checkedAt: ts('checked_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('insurance_checks_once').on(t.checkDate, t.scope, t.coverageKey, t.triggerKind, sql`coalesce(${t.triggerRef}, '')`),
    check('insurance_checks_values', sql`${t.heldNetMg} >= 0 AND (${t.heldValuePaise} IS NULL OR ${t.heldValuePaise} >= 0)
      AND (${t.coverPaise} IS NULL OR ${t.coverPaise} > 0)`),
    check('insurance_checks_trigger', sql`(${t.triggerKind} = 'PICKUP') = (${t.triggerRef} IS NOT NULL)`),
  ],
);

/**
 * Append-only (PK = the client action uuid: a replay is a no-op): runner steps queued offline and applied on sync, in
 * device order. A conflict is recorded and sent to the OH, never applied over newer facts. No customer data in payload.
 */
export const custodyOfflineActions = pgTable(
  'custody_offline_actions',
  {
    id: uuid('id').primaryKey(),
    staffId: uuid('staff_id').notNull().references(() => staff.id),
    deviceId: text('device_id').notNull(),
    kind: offlineActionKindEnum('kind').notNull(),
    lotId: uuid('lot_id').references(() => goldLots.id),
    payload: jsonb('payload').notNull(),
    deviceRecordedAt: ts('device_recorded_at').notNull(),
    receivedAt: ts('received_at').notNull().defaultNow(),
    result: offlineActionResultEnum('result').notNull(),
    conflictReason: text('conflict_reason'),
    rejectedReason: text('rejected_reason'),
    resultingHandoverId: uuid('resulting_handover_id').references(() => custodyHandovers.id),
    resultingEventId: uuid('resulting_event_id').references((): AnyPgColumn => custodyEvents.id),
  },
  (t) => [
    check('custody_offline_actions_conflict', sql`(${t.result} = 'CONFLICT') = (${t.conflictReason} IS NOT NULL)`),
    check('custody_offline_actions_rejected', sql`(${t.result} = 'REJECTED') = (${t.rejectedReason} IS NOT NULL)`),
    index('custody_offline_actions_staff_idx').on(t.staffId, t.receivedAt),
    index('custody_offline_actions_conflicts_idx').on(t.result).where(sql`${t.result} = 'CONFLICT'`),
  ],
);

/** Append-only: the OH's resolution of a sync conflict (note; the stale action is never re-applied). One per conflict. */
export const custodySyncResolutions = pgTable(
  'custody_sync_resolutions',
  {
    offlineActionId: uuid('offline_action_id').primaryKey().references(() => custodyOfflineActions.id),
    resolvedBy: uuid('resolved_by').notNull().references(() => staff.id),
    note: text('note').notNull(),
    resolvedAt: ts('resolved_at').notNull().defaultNow(),
  },
  (t) => [check('custody_sync_resolutions_note', sql`length(trim(${t.note})) >= 3`)],
);

/** Append-only: runner checkpoints (DEPARTED / ARRIVED / PING) for the lots they carry. */
export const custodyTransitPings = pgTable(
  'custody_transit_pings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    staffId: uuid('staff_id').notNull().references(() => staff.id),
    deviceId: text('device_id').notNull(),
    lotIds: uuid('lot_ids').array().notNull(),
    kind: transitPingKindEnum('kind').notNull(),
    geoStatus: geoStatusEnum('geo_status').notNull(),
    geoLat: doublePrecision('geo_lat'),
    geoLng: doublePrecision('geo_lng'),
    geoAccuracyM: doublePrecision('geo_accuracy_m'),
    geoReason: text('geo_reason'),
    deviceRecordedAt: ts('device_recorded_at'),
    offline: boolean('offline').notNull().default(false),
    offlineActionId: uuid('offline_action_id').references(() => custodyOfflineActions.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('custody_transit_pings_lots', sql`cardinality(${t.lotIds}) >= 1`),
    check('custody_transit_pings_geo', geoChecks('')[0]!),
    check('custody_transit_pings_geo_range', geoChecks('')[1]!),
    check('custody_transit_pings_offline', sql`NOT ${t.offline} OR (${t.offlineActionId} IS NOT NULL AND ${t.deviceRecordedAt} IS NOT NULL)`),
    index('custody_transit_pings_staff_idx').on(t.staffId, t.createdAt),
  ],
);

