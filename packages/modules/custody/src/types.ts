// Stage 4 contracts (shared — controller only): the result types every custody service returns. Inputs are the zod
// schemas in @mmgc/domain custody.ts (services take `input: unknown` and parse with parseInput). Weights are whole mg,
// money bigint paise, dates YYYY-MM-DD (IST), times Date.
import type {
  AuditItemResult, AuditSetting, CounterToLockerSetting, CustodyEventKind, CustodyLocationKind, CustodyParty, FreezeCause, GeoInput, GoldLotLocation,
  GoldLotOwnerKind, GoldLotStatus, HandoverAlertSetting, HandoverPurpose, HandoverStatus, InsuranceCheckSetting, InsuranceCheckStatus,
  InsuranceScope, LockerAuditStatus, OfflineActionKind, OfflineActionResult, OpeningLotsSetting, OpeningStatus, Role, RunnerLocationSetting,
  SyncConflictSetting, TransitAlertSetting, TransitPingKind, UnfreezeDecision, UnfreezeSetting,
} from '@mmgc/domain';

// ---------------------------------------------------------------- kernel (core.ts)

/** A gold_lots row locked FOR UPDATE by lockLot (the kernel's view of it). */
export interface LockedLot {
  id: string;
  lotNo: string;
  branchId: string;
  customerId: string | null;
  ownerKind: GoldLotOwnerKind;
  status: GoldLotStatus;
  location: GoldLotLocation;
  locationId: string | null;
  holderStaffId: string | null;
  referenceGrossMg: number;
  referenceNetMg: number;
  referencePhotoKeys: string[];
  frozen: boolean;
  lastEventSeq: number;
  version: number;
}

/**
 * Every custody setting, read once (custodySettings). Required settings are null while no MD has saved them — the
 * caller refuses / waits with SETTINGS[key].notSetMessage and raises custody.settingsMissing. The one exception is the
 * tolerance: while unset it is 0 mg (decision 28 Nov 2026) and `toleranceSet` is false (show the "any difference
 * freezes" banner). An unreadable stored value throws SettingUnreadableError (fails closed).
 */
export interface CustodySettings {
  weightToleranceMg: number;
  toleranceSet: boolean;
  handoverAlert: HandoverAlertSetting | null;
  counterToLocker: CounterToLockerSetting | null;
  unfreeze: UnfreezeSetting | null;
  audit: AuditSetting | null;
  openingLots: OpeningLotsSetting | null;
  transitAlert: TransitAlertSetting | null;
  runnerLocation: RunnerLocationSetting | null;
  /** While unset a sync conflict freezes the lot (fail closed, plan §3.6): use `syncConflictFreezesLot`. */
  syncConflict: SyncConflictSetting | null;
  syncConflictFreezesLot: boolean;
  insuranceCheck: InsuranceCheckSetting | null;
  /** The keys still unset (custody.weightToleranceMg included while unset). */
  missing: string[];
}

/**
 * One weighing (or move) for recordCustodyEventInTx. INTAKE / OPENING / COLLECTION have their own kernel functions.
 * `from` must be where the lot is (the DB checks it); for AUDIT_WEIGH and an OH's no-move VERIFICATION_WEIGH, `to` = `from`.
 */
export interface CustodyEventDraft {
  lotId: string;
  /**
   * Stage 5: COLLECTION = a takeover lot's first event, recorded by the runner at the lender (from EXTERNAL_LENDER to the
   * runner — no hand-over), compared at `toleranceOverrideMg`; RELEASE_TO_LENDER = the receipt of a
   * TAKEOVER_FUNDING_DELIVERY hand-over (to EXTERNAL_LENDER; the lot is RELEASED when the weighing matches).
   */
  kind: Extract<CustodyEventKind, 'HANDOVER' | 'AUDIT_WEIGH' | 'VERIFICATION_WEIGH' | 'RELEASE_TO_CUSTOMER' | 'COLLECTION' | 'RELEASE_TO_LENDER' | 'RELEASE_TO_BUYER'>;
  from: CustodyParty;
  to: CustodyParty;
  /** The scale's gross reading (whole mg). */
  weighedGrossMg: number;
  /** ≥ 1 photo of the whole lot (keys already stored — S3 writes happen before the transaction). */
  photoKeys: readonly string[];
  /** The receiver's / auditor's "the photos look different" flag (freezes the lot as PHOTO_MISMATCH). */
  photoMismatchNote?: string | null;
  handoverId?: string | null;
  auditItemId?: string | null;
  /** C: the offline action this came from (offline = true, its device time). */
  offlineActionId?: string | null;
  deviceRecordedAt?: Date | null;
  geo: GeoInput;
  /**
   * Stage 5, COLLECTION only (required there, refused for every other kind): the tolerance in mg, computed by track C
   * from takeover.collectionTolerance (domain collectionToleranceMg — the lower of mg and % of the receipt gross).
   */
  toleranceOverrideMg?: number | null;
}

