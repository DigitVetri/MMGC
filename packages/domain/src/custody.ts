// Stage 4 contracts (shared — controller only). Gold custody: enums, pure rules, the replay model and every service's
// input schema. Pure: no database, no node:crypto (bundled into browser code too). Plan §3.2.
import { z } from 'zod';
import { isIsoDate } from './dates';
import { GOLD_LOT_STATUSES, type GoldLotLocation, type GoldLotStatus } from './gold';
import { MAX_WEIGHT_MG, parseGramsStrict } from './grams-strict';
import { ROLES } from './org';
import { sha256Hex } from './sha256';
import { positivePaiseString } from './validators';

// ---------------------------------------------------------------- enums (Postgres enums only grow: later stages' values are reserved now)

/** custody_locations.kind. INSTITUTION rows come with Stage 7 (the DB refuses them until then). */
export const CUSTODY_LOCATION_KINDS = ['COUNTER', 'LOCKER', 'INSTITUTION'] as const;
export type CustodyLocationKind = (typeof CUSTODY_LOCATION_KINDS)[number];

/**
 * Who or what is on one side of a custody event or hand-over. LOCATION = a counter or locker row (with the accountable
 * person there); STAFF = a person carrying the gold (in transit); CUSTOMER (3b hand-back); INSTITUTION (Stage 7, reserved);
 * EXTERNAL_LENDER (Stage 5 takeover collection, reserved; never a "to" side).
 */
// Stage 6 · E2 appends EXTERNAL_BUYER (the buyer of recovered gold; only the to-side of RELEASE_TO_BUYER).
export const CUSTODY_PARTY_KINDS = ['LOCATION', 'STAFF', 'CUSTOMER', 'INSTITUTION', 'EXTERNAL_LENDER', 'EXTERNAL_BUYER'] as const;
export type CustodyPartyKind = (typeof CUSTODY_PARTY_KINDS)[number];

/**
 * One physical fact about a lot (custody_events, append-only). INTAKE = booked at the counter (3a booking);
 * OPENING = an imported loan's gold registered (Q14); HANDOVER = a received hand-over; AUDIT_WEIGH = a surprise-audit
 * re-weigh (no move); VERIFICATION_WEIGH = the OH's re-weigh of a frozen lot (through a VERIFICATION hand-over, or by
 * the OH already holding it — no move); RELEASE_TO_CUSTOMER (3b); COLLECTION (Stage 5).
 */
// Stage 5 appends RELEASE_TO_LENDER: a funded takeover's gold handed to the new lender (TAKEOVER_FUNDING_DELIVERY).
// Stage 6 · E2 appends RELEASE_TO_BUYER: recovered gold handed to its buyer (RECOVERY_SALE_DELIVERY; DV 4.158).
export const CUSTODY_EVENT_KINDS = ['INTAKE', 'OPENING', 'HANDOVER', 'AUDIT_WEIGH', 'VERIFICATION_WEIGH', 'RELEASE_TO_CUSTOMER', 'COLLECTION', 'RELEASE_TO_LENDER', 'RELEASE_TO_BUYER'] as const;
export type CustodyEventKind = (typeof CUSTODY_EVENT_KINDS)[number];
/** The only kinds a lot's first event (seq 1) may have — "every gram traceable from the first gram". */
export const FIRST_EVENT_KINDS = ['INTAKE', 'OPENING', 'COLLECTION'] as const satisfies readonly CustodyEventKind[];
/** The only kinds allowed on a frozen lot (DB trigger + kernel). */
export const FROZEN_LOT_EVENT_KINDS = ['VERIFICATION_WEIGH', 'AUDIT_WEIGH'] as const satisfies readonly CustodyEventKind[];

/** Where the weighed figure came from: SCALE (a weighing now) or APPRAISAL (INTAKE: the appraisal's Σ jewels). */
/** Stage 7 · B2b appends STATEMENT: an opening lot already at an institution at go-live, weighed by its statement. */
export const CUSTODY_WEIGHT_SOURCES = ['SCALE', 'APPRAISAL', 'STATEMENT'] as const;
export type CustodyWeightSource = (typeof CUSTODY_WEIGHT_SOURCES)[number];

// Stage 5 appends TAKEOVER_FUNDING_DELIVERY (staff → the new lender, two staff on two phones; lot RELEASED).
export const HANDOVER_PURPOSES = [
  'TRANSFER', 'VERIFICATION', 'RETURN_TO_CUSTOMER', 'PLEDGE_DELIVERY', 'PLEDGE_COLLECTION', 'TAKEOVER_COLLECTION', 'TAKEOVER_FUNDING_DELIVERY',
  // Stage 6 · E2: recovered gold sold to an outside buyer (staff → the buyer; a second staff member receives on another phone).
  'RECOVERY_SALE_DELIVERY',
] as const;
export type HandoverPurpose = (typeof HANDOVER_PURPOSES)[number];

export const HANDOVER_STATUSES = ['PENDING_RECEIPT', 'RECEIVED', 'RECEIVED_FROZEN', 'CANCELLED'] as const;
export type HandoverStatus = (typeof HANDOVER_STATUSES)[number];

export const FREEZE_CAUSES = ['WEIGHT_MISMATCH', 'PHOTO_MISMATCH', 'AUDIT_MISMATCH', 'AUDIT_MISSING', 'SYNC_CONFLICT', 'STAFF_FLAG'] as const;
export type FreezeCause = (typeof FREEZE_CAUSES)[number];

/** gold_lot_changes.kind — the only ways a lot's reference, owner or status changes (Stage 4 owns the table; 3b / 7 write their kinds). */
export const LOT_CHANGE_KINDS = [
  'REFERENCE_CORRECTION', 'OPENING_REFERENCE', 'PART_RELEASE', 'CLOSURE_RELEASE', 'TO_STOCK', 'RENEWAL_REPOINT', 'PLEDGE_OUT', 'PLEDGE_RETURN',
  // Stage 5: a takeover lot converted (part: reference reduced, owner stays TAKEOVER; last: owner TAKEOVER → LOAN).
  'TAKEOVER_CONVERSION',
  // Stage 6 · E2: the gold of a loan sold in recovery leaves the loan (owner STOCK, FOR_SALE until it is handed to the buyer).
  'RECOVERY_SALE',
] as const;
export type LotChangeKind = (typeof LOT_CHANGE_KINDS)[number];

