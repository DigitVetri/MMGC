// Owner: 3a track B (Appraisal). Replace the bodies, keep the signatures. Valuation maths is in @mmgc/domain appraisal.ts.
import type { Db, DbOrTx, Tx } from '@mmgc/db';
import { notImplemented3a, type SchemeCandidate } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { AppraisalDetail, AppraisalQueueRow, DuplicateJewelHit } from './types-3a';

/** appraisal.create; { customerId } (branch = the customer's, branch-scoped). Status DRAFT, appraiser = the actor. */
export async function startAppraisal(_db: Db, _actor: Actor, _input: unknown): Promise<{ appraisalId: string }> {
  return notImplemented3a('B', 'startAppraisal');
}

/**
 * Operations → Appraiser hand-off (requests.raise; { customerId }, branch-scoped). Creates a DRAFT appraisal with no
 * appraiser yet and requested_by = the actor, and the My-actions item `appraisal.waiting` (assigneeRole APPRAISER,
 * branchId = the customer's branch, entity appraisal, href `/appraisals/<appraisalId>`, dedupeKey
 * `appraisal.waiting:<appraisalId>`, params { customer: <name>, cid }). No personal data in any URL — only the id.
 */
export async function requestAppraisal(_db: Db, _actor: Actor, _input: unknown): Promise<{ appraisalId: string }> {
  return notImplemented3a('B', 'requestAppraisal');
}

/** appraisal.create: an appraiser takes a WAITING appraisal (sets appraiser_staff_id = actor; closes `appraisal.waiting`). */
export async function takeAppraisal(_db: Db, _actor: Actor, _appraisalId: string, _expectedVersion: number): Promise<void> {
  return notImplemented3a('B', 'takeAppraisal');
}

/**
 * The appraiser's queue for /appraisals (appraisal.create, branch-scoped): WAITING appraisals (requested, not taken),
 * oldest first, then the actor's own DRAFTs.
 */
export async function listAppraisalQueue(_db: DbOrTx, _actor: Actor): Promise<AppraisalQueueRow[]> {
  return notImplemented3a('B', 'listAppraisalQueue');
}

/** Adds a jewel (JewelInput) to a DRAFT appraisal; net = gross − stone; next line number. */
export async function addJewel(_db: Db, _actor: Actor, _appraisalId: string, _input: unknown): Promise<{ jewelId: string; lineNo: number }> {
  return notImplemented3a('B', 'addJewel');
}

/** Edits a jewel of a DRAFT appraisal (StaleEditError on an old expectedVersion). */
export async function updateJewel(_db: Db, _actor: Actor, _jewelId: string, _input: unknown, _expectedVersion: number): Promise<void> {
  return notImplemented3a('B', 'updateJewel');
}

export async function removeJewel(_db: Db, _actor: Actor, _jewelId: string): Promise<void> {
  return notImplemented3a('B', 'removeJewel');
}

/**
 * Stores a jewel photo (jpeg/png/webp ≤ 10 MB) at jewelPhotoS3Key and appends it to photo_keys; the first photo sets
 * photo_sha256 (duplicate hook). Returns the key and hash.
 */
export async function addJewelPhoto(
  _db: Db,
  _actor: Actor,
  _jewelId: string,
  _file: { bytes: Uint8Array; mime: string },
): Promise<{ key: string; sha256: string }> {
  return notImplemented3a('B', 'addJewelPhoto');
}

/**
 * DRAFT → COMPLETED (the appraiser of record only): values the jewels at `today`'s APPROVED gold rates (valueGold),
 * computes eligibility under every active scheme (schemeCandidates + eligibilityForSchemes), and the recommendation
 * with bestFit(…, rule) where rule = setting appraisal.bestFitRule read with getSetting — while it is null (no MD has
 * chosen) it stores bestFitRule null + bestFit null and the journey shows no recommendation. Writes
 * appraisal_gold_rates before the status change (guarded once USED), the snapshots, customer event
 * APPRAISAL_COMPLETED, audit. When requested_by is set it raises My-actions `appraisal.completed` for that person
 * (assigneeStaffId, href `/loans/new?appraisal=<appraisalId>`, dedupeKey `appraisal.completed:<appraisalId>`) — this is
 * how Operations resumes the journey. Refuses (ValidationError naming the latest approved date) when today's rate for a
 * needed purity is not approved. `today` defaults to todayIST().
 */
export async function completeAppraisal(_db: Db, _actor: Actor, _appraisalId: string, _expectedVersion: number, _today?: string): Promise<AppraisalDetail> {
  return notImplemented3a('B', 'completeAppraisal');
}

/** COMPLETED → DRAFT (to edit jewels again); clears the snapshots. Not allowed once USED. */
export async function reopenAppraisal(_db: Db, _actor: Actor, _appraisalId: string, _expectedVersion: number): Promise<void> {
  return notImplemented3a('B', 'reopenAppraisal');
}

export async function cancelAppraisal(_db: Db, _actor: Actor, _appraisalId: string, _reason: string): Promise<void> {
  return notImplemented3a('B', 'cancelAppraisal');
}

/**
 * USED → COMPLETED (reuse) or CANCELLED (FreeAppraisalInput; appraisal.create or requests.raise). Allowed only while no
 * loan references it and every request on it is RETURNED / REJECTED / CANCELLED (DB guard appraisals_guard repeats
 * it). A RETURNED request can then be resubmitted with this appraisal (after it is USED again) or a new one
 * (ResubmitInput.appraisalId). Inside the caller's transaction when given a Tx.
 */
export async function freeAppraisal(_db: Db | Tx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented3a('B', 'freeAppraisal');
}

/** customers.view (branch-scoped; NotFound outside). */
export async function getAppraisal(_db: DbOrTx, _actor: Actor, _appraisalId: string): Promise<AppraisalDetail> {
  return notImplemented3a('B', 'getAppraisal');
}

/** Jewels of OTHER customers with the same main-photo hash (appraisal.create). */
export async function findDuplicateJewels(_db: DbOrTx, _actor: Actor, _photoSha256: string, _excludeCustomerId: string): Promise<DuplicateJewelHit[]> {
  return notImplemented3a('B', 'findDuplicateJewels');
}

/**
 * Active GOLD scheme versions (latest per scheme) read with parseStoredSchemeConfig (bookable = no assumed fields;
 * a non-bookable candidate is shown ineligible with NOT_BOOKABLE — the assign-scheme screen never offers it).
 */
export async function schemeCandidates(_db: DbOrTx, _concernId?: string): Promise<SchemeCandidate[]> {
  return notImplemented3a('B', 'schemeCandidates');
}