export interface RecordedCustodyEvent {
  eventId: string;
  seq: number;
  /** Signed weighed − reference gross (mg). */
  differenceMg: number;
  toleranceMg: number;
  withinTolerance: boolean;
  /** True when this weighing froze the lot (or it was already frozen and stays so). */
  frozen: boolean;
  /** The freeze this weighing wrote (null when within tolerance, or the lot was already frozen). */
  freezeId: string | null;
}

export interface FreezeInput {
  lotId: string;
  cause: FreezeCause;
  eventId?: string | null;
  handoverId?: string | null;
  auditItemId?: string | null;
  offlineActionId?: string | null;
  differenceMg?: number | null;
  note?: string | null;
}

export interface FreezeResult {
  freezeId: string;
  /** The lot already had an open freeze: nothing new was written (one open freeze per lot). */
  alreadyFrozen: boolean;
}

/** One purity of a lot: the jewels still in it (not released) or, for an opening lot, its opening lines. */
export interface PurityLine {
  purityPpt: number;
  grossMg: number;
  netMg: number;
  jewelCount: number;
}

/** What a later stage's release gate authorises (3b closure / part release / purchase; Stage 5 / 7 legs). */
export interface ReleaseAuthorisation {
  /** e.g. the closed loan's request id. */
  requestId: string | null;
  /** The jewels that may leave (null = the whole lot). */
  jewelIds: string[] | null;
}

/** custodyConsistencyViolations: a lot whose cached state does not match its events / freezes. */
export interface ConsistencyViolation {
  lotId: string;
  lotNo: string;
  problem: 'NO_FIRST_EVENT' | 'LAST_SEQ' | 'PLACE' | 'FROZEN_FLAG' | 'SEQ_GAP';
}

// ---------------------------------------------------------------- A: hand-overs, freezes, lots

export interface StartedHandover {
  handoverId: string;
  ref: string;
  status: 'PENDING_RECEIPT';
}

/** receiveHandover never throws for a mismatch: it returns RECEIVED_FROZEN (the gold is with the receiver, frozen). */
export interface ReceivedHandover {
  handoverId: string;
  ref: string;
  status: Extract<HandoverStatus, 'RECEIVED' | 'RECEIVED_FROZEN'>;
  eventId: string;
  differenceMg: number;
  toleranceMg: number;
  freezeId: string | null;
}

export interface HandoverRow {
  id: string;
  ref: string;
  lotId: string;
  lotNo: string;
  purpose: HandoverPurpose;
  status: HandoverStatus;
  from: { kind: string; locationName: string | null; staffName: string | null };
  to: { kind: string; locationName: string | null; staffName: string | null; role: Role | null };
  referenceGrossMg: number;
  referenceNetMg: number;
  startedAt: Date;
  /** Minutes since it started (My actions shows the age). */
  ageMinutes: number;
}

export interface LotRow {
  id: string;
  lotNo: string;
  status: GoldLotStatus;
  frozen: boolean;
  location: GoldLotLocation;
  locationName: string | null;
  holderName: string | null;
  referenceGrossMg: number;
  referenceNetMg: number;
  /** The open loan's sub-head (no customer data in lists). */
  loanSubHead: string | null;
}

export interface MyHandovers {
  toReceive: HandoverRow[];
  startedByMe: HandoverRow[];
  lotsIHold: LotRow[];
  /** custody.weightToleranceMg not set yet: show "any difference freezes the lot". */
  toleranceUnset: boolean;
}

/** findLots (POST): lot no. / loan sub-head / CID / customer name, branch-scoped. */
export interface FoundLot extends LotRow {
  customerCid: string | null;
  customerName: string | null;
}

export interface LotTimelineEntry {
  at: Date;
  kind: 'EVENT' | 'FREEZE' | 'UNFREEZE' | 'CHANGE' | 'HANDOVER_STARTED' | 'HANDOVER_CANCELLED';
  /** custody_events.kind / freeze cause / lot change kind / hand-over purpose. */
  detail: string;
  eventId: string | null;
  differenceMg: number | null;
  photoCount: number;
  byName: string | null;
}

export interface LotPage {
  lot: LotRow & { ownerKind: GoldLotOwnerKind; branchId: string; referencePhotoCount: number; lastEventSeq: number };
  openFreeze: { id: string; cause: FreezeCause; raisedAt: Date; differenceMg: number | null; designatedOhName: string | null } | null;
  openHandover: HandoverRow | null;
  timeline: LotTimelineEntry[];
  loan: { id: string; subHead: string } | null;
}

export interface UnfreezeProposal {
  requestId: string;
  freezeId: string;
}

export interface UnfreezeDecisionResult {
  requestId: string;
  decision: UnfreezeDecision;
  /** APPROVE: the lot is unfrozen (and corrected) in the same transaction. */
  unfrozen: boolean;
  referenceCorrected: boolean;
}

/** getCustodyFile → vaultPhotoResponse (the one photo path). */
export type CustodyFileRef =
  | { kind: 'custodyPhoto'; lotId: string; eventId: string; index: number }
  | { kind: 'insurancePolicyFile'; policyId: string };

export interface CustodyFileLocation {
  s3Key: string;
  mime: string;
  fileName: string;
}