export const LOCKER_AUDIT_STATUSES = ['SCHEDULED', 'IN_PROGRESS', 'AWAITING_COUNTERSIGN', 'COMPLETED', 'CANCELLED'] as const;
export type LockerAuditStatus = (typeof LOCKER_AUDIT_STATUSES)[number];

export const AUDIT_ITEM_RESULTS = ['MATCH', 'MISMATCH', 'MISSING', 'MOVED'] as const;
export type AuditItemResult = (typeof AUDIT_ITEM_RESULTS)[number];

export const INSURANCE_SCOPES = ['LOCATIONS', 'IN_TRANSIT'] as const;
export type InsuranceScope = (typeof INSURANCE_SCOPES)[number];

export const INSURANCE_CHECK_STATUSES = ['OK', 'EXCEEDS_COVER', 'NO_POLICY', 'EXPIRING', 'NO_RATE', 'SETTING_NOT_SET'] as const;
export type InsuranceCheckStatus = (typeof INSURANCE_CHECK_STATUSES)[number];

/** DAILY = the insurance-check job; PICKUP = after a runner takes gold (checkTransitCover). */
export const INSURANCE_CHECK_TRIGGERS = ['DAILY', 'PICKUP'] as const;
export type InsuranceCheckTrigger = (typeof INSURANCE_CHECK_TRIGGERS)[number];

export const INSURANCE_POLICY_STATUSES = ['ACTIVE', 'WITHDRAWN'] as const;
export type InsurancePolicyStatus = (typeof INSURANCE_POLICY_STATUSES)[number];

export const GEO_STATUSES = ['OK', 'DENIED', 'UNAVAILABLE', 'NOT_REQUIRED'] as const;
export type GeoStatus = (typeof GEO_STATUSES)[number];

/** Stage 5 appends COLLECTION (the runner's collection from a lender, queued offline). */
export const OFFLINE_ACTION_KINDS = ['START_HANDOVER', 'RECEIVE_HANDOVER', 'CHECKPOINT', 'COLLECTION'] as const;
export type OfflineActionKind = (typeof OFFLINE_ACTION_KINDS)[number];
export const OFFLINE_ACTION_RESULTS = ['APPLIED', 'CONFLICT', 'REJECTED'] as const;
export type OfflineActionResult = (typeof OFFLINE_ACTION_RESULTS)[number];

export const TRANSIT_PING_KINDS = ['DEPARTED', 'ARRIVED', 'PING'] as const;
export type TransitPingKind = (typeof TRANSIT_PING_KINDS)[number];

export const UNFREEZE_DECISIONS = ['APPROVE', 'REJECT'] as const;
export type UnfreezeDecision = (typeof UNFREEZE_DECISIONS)[number];

/** Q14 opening lots: registered by one person, confirmed (or rejected) by a second person on their own phone. */
export const OPENING_STATUSES = ['PENDING_CONFIRMATION', 'CONFIRMED', 'REJECTED'] as const;
export type OpeningStatus = (typeof OPENING_STATUSES)[number];

// ---------------------------------------------------------------- references

/** Hand-over references HO000001 (counter `custody.handover`); audit references AUD000001 (counter `custody.audit`). */
export const HANDOVER_REF_COUNTER = 'custody.handover';
export const AUDIT_REF_COUNTER = 'custody.audit';
export const HANDOVER_REF_PATTERN = /^HO[0-9]{6,}$/;
export const AUDIT_REF_PATTERN = /^AUD[0-9]{6,}$/;
const formatRef = (prefix: string, n: number) => {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('A reference number must be a positive whole number');
  return `${prefix}${String(n).padStart(6, '0')}`;
};
export const formatHandoverRef = (n: number): string => formatRef('HO', n);
export const formatAuditRef = (n: number): string => formatRef('AUD', n);

// ---------------------------------------------------------------- hand-over legs (purposes, stages, GPS)

/** The stage that brings each purpose. Stage 4 builds TRANSFER and VERIFICATION; the rest are refused by the release gate. */
export const PURPOSE_STAGE: Record<HandoverPurpose, '4' | '3b' | '5' | '6' | '7'> = {
  TRANSFER: '4', VERIFICATION: '4', RETURN_TO_CUSTOMER: '3b', PLEDGE_DELIVERY: '7', PLEDGE_COLLECTION: '7', TAKEOVER_COLLECTION: '5',
  TAKEOVER_FUNDING_DELIVERY: '5', RECOVERY_SALE_DELIVERY: '6',
};
/** The custody event a received hand-over of each purpose writes. */
export const PURPOSE_EVENT_KIND: Record<HandoverPurpose, CustodyEventKind> = {
  TRANSFER: 'HANDOVER', VERIFICATION: 'VERIFICATION_WEIGH', RETURN_TO_CUSTOMER: 'RELEASE_TO_CUSTOMER', PLEDGE_DELIVERY: 'HANDOVER',
  PLEDGE_COLLECTION: 'HANDOVER', TAKEOVER_COLLECTION: 'COLLECTION', TAKEOVER_FUNDING_DELIVERY: 'RELEASE_TO_LENDER', RECOVERY_SALE_DELIVERY: 'RELEASE_TO_BUYER',
};
/** Purposes Stage 4 serves (the others wait for their stage's release gate). */
export const STAGE4_PURPOSES = ['TRANSFER', 'VERIFICATION'] as const satisfies readonly HandoverPurpose[];

export interface HandoverLeg {
  from: CustodyPartyKind;
  to: CustodyPartyKind;
  /** Location (GPS) is recorded on any leg with a STAFF side — a person carrying gold outside a counter or locker (PDF §9.3). */
  gpsRequired: boolean;
}
const leg = (from: CustodyPartyKind, to: CustodyPartyKind): HandoverLeg => ({ from, to, gpsRequired: from === 'STAFF' || to === 'STAFF' });

/**
 * Allowed from → to kinds per purpose. TRANSFER: counter / locker / person to counter / locker / person (two different
 * people, two phones). VERIFICATION: to an OH (a person). 3b / 5 / 7 legs are listed so their stages need no change here.
 */
