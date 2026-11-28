// Owner: 3a track B (Appraisal). Replace the bodies, keep the signatures. Valuation maths is in @mmgc/domain appraisal.ts.
import type { Db, DbOrTx } from '@mmgc/db';
import { notImplemented3a, type SchemeCandidate } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { AppraisalDetail, DuplicateJewelHit } from './types-3a';

/** appraisal.create; { customerId } (branch = the customer's, branch-scoped). Status DRAFT. */
export async function startAppraisal(_db: Db, _actor: Actor, _input: unknown): Promise<{ appraisalId: string }> {
  return notImplemented3a('B', 'startAppraisal');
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
 * DRAFT → COMPLETED: values the jewels at `today`'s APPROVED gold rates (valueGold), computes eligibility under every
 * active scheme (schemeCandidates + eligibilityForSchemes + bestFit), stores the snapshots and appraisal_gold_rates,
 * customer event APPRAISAL_COMPLETED, audit. Refuses (ValidationError naming the latest approved date) when today's
 * rate for a needed purity is not approved. `today` defaults to todayIST().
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

/** customers.view (branch-scoped; NotFound outside). */
export async function getAppraisal(_db: DbOrTx, _actor: Actor, _appraisalId: string): Promise<AppraisalDetail> {
  return notImplemented3a('B', 'getAppraisal');
}

/** Jewels of OTHER customers with the same main-photo hash (appraisal.create). */
export async function findDuplicateJewels(_db: DbOrTx, _actor: Actor, _photoSha256: string, _excludeCustomerId: string): Promise<DuplicateJewelHit[]> {
  return notImplemented3a('B', 'findDuplicateJewels');
}

/** Active GOLD scheme versions (latest per scheme) read with parseStoredSchemeConfig (bookable = no assumed fields). */
export async function schemeCandidates(_db: DbOrTx, _concernId?: string): Promise<SchemeCandidate[]> {
  return notImplemented3a('B', 'schemeCandidates');
}