/** Watch jobs (idempotent per level): how many items they raised and closed. */
export interface WatchResult {
  raised: number;
  closed: number;
  /** Rules that could not run because their setting is unset (custody.settingsMissing raised). */
  waitingForSettings: string[];
}

// ---------------------------------------------------------------- B: locations, audits, opening lots

export interface LocationRow {
  id: string;
  branchId: string;
  kind: CustodyLocationKind;
  code: string;
  name: string;
  active: boolean;
  lotCount: number;
  version: number;
}

/** lotsAtLocation — the Stage 8 daily close reads it. */
export interface LotAtLocation {
  lotId: string;
  lotNo: string;
  referenceGrossMg: number;
  referenceNetMg: number;
  frozen: boolean;
  status: GoldLotStatus;
  holderStaffId: string | null;
}

export interface ScheduleAuditsResult {
  created: number;
  /** Branches skipped because the period's audit exists already. */
  existing: number;
  waitingForSettings: boolean;
}

export interface AuditRow {
  id: string;
  ref: string;
  branchId: string;
  periodKey: string;
  status: LockerAuditStatus;
  sampleSize: number;
  lotsInScope: number;
  dueAt: Date;
  startedByName: string | null;
}

export interface AuditItemRow {
  id: string;
  lotId: string;
  lotNo: string;
  locationName: string;
  result: AuditItemResult | null;
  differenceMg: number | null;
  countersigned: boolean;
}

/** getAudit: the items are hidden (null) from everyone but the MD until the audit is started. */
export interface AuditDetail extends AuditRow {
  items: AuditItemRow[] | null;
  seedHash: string;
  /** Revealed once completed or cancelled. */
  seed: string | null;
  secondPersonName: string | null;
}

export interface OpeningCandidate {
  loanId: string;
  subHead: string;
  branchId: string;
  /** The sheet's weights, when the import had them. */
  sheetGrossMg: number | null;
  sheetNetMg: number | null;
}

export interface RegisteredOpening {
  openingId: string;
  status: OpeningStatus;
}

export interface ConfirmedOpening {
  openingId: string;
  status: Extract<OpeningStatus, 'CONFIRMED' | 'REJECTED'>;
  lotId: string | null;
  lotNo: string | null;
}

// ---------------------------------------------------------------- C: field, transit, offline

export interface CarriedLot {
  lotId: string;
  lotNo: string;
  referenceGrossMg: number;
  referenceNetMg: number;
  frozen: boolean;
  since: Date;
  /** The open hand-over the runner started with it, if any. */
  pendingHandoverId: string | null;
}

export interface InTransitRow {
  lotId: string;
  lotNo: string;
  runnerId: string;
  runnerName: string;
  since: Date;
  lastPing: { kind: TransitPingKind; at: Date } | null;
  referenceNetMg: number;
  /** From D's positionLots (null when no approved rate). */
  valuePaise: bigint | null;
}

export interface RecordedCheckpoint {
  pingId: string;
}

export interface SyncedAction {
  id: string;
  kind: OfflineActionKind;
  result: OfflineActionResult;
  /** CONFLICT / REJECTED: the plain reason code (e.g. LOT_MOVED, LOT_FROZEN, HANDOVER_CANCELLED, NOT_YOUR_SESSION). */
  reason: string | null;
  /** True when this sync call did not apply it now (an earlier call already recorded it — replay). */
  replayed: boolean;
  handoverId: string | null;
  eventId: string | null;
}

export interface SyncResult {
  actions: SyncedAction[];
}

// ---------------------------------------------------------------- D: position and insurance

export interface PositionTotalsRow {
  key: string;
  label: string;
  count: number;
  netMg: number;
  valuePaise: bigint | null;
}

export interface GoldPosition {
  asOf: string;
  /** The approved rate date used (older than asOf → shown with its date); null when none. */
  rateDate: string | null;
  total: PositionTotalsRow;
  byLocation: PositionTotalsRow[];
  inTransit: PositionTotalsRow;
  institutions: PositionTotalsRow;
  byConcern: PositionTotalsRow[];
  byPurity: PositionTotalsRow[];
  byStatus: PositionTotalsRow[];
  frozen: PositionTotalsRow;
  /** Q14 answered yes: imported loans with no lot yet (until registered, the position covers booked gold only). */
  importedLoansWithoutLot: number;
}

export interface PositionLotRow {
  lotId: string;
  lotNo: string;
  status: GoldLotStatus;
  frozen: boolean;
  placeLabel: string;
  netMg: number;
  valuePaise: bigint | null;
  loanSubHead: string | null;
}

export interface PolicyRow {
  id: string;
  insurer: string;
  policyNo: string;
  coverPaise: bigint;
  scope: InsuranceScope;
  branchId: string | null;
  locationIds: string[] | null;
  validFrom: string;
  validTo: string;
  status: 'ACTIVE' | 'WITHDRAWN';
  hasFile: boolean;
}

export interface InsuranceCheckRunResult {
  checkDate: string;
  rows: { coverageKey: string; status: InsuranceCheckStatus }[];
  raised: number;
}