export const HANDOVER_LEGS: Record<HandoverPurpose, readonly HandoverLeg[]> = {
  TRANSFER: [leg('LOCATION', 'LOCATION'), leg('LOCATION', 'STAFF'), leg('STAFF', 'LOCATION'), leg('STAFF', 'STAFF')],
  VERIFICATION: [leg('LOCATION', 'STAFF'), leg('STAFF', 'STAFF')],
  RETURN_TO_CUSTOMER: [leg('LOCATION', 'CUSTOMER'), leg('STAFF', 'CUSTOMER')],
  PLEDGE_DELIVERY: [leg('STAFF', 'INSTITUTION')],
  PLEDGE_COLLECTION: [leg('INSTITUTION', 'STAFF')],
  TAKEOVER_COLLECTION: [leg('EXTERNAL_LENDER', 'STAFF')],
  TAKEOVER_FUNDING_DELIVERY: [leg('STAFF', 'EXTERNAL_LENDER'), leg('LOCATION', 'EXTERNAL_LENDER')],
  RECOVERY_SALE_DELIVERY: [leg('STAFF', 'EXTERNAL_BUYER'), leg('LOCATION', 'EXTERNAL_BUYER')],
};

/** The leg for this purpose and these sides, or null when the move is not allowed. */
export function findHandoverLeg(purpose: HandoverPurpose, from: CustodyPartyKind, to: CustodyPartyKind): HandoverLeg | null {
  return HANDOVER_LEGS[purpose].find((l) => l.from === from && l.to === to) ?? null;
}

// ---------------------------------------------------------------- weighing (design note: the scale reads GROSS)

export interface WeightComparison {
  /** Signed: weighed − reference (mg). Negative = lighter than the reference. */
  differenceMg: number;
  /** |difference| ≤ tolerance. Beyond it the lot freezes, always, in the same transaction. */
  withinTolerance: boolean;
}

const assertMg = (v: number, what: string, min = 0) => {
  if (!Number.isSafeInteger(v) || v < min || v > MAX_WEIGHT_MG) throw new RangeError(`${what} must be whole milligrams`);
};

/**
 * Compares a weighed gross with the lot's reference gross. Boundary: |d| = tolerance is within (no freeze);
 * tolerance + 1 mg freezes — both signs. With the tolerance unset the kernel passes 0 (decision 28 Nov), so any
 * difference freezes.
 */
export function compareWeight(referenceGrossMg: number, weighedGrossMg: number, toleranceMg: number): WeightComparison {
  assertMg(referenceGrossMg, 'The reference weight', 1);
  assertMg(weighedGrossMg, 'The weighed weight', 1);
  assertMg(toleranceMg, 'The tolerance');
  const differenceMg = weighedGrossMg - referenceGrossMg;
  return { differenceMg, withinTolerance: Math.abs(differenceMg) <= toleranceMg };
}

/** The net shown for a weighed gross: weighed gross − the lot's fixed stone weight (reference gross − reference net). */
export function netFromGross(weighedGrossMg: number, referenceGrossMg: number, referenceNetMg: number): number {
  assertMg(weighedGrossMg, 'The weighed weight', 1);
  assertMg(referenceGrossMg, 'The reference weight', 1);
  assertMg(referenceNetMg, 'The reference net weight', 1);
  if (referenceNetMg > referenceGrossMg) throw new RangeError('The reference net weight cannot exceed the reference gross weight');
  return weighedGrossMg - (referenceGrossMg - referenceNetMg);
}

// ---------------------------------------------------------------- the lot's place (gold_lots cache) and the replay model

/** gold_lots' place columns. COUNTER / LOCKER carry location_id; STAFF carries the holder (a person on the move). */
export interface LotPlace {
  location: GoldLotLocation;
  locationId: string | null;
  holderStaffId: string | null;
}

/** One side of a custody event, as stored (custody_events from_* / to_*). */
export interface CustodyParty {
  kind: CustodyPartyKind;
  locationId: string | null;
  /** The person on that side (at a LOCATION: the accountable person there; for STAFF: the carrier). */
  staffId: string | null;
}

/**
 * The lot's place after an event whose to-side is `to` (`toLocationKind` = the kind of the to location row, when
 * to.kind = LOCATION). The DB's deferred consistency trigger applies the same mapping.
 */
export function placeAfter(to: CustodyParty, toLocationKind: CustodyLocationKind | null): LotPlace {
  switch (to.kind) {
    case 'LOCATION':
      if (!to.locationId || !toLocationKind) throw new RangeError('A location side needs its location');
      return { location: toLocationKind, locationId: to.locationId, holderStaffId: to.staffId };
    case 'STAFF':
      if (!to.staffId) throw new RangeError('A person side needs the person');
      return { location: 'STAFF', locationId: null, holderStaffId: to.staffId };
    case 'CUSTOMER':
      return { location: 'CUSTOMER', locationId: null, holderStaffId: null };
    case 'INSTITUTION':
      return { location: 'INSTITUTION', locationId: null, holderStaffId: null };
    case 'EXTERNAL_LENDER':
      // Stage 5: only a funded takeover's RELEASE_TO_LENDER (TAKEOVER_FUNDING_DELIVERY) ends here; the lot is RELEASED.
      return { location: 'EXTERNAL_LENDER', locationId: null, holderStaffId: null };
    case 'EXTERNAL_BUYER':
      // Stage 6 · E2: only a recovery sale's RELEASE_TO_BUYER ends here; the lot is RELEASED.
      return { location: 'EXTERNAL_BUYER', locationId: null, holderStaffId: null };
  }
}

/** The event fields custodyReplay reads (ordered or not — it sorts by lot and seq). */
export interface CustodyReplayEvent {
  lotId: string;
  seq: number;
  kind: CustodyEventKind;
  to: CustodyParty;
  toLocationKind: CustodyLocationKind | null;
}

export interface ReplayedLot {
  place: LotPlace;
  lastSeq: number;
}

export class CustodyReplayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustodyReplayError';
  }
}

/**
 * The model the property tests and the consistency check use: each lot's place = the to-side of its last event.
 * Refuses a lot whose events have a gap, or whose first event is not INTAKE / OPENING / COLLECTION, or that has
 * another first-kind event later.
 */
export function custodyReplay(events: readonly CustodyReplayEvent[]): Map<string, ReplayedLot> {
  const byLot = new Map<string, CustodyReplayEvent[]>();
  for (const e of events) {
    const list = byLot.get(e.lotId) ?? [];
    list.push(e);
    byLot.set(e.lotId, list);
  }
  const out = new Map<string, ReplayedLot>();
  for (const [lotId, list] of byLot) {
    list.sort((a, b) => a.seq - b.seq);
    list.forEach((e, i) => {
      if (e.seq !== i + 1) throw new CustodyReplayError(`Lot ${lotId}: event ${i + 1} is missing (found seq ${e.seq})`);
      const first = (FIRST_EVENT_KINDS as readonly string[]).includes(e.kind);
      if ((i === 0) !== first) throw new CustodyReplayError(`Lot ${lotId}: event ${e.seq} (${e.kind}) cannot be ${i === 0 ? 'the first' : 'a later'} event`);
    });
    const last = list[list.length - 1]!;
    out.set(lotId, { place: placeAfter(last.to, last.toLocationKind), lastSeq: last.seq });
  }
  return out;
}

// ---------------------------------------------------------------- position totals (every gram traceable)

export interface Totals {
  count: number;
  grossMg: number;
  netMg: number;
}
/** A lot as the position reads it (gold_lots + where it is). */
export interface PositionLot extends LotPlace {
  lotId: string;
  status: GoldLotStatus;
  frozen: boolean;
  referenceGrossMg: number;
  referenceNetMg: number;
}
export interface PositionTotals {
  total: Totals;
  /** Key: placeKey(place) — `LOCATION:<id>`, `STAFF:<staffId>` (in transit), `CUSTOMER`, `INSTITUTION`. */
  byPlace: Map<string, Totals>;
  /** Every lot held by a person on the move (location STAFF). */
  inTransit: Totals;
  byStatus: Map<GoldLotStatus, Totals>;
  /** Frozen lots, in whatever place and status (a flag, not a status — §9 conflict 2). */
  frozen: Totals;
}

/** The grouping key of a lot's place. */
export function placeKey(p: LotPlace): string {
  if (p.location === 'COUNTER' || p.location === 'LOCKER') return `LOCATION:${p.locationId}`;
  if (p.location === 'STAFF') return `STAFF:${p.holderStaffId}`;
  return p.location;
}

const zero = (): Totals => ({ count: 0, grossMg: 0, netMg: 0 });
const add = (t: Totals, l: PositionLot) => {
  t.count += 1;
  t.grossMg += l.referenceGrossMg;
  t.netMg += l.referenceNetMg;
  if (!Number.isSafeInteger(t.grossMg) || !Number.isSafeInteger(t.netMg)) throw new RangeError('The total weight is too large to add up exactly');
};

/**
 * Sums reference weights by place, by status and frozen. Σ byPlace = Σ byStatus = total (tested), so every gram
 * held is in exactly one place. Lots RELEASED to the customer are counted (in place CUSTOMER) — the caller filters
 * what it holds.
 */
export function positionTotals(lots: readonly PositionLot[]): PositionTotals {
  const r: PositionTotals = { total: zero(), byPlace: new Map(), inTransit: zero(), byStatus: new Map(), frozen: zero() };
  for (const l of lots) {
    add(r.total, l);
    const k = placeKey(l);
    if (!r.byPlace.has(k)) r.byPlace.set(k, zero());
    add(r.byPlace.get(k)!, l);
    if (l.location === 'STAFF') add(r.inTransit, l);
    if (!r.byStatus.has(l.status)) r.byStatus.set(l.status, zero());
    add(r.byStatus.get(l.status)!, l);
    if (l.frozen) add(r.frozen, l);
  }
  return r;
}

// ---------------------------------------------------------------- surprise audits: sample size and the seeded sample

export const AUDIT_FREQUENCIES = ['WEEKLY', 'DAILY', 'MONTHLY'] as const;
export type AuditFrequency = (typeof AUDIT_FREQUENCIES)[number];
export const AUDIT_SAMPLE_KINDS = ['PERCENT_OF_LOTS', 'LOTS_PER_LOCKER'] as const;
export type AuditSampleKind = (typeof AUDIT_SAMPLE_KINDS)[number];

export interface AuditSampleRule {
  kind: AuditSampleKind;
  /** PERCENT_OF_LOTS: whole percent 1–100; LOTS_PER_LOCKER: lots. */
  value: number;
  /** At least this many lots per locker (never more than the locker holds). */
  minimumLots: number;
}

/**
 * How many lots of one locker an audit samples. PERCENT_OF_LOTS: ⌈lots × value ÷ 100⌉ (rounded up, so the audit never
 * samples less than the MD's percentage); LOTS_PER_LOCKER: value. Then at least minimumLots, and never more than the
 * locker holds. Worked examples in custody.test.ts.
 */
export function auditSampleSize(rule: AuditSampleRule, lotCount: number): number {
  if (!Number.isSafeInteger(lotCount) || lotCount < 0) throw new RangeError('The lot count must be a whole number');
  if (!Number.isSafeInteger(rule.value) || rule.value < 1 || !Number.isSafeInteger(rule.minimumLots) || rule.minimumLots < 0) {
    throw new RangeError('The sample rule must use whole numbers');
  }
  if (rule.kind === 'PERCENT_OF_LOTS' && rule.value > 100) throw new RangeError('A percentage is at most 100');
  const base = rule.kind === 'PERCENT_OF_LOTS' ? Math.ceil((lotCount * rule.value) / 100) : rule.value;
  return Math.min(lotCount, Math.max(base, rule.minimumLots));
}

/** The hash committed when an audit is created (locker_audits.seed_hash): sha256 hex of the seed's UTF-8 bytes. The DB checks it at reveal. */
export const auditSeedHash = (seed: string): string => sha256Hex(seed);

/**
 * The audit sample, deterministic for a seed: rank each lot id by sha256(`${seed}:${lotId}`) (hex, ascending) and take
 * the first n. Anyone can re-derive it from the revealed seed with a standard sha256 tool. The input order does not
 * matter; duplicates are removed.
 */
export function selectSample(lotIds: readonly string[], seed: string, n: number): string[] {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('The sample size must be a whole number');
  if (seed.length < 16) throw new RangeError('The seed must be at least 16 characters');
  return [...new Set(lotIds)]
    .map((id) => ({ id, rank: sha256Hex(`${seed}:${id}`) }))
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
    .slice(0, n)
    .map((x) => x.id);
}

// ---------------------------------------------------------------- insurance

export const INSURANCE_VALUATION_BASES = ['METAL_VALUE_LATEST_APPROVED_RATE', 'METAL_VALUE_BOOKING_RATE', 'LOAN_PRINCIPAL_OUTSTANDING'] as const;
export type InsuranceValuationBasis = (typeof INSURANCE_VALUATION_BASES)[number];

export interface InsuranceStatusInput {
  /** The held value per the valuation basis (paise); null when no approved rate could value it. */
  heldPaise: bigint | null;
  /** Σ cover of the active policies for this coverage (paise); null when there is none. */
  coverPaise: bigint | null;
  /** The earliest valid_to among those policies (YYYY-MM-DD); null when there is none. */
  validTo: string | null;
  /** YYYY-MM-DD (IST). */
  asOf: string;
  expiryWarningDays: number;
  /** Optional early warning: held ≥ this percent of the cover. Null = not used. */
  earlyWarningPercentOfCover: number | null;
}

export interface InsuranceStatusResult {
  status: Exclude<InsuranceCheckStatus, 'SETTING_NOT_SET'>;
  exceedsCover: boolean;
  expiring: boolean;
  earlyWarning: boolean;
  /** Days from asOf to validTo (0 = expires today); null with no policy. */
  daysToExpiry: number | null;
}

const dayNumber = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000;

/**
 * PDF §9.4: alert when holdings exceed the cover (held > cover; held = cover is OK) or a policy is expiring
 * (validTo − asOf ≤ expiryWarningDays). One status, by precedence NO_POLICY > NO_RATE > EXCEEDS_COVER > EXPIRING > OK;
 * the flags say everything that holds. The optional early warning (held × 100 ≥ cover × percent) is a flag only.
 */
export function insuranceStatus(i: InsuranceStatusInput): InsuranceStatusResult {
  if (!isIsoDate(i.asOf) || (i.validTo !== null && !isIsoDate(i.validTo))) throw new RangeError('Dates must be YYYY-MM-DD');
  if (!Number.isSafeInteger(i.expiryWarningDays) || i.expiryWarningDays < 0) throw new RangeError('The warning days must be a whole number');
  if (i.coverPaise === null || i.validTo === null || i.coverPaise <= 0n || i.validTo < i.asOf) {
    return { status: 'NO_POLICY', exceedsCover: false, expiring: false, earlyWarning: false, daysToExpiry: null };
  }
  const daysToExpiry = dayNumber(i.validTo) - dayNumber(i.asOf);
  const expiring = daysToExpiry <= i.expiryWarningDays;
  if (i.heldPaise === null) return { status: 'NO_RATE', exceedsCover: false, expiring, earlyWarning: false, daysToExpiry };
  const exceedsCover = i.heldPaise > i.coverPaise;
  const pct = i.earlyWarningPercentOfCover;
  const earlyWarning = pct !== null && i.heldPaise * 100n >= i.coverPaise * BigInt(pct);
  const status = exceedsCover ? 'EXCEEDS_COVER' : expiring ? 'EXPIRING' : 'OK';
  return { status, exceedsCover, expiring, earlyWarning, daysToExpiry };
}

// ---------------------------------------------------------------- settings shapes (registry `required(...)`, no defaults — plan §3.6)

const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Enter a time like 18:30');
const minutes = (max: number) => z.number().int('Use whole minutes').min(1, 'At least 1 minute').max(max, `At most ${max} minutes`);

/** custody.weightToleranceMg: mg; while unset the kernel uses 0 (decision 28 Nov — any difference freezes). */
export const weightToleranceSettingSchema = z.number().int('Use whole milligrams').min(0, 'Use 0 or more').max(100_000, 'At most 100000 mg (100 g)');
export const handoverAlertSettingSchema = z
  .object({ receiverAfterMinutes: minutes(1440), ohAfterMinutes: minutes(10_080) })
  .refine((v) => v.ohAfterMinutes >= v.receiverAfterMinutes, { message: 'Tell the OH after reminding the receiver', path: ['ohAfterMinutes'] });
export const COUNTER_TO_LOCKER_MODES = ['WITHIN_MINUTES', 'BY_TIME_OF_DAY'] as const;
export const counterToLockerSettingSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('WITHIN_MINUTES'), minutes: minutes(1440) }),
  z.object({ mode: z.literal('BY_TIME_OF_DAY'), time: hhmm }),
]);
export const unfreezeSettingSchema = z.object({ excludeInvolvedStaff: z.boolean(), allowReferenceCorrection: z.boolean() });
/** Q12: the second person's roles — the holders of custody.audit.countersign (OH, Compliance). */
export const AUDIT_SECOND_PERSON_ROLES = ['OH', 'COMPLIANCE'] as const;
export const auditSettingSchema = z.object({
  frequency: z.enum(AUDIT_FREQUENCIES, 'Choose how often'),
  sample: z
    .object({
      kind: z.enum(AUDIT_SAMPLE_KINDS, 'Choose how the sample is sized'),
      value: z.number().int('Use a whole number').min(1, 'At least 1'),
      minimumLots: z.number().int('Use a whole number').min(0, 'Use 0 or more').max(1000, 'At most 1000'),
    })
    .refine((s) => s.kind !== 'PERCENT_OF_LOTS' || s.value <= 100, { message: 'A percentage is at most 100', path: ['value'] })
    .refine((s) => s.kind !== 'LOTS_PER_LOCKER' || s.value <= 1000, { message: 'At most 1000 lots', path: ['value'] }),
  startWindow: z.object({ from: hhmm, to: hhmm }).refine((w) => w.from < w.to, { message: 'The window must end after it starts', path: ['to'] }),
  completeWithinHours: z.number().int('Use whole hours').min(1, 'At least 1 hour').max(168, 'At most 168 hours'),
  secondPersonRoles: z.array(z.enum(AUDIT_SECOND_PERSON_ROLES)).min(1, 'Choose at least one role').refine((l) => new Set(l).size === l.length, 'Each role once'),
});
export const OPENING_SHEET_DIFFERENCE_RULES = ['FLAG_TO_OH', 'FREEZE', 'IGNORE'] as const;
export const openingLotsSettingSchema = z.object({ sheetWeightDifference: z.enum(OPENING_SHEET_DIFFERENCE_RULES, 'Choose what happens on a difference') });
export const transitAlertSettingSchema = z
  .object({ ohAfterMinutes: minutes(10_080), mdAfterMinutes: minutes(10_080) })
  .refine((v) => v.mdAfterMinutes >= v.ohAfterMinutes, { message: 'Tell the MDs after the OH', path: ['mdAfterMinutes'] });
export const RUNNER_LOCATION_RULES = ['REFUSE', 'ALLOW_WITH_REASON_AND_ALERT'] as const;
export const runnerLocationSettingSchema = z.object({ whenUnavailable: z.enum(RUNNER_LOCATION_RULES, 'Choose what happens without a location') });
export const syncConflictSettingSchema = z.object({ freezeLot: z.boolean() });
export const insuranceCheckSettingSchema = z.object({
  valuationBasis: z.enum(INSURANCE_VALUATION_BASES, 'Choose how the gold is valued'),
  expiryWarningDays: z.number().int('Use whole days').min(0, 'Use 0 or more').max(365, 'At most 365 days'),
  earlyWarningPercentOfCover: z.number().int('Use a whole percent').min(1, 'At least 1').max(100, 'At most 100').nullable(),
});
export type HandoverAlertSetting = z.output<typeof handoverAlertSettingSchema>;
export type CounterToLockerSetting = z.output<typeof counterToLockerSettingSchema>;
export type UnfreezeSetting = z.output<typeof unfreezeSettingSchema>;
export type AuditSetting = z.output<typeof auditSettingSchema>;
export type OpeningLotsSetting = z.output<typeof openingLotsSettingSchema>;
export type TransitAlertSetting = z.output<typeof transitAlertSettingSchema>;
export type RunnerLocationSetting = z.output<typeof runnerLocationSettingSchema>;
export type SyncConflictSetting = z.output<typeof syncConflictSettingSchema>;
export type InsuranceCheckSetting = z.output<typeof insuranceCheckSettingSchema>;

// ---------------------------------------------------------------- input schemas (every Stage 4 service; parsed with parseInput)

const uuid = (msg = 'Pick one from the list') => z.uuid(msg);
const isoDate = z.string().refine(isIsoDate, 'Enter a date as YYYY-MM-DD');
const note = (min: number, max: number, what: string) =>
  z.string().trim().min(min, `${what} (at least ${min} characters)`).max(max, `At most ${max} characters`);

/** A weight typed in grams with up to 3 decimals ("12.345") → whole mg (grams-strict: never strips commas). */
export const gramsInput = z.string().transform((s, ctx) => {
  try {
    const mg = parseGramsStrict(s);
    if (mg <= 0) {
      ctx.addIssue({ code: 'custom', message: 'Enter a weight above 0 g' });
      return z.NEVER;
    }
    return mg;
  } catch (e) {
    ctx.addIssue({ code: 'custom', message: e instanceof Error ? e.message : 'Enter grams like 12.345' });
    return z.NEVER;
  }
});

/** A stored custody / reference photo key (the services check exactly whose key it is with their own regex). */
export const custodyPhotoKeyInput = z.string().regex(/^vault\/[A-Za-z0-9/._-]{1,300}$/, 'Take the photo again');
const photos = (min: number) => z.array(custodyPhotoKeyInput).min(min, min === 1 ? 'Take at least one photo of the whole lot' : `At least ${min} photos`).max(8, 'At most 8 photos');

/**
 * Where the phone was. OK carries latitude / longitude / accuracy; DENIED (permission off) and UNAVAILABLE (no fix)
 * carry no position and may carry the person's reason; NOT_REQUIRED for legs with no STAFF side.
 */
export const geoSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('OK'),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracyM: z.number().min(0).max(100_000).nullable().default(null),
  }),
  z.object({ status: z.literal('DENIED'), reason: z.string().trim().max(300).nullable().default(null) }),
  z.object({ status: z.literal('UNAVAILABLE'), reason: z.string().trim().max(300).nullable().default(null) }),
  z.object({ status: z.literal('NOT_REQUIRED') }),
]);
export type GeoInput = z.output<typeof geoSchema>;

/** Offline fields (C): the client action id (a replay is a no-op) and the phone's clock when it was done. */
const offlineFields = {
  clientActionId: z.uuid().nullable().default(null),
  deviceRecordedAt: z.iso.datetime({ offset: true }).nullable().default(null),
};

/** The receiving side of a new hand-over: a location (with a named person or a role there) or a named person. */
export const handoverToSchema = z
  .object({
    // Stage 5 D: EXTERNAL_LENDER = a funded takeover's gold to its new lender (TAKEOVER_FUNDING_DELIVERY; a second staff receives).
    // Stage 6 · E2: EXTERNAL_BUYER = recovered gold to its buyer (RECOVERY_SALE_DELIVERY; a second staff receives).
    kind: z.enum(['LOCATION', 'STAFF', 'CUSTOMER', 'INSTITUTION', 'EXTERNAL_LENDER', 'EXTERNAL_BUYER'], 'Choose where the gold goes'),
    locationId: z.uuid().nullable().default(null),
    staffId: z.uuid().nullable().default(null),
    role: z.enum(ROLES).nullable().default(null),
  })
  .refine((t) => (t.kind === 'LOCATION') === (t.locationId !== null), { message: 'Choose the counter or locker', path: ['locationId'] })
  .refine((t) => t.kind !== 'STAFF' || t.staffId !== null, { message: 'Choose the person', path: ['staffId'] })
  .refine((t) => t.staffId !== null || t.role !== null, { message: 'Choose who receives it', path: ['staffId'] });

/** A: the giver starts a hand-over on their phone (PENDING_RECEIPT). */
export const startHandoverInputSchema = z.object({
  lotId: uuid('Choose the lot'),
  purpose: z.enum(HANDOVER_PURPOSES, 'Choose why the gold moves'),
  to: handoverToSchema,
  /** Optional giver photos (the receiver's photos are required). */
  giverPhotoKeys: z.array(custodyPhotoKeyInput).max(8, 'At most 8 photos').default([]),
  geo: geoSchema,
  /** 3b part release only; null = the whole lot. */
  jewelIds: z.array(z.uuid()).min(1).nullable().default(null),
  ...offlineFields,
});
export type StartHandoverInput = z.output<typeof startHandoverInputSchema>;

/** A: the receiver re-weighs (gross, in grams), photographs and confirms on their own phone. */
export const receiveHandoverInputSchema = z
  .object({
    handoverId: uuid('Choose the hand-over'),
    weighedGrossGrams: gramsInput,
    photoKeys: photos(1),
    photoMismatch: z.boolean().default(false),
    photoMismatchNote: z.string().trim().max(500).nullable().default(null),
    geo: geoSchema,
    ...offlineFields,
  })
  .refine((v) => !v.photoMismatch || (v.photoMismatchNote ?? '').length >= 3, { message: 'Say what looks different (at least 3 characters)', path: ['photoMismatchNote'] });
export type ReceiveHandoverInput = z.output<typeof receiveHandoverInputSchema>;

export const cancelHandoverInputSchema = z.object({ handoverId: uuid('Choose the hand-over'), reason: note(3, 500, 'Say why it is cancelled') });
export const flagLotInputSchema = z.object({
  lotId: uuid('Choose the lot'),
  note: note(3, 500, 'Say what looks wrong'),
  photoKeys: z.array(custodyPhotoKeyInput).max(8).default([]),
});
/** A: an OH designates themselves to verify a frozen lot (the holder then hands it over with purpose VERIFICATION). */
export const designateVerificationInputSchema = z.object({ freezeId: uuid('Choose the frozen lot') });
/** A: the OH already holding a frozen lot re-weighs it (VERIFICATION_WEIGH, no move). */
export const weighForVerificationInputSchema = z.object({
  freezeId: uuid('Choose the frozen lot'),
  weighedGrossGrams: gramsInput,
  photoKeys: photos(1),
  geo: geoSchema,
});
export const referenceCorrectionInputSchema = z
  .object({
    grossGrams: gramsInput,
    netGrams: gramsInput,
    photoKeys: photos(1),
    reason: note(3, 500, 'Say why the original weighing was wrong'),
  })
  .refine((c) => c.netGrams <= c.grossGrams, { message: 'The net weight cannot be more than the gross weight', path: ['netGrams'] });
/** A: the OH proposes to unfreeze (investigation note + the verification weighing; optional reference correction, Q7c). */
export const proposeUnfreezeInputSchema = z.object({
  freezeId: uuid('Choose the frozen lot'),
  investigationNote: note(10, 2000, 'Write what the investigation found'),
  verificationEventId: uuid('Weigh the lot for verification first'),
  referenceCorrection: referenceCorrectionInputSchema.nullable().default(null),
});
/** A: a different person, an MD, decides. A rejection, and an approval that corrects the reference, need a written note (Q7c). */
export const decideUnfreezeInputSchema = z
  .object({
    requestId: uuid('Choose the request'),
    decision: z.enum(UNFREEZE_DECISIONS, 'Approve or reject'),
    note: z.string().trim().max(1000).nullable().default(null),
  })
  .refine((d) => d.decision === 'APPROVE' || (d.note ?? '').length >= 3, { message: 'Say why it is rejected (at least 3 characters)', path: ['note'] });
/** A: lot no. / loan sub-head / CID / customer name — always POSTed (no text in URLs). */
export const findLotsInputSchema = z.object({ query: z.string().trim().min(2, 'Type at least 2 characters').max(80) });
/** A (route): which lot and which hand-over / audit item / opening the photo belongs to. */
export const custodyPhotoUploadInputSchema = z.object({ lotId: uuid('Choose the lot'), scopeId: uuid('Choose the hand-over') });

/** B: a locker of a branch (the COUNTER exists already, one per branch). */
export const createLocationInputSchema = z.object({
  branchId: uuid('Choose the branch'),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{0,19}$/, 'Use capital letters, digits, - or _ (up to 20)'),
  name: note(1, 60, 'Enter the name'),
});
const expectedVersion = z.number().int().min(1);
export const renameLocationInputSchema = z.object({ locationId: uuid('Choose the locker'), name: note(1, 60, 'Enter the name'), expectedVersion });
export const setLocationActiveInputSchema = z.object({ locationId: uuid('Choose the locker'), active: z.boolean(), expectedVersion });
export const startAuditInputSchema = z.object({ auditId: uuid('Choose the audit') });
export const weighAuditLotInputSchema = z
  .object({
    auditItemId: uuid('Choose the lot'),
    weighedGrossGrams: gramsInput,
    photoKeys: photos(1),
    photoMismatch: z.boolean().default(false),
    photoMismatchNote: z.string().trim().max(500).nullable().default(null),
  })
  .refine((v) => !v.photoMismatch || (v.photoMismatchNote ?? '').length >= 3, { message: 'Say what looks different (at least 3 characters)', path: ['photoMismatchNote'] });
export const markAuditLotMissingInputSchema = z.object({ auditItemId: uuid('Choose the lot'), note: note(3, 500, 'Say where you looked') });
export const countersignAuditInputSchema = z.object({ auditId: uuid('Choose the audit') });
export const completeAuditInputSchema = z.object({ auditId: uuid('Choose the audit') });
export const cancelAuditInputSchema = z.object({ auditId: uuid('Choose the audit'), reason: note(3, 500, 'Say why it is cancelled') });
/** B (Q14): one purity line of an imported loan's gold, weighed now. */
export const openingLineInputSchema = z
  .object({
    purityPpt: z.number().int().min(1).max(999),
    grossGrams: gramsInput,
    netGrams: gramsInput,
    jewelCount: z.number().int('Use a whole number').min(1, 'At least 1 jewel').max(500),
    description: note(1, 300, 'Describe the jewels'),
  })
  .refine((l) => l.netGrams <= l.grossGrams, { message: 'The net weight cannot be more than the gross weight', path: ['netGrams'] });
export const registerOpeningLotInputSchema = z.object({
  loanId: uuid('Choose the loan'),
  lines: z.array(openingLineInputSchema).min(1, 'Add at least one purity line').max(20),
  photoKeys: photos(1),
});
export const confirmOpeningLotInputSchema = z
  .object({ openingId: uuid('Choose the registration'), decision: z.enum(['CONFIRM', 'REJECT']), note: z.string().trim().max(500).nullable().default(null) })
  .refine((d) => d.decision === 'CONFIRM' || (d.note ?? '').length >= 3, { message: 'Say why it is rejected', path: ['note'] });

/** C: a runner checkpoint (DEPARTED / ARRIVED / PING) for the lots they carry. */
export const recordCheckpointInputSchema = z.object({
  kind: z.enum(TRANSIT_PING_KINDS),
  lotIds: z.array(z.uuid()).min(1).max(100),
  geo: geoSchema,
  ...offlineFields,
});
/** Stage 5: a queued collection from another lender (recorded by @mmgc/takeovers through registerCollectionRecorder). */
export const offlineCollectionPayloadSchema = z.object({
  takeoverId: z.uuid(), lotId: z.uuid(), weighedGrossMg: z.number().int().positive().max(100_000_000), photoKeys: z.array(z.string().min(1)).min(1).max(8),
  weighedOutside: z.boolean(), geo: geoSchema,
});
/** C: one queued field action (offline). The payload carries lot ids, weights, photo keys and device times — never customer data. */
export const offlineActionSchema = z.discriminatedUnion('kind', [
  z.object({ id: z.uuid(), kind: z.literal('START_HANDOVER'), deviceRecordedAt: z.iso.datetime({ offset: true }), payload: startHandoverInputSchema }),
  z.object({ id: z.uuid(), kind: z.literal('RECEIVE_HANDOVER'), deviceRecordedAt: z.iso.datetime({ offset: true }), payload: receiveHandoverInputSchema }),
  z.object({ id: z.uuid(), kind: z.literal('CHECKPOINT'), deviceRecordedAt: z.iso.datetime({ offset: true }), payload: recordCheckpointInputSchema }),
  // Stage 5: the runner's collection from another lender (the lot id is made on the phone; photos keyed to it and the takeover).
  z.object({ id: z.uuid(), kind: z.literal('COLLECTION'), deviceRecordedAt: z.iso.datetime({ offset: true }), payload: offlineCollectionPayloadSchema }),
]);
export type OfflineActionInput = z.output<typeof offlineActionSchema>;
/** C: a sync batch, applied in device order. */
export const syncBatchSchema = z.object({ actions: z.array(offlineActionSchema).min(1).max(50) });
export const resolveSyncConflictInputSchema = z.object({ offlineActionId: uuid('Choose the conflict'), note: note(3, 1000, 'Say what was found') });

/** D: the gold position as of a day, all branches the actor may see or one. */
export const goldPositionQuerySchema = z.object({ asOf: isoDate, branchId: z.uuid().nullable().default(null) });
/** D: the lots behind one number of the position. */
export const positionLotsQuerySchema = z.object({
  asOf: isoDate,
  branchId: z.uuid().nullable().default(null),
  place: z.string().max(60).nullable().default(null),
  concernId: z.uuid().nullable().default(null),
  purityPpt: z.number().int().min(1).max(999).nullable().default(null),
  status: z.enum(GOLD_LOT_STATUSES).nullable().default(null),
  frozen: z.boolean().nullable().default(null),
  page: z.number().int().min(1).default(1),
});
/** D: a new insurance policy (an edit = withdraw + a new row). */
export const savePolicyInputSchema = z
  .object({
    insurer: note(1, 120, 'Enter the insurer'),
    policyNo: note(1, 60, 'Enter the policy number'),
    coverPaise: positivePaiseString,
    scope: z.enum(INSURANCE_SCOPES, 'Choose what the policy covers'),
    branchId: z.uuid().nullable().default(null),
    locationIds: z.array(z.uuid()).min(1).nullable().default(null),
    validFrom: isoDate,
    validTo: isoDate,
    fileKey: z.string().regex(/^vault\/[A-Za-z0-9/._-]{1,300}$/).nullable().default(null),
    replacesPolicyId: z.uuid().nullable().default(null),
  })
  .refine((p) => p.validFrom <= p.validTo, { message: 'The policy must end on or after it starts', path: ['validTo'] })
  .refine((p) => (p.scope === 'LOCATIONS') === (p.locationIds !== null), { message: 'Choose the lockers it covers', path: ['locationIds'] });
export const withdrawPolicyInputSchema = z.object({ policyId: uuid('Choose the policy'), reason: note(3, 500, 'Say why it is withdrawn') });

// ---------------------------------------------------------------- photo keys

const UUID_RE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PHOTO_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** 'vault/gold-lots/<lotId>/custody/<scopeId>/<uuid>.<ext>' — scope = the hand-over, audit item or opening the photo belongs to. */
export function custodyPhotoS3Key(lotId: string, scopeId: string, photoId: string, mime: string): string {
  const ext = PHOTO_EXT[mime];
  if (!ext) throw new RangeError(`Unsupported photo type: ${mime}`);
  for (const id of [lotId, scopeId, photoId]) if (!new RegExp(`^${UUID_RE}$`).test(id)) throw new RangeError('Photo keys are built from ids');
  return `vault/gold-lots/${lotId}/custody/${scopeId}/${photoId}.${ext}`;
}
/** Exactly a key custodyPhotoS3Key makes for this lot and scope (never a prefix check — security m2). */
export const isCustodyPhotoKey = (lotId: string, scopeId: string, key: string): boolean =>
  new RegExp(`^${UUID_RE}$`).test(lotId) && new RegExp(`^${UUID_RE}$`).test(scopeId)
  && new RegExp(`^vault/gold-lots/${lotId}/custody/${scopeId}/${UUID_RE}\\.(jpg|png|webp)$`).test(key);
