// Owner: 3a track B (Appraisal). Replace the bodies, keep the signatures. Valuation maths is in @mmgc/domain appraisal.ts.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  alias, and, appraisalGoldRates, appraisals, asc, concerns, customerEvents, customers, desc, eq, goldRates, inArray, isNull,
  jewels, loans, lte, ne, not, requests, schemeVersions, schemes, sql, staff, type DbOrTx,
} from '@mmgc/db';
import {
  GoldRateMissingError, HUID_PATTERN, JEWEL_CATEGORY_PATTERN, MAX_WEIGHT_MG, PURITY_TEST_METHODS, SchemeConfigError,
  appraisalEligibilitySchema, appraisalValuationSchema, bestFit, eligibilityForSchemes, isBookableSchemeConfig, isUuid, netWeightMg,
  normaliseHuid, parseStoredSchemeConfig, todayIST, valueGold, type AppraisalEligibilitySnapshot, type AppraisalValuationSnapshot,
  type ApprovedGoldRate, type SchemeCandidate,
} from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, StaleEditError, ValidationError, assertCan, branchScope, can,
  completeActionItemsByDedupeKey, createActionItem, deleteObjects, filesBucket, filesS3, getSetting, getSettingStrict, parseInput, putObject, recordAudit,
  sniffDocumentMime as sniffMime,
  type Actor, type Permission,
} from '@mmgc/platform';
import { GOLD_PHOTO_MAX_BYTES, GOLD_PHOTO_MIME_TYPES, jewelPhotoS3Key } from './files-3a';
import { PHOTO_MAX_PIXELS, PHOTO_MAX_SIDE, checkPhotoSize, stripPhotoMetadata } from './photo-image';
import type { AppraisalDetail, AppraisalQueueRow, DuplicateJewelHit, JewelRow } from './types-3a';

// ---------- helpers ----------

/** A jewel can carry at most this many photos (a screen limit, not a business rule). */
export const MAX_JEWEL_PHOTOS = 8;

const waitingKey = (id: string) => `appraisal.waiting:${id}`;
/** The appraiser's hand-back to Operations ("appraisal done — continue the gold loan"); the workflow closes it by this key too. */
export const appraisalCompletedItemKey = (id: string) => `appraisal.completed:${id}`;
const completedKey = appraisalCompletedItemKey;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-11-27' → '27 Nov 2026' (plain-English error messages; shared with the journey and booking refusals). */
export const dayLabel = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

interface CustomerHead { id: string; cid: string; branchId: string; fullName: string }

/** A customer by uuid or CID within the actor's branch scope for `p` (outside the scope reads as not found). */
async function findCustomer(db: DbOrTx, actor: Actor, key: unknown, p: Permission): Promise<CustomerHead> {
  const raw = typeof key === 'string' ? key.trim() : '';
  if (!raw) throw new ValidationError('Enter the customer’s CID.', { customerId: 'Enter the customer’s CID' });
  const scope = branchScope(actor, p);
  const cid = raw.replace(/\s+/g, '').toUpperCase();
  const where = isUuid(raw) ? eq(customers.id, raw) : eq(customers.cid, cid);
  const [row] = await db
    .select({ id: customers.id, cid: customers.cid, branchId: customers.branchId, fullName: customers.fullName })
    .from(customers)
    .where(and(where, scope ? eq(customers.branchId, scope) : undefined));
  if (!row) throw new NotFoundError('No customer with this CID was found in your branch.');
  return row;
}

type AppraisalRow = typeof appraisals.$inferSelect;

/** Locks the appraisal (FOR UPDATE) after checking it is inside the actor's scope for `p`. */
async function lockAppraisal(tx: DbOrTx, actor: Actor, id: string, p: Permission): Promise<AppraisalRow> {
  if (!isUuid(id)) throw new NotFoundError('This appraisal was not found.');
  const [row] = await tx.select().from(appraisals).where(eq(appraisals.id, id)).for('update');
  const scope = branchScope(actor, p);
  if (!row || (scope && row.branchId !== scope)) throw new NotFoundError('This appraisal was not found.');
  return row;
}

/** A DRAFT the actor is the appraiser of record of (jewels, photos and completion are theirs alone). */
function assertMyDraft(a: AppraisalRow, actor: Actor): void {
  if (a.status !== 'DRAFT') throw new ConflictError('This appraisal is no longer a draft, so its jewels cannot change. Reopen it first.');
  if (a.appraiserStaffId === null) throw new ConflictError('Take this appraisal from the queue before working on it.');
  if (a.appraiserStaffId !== actor.staffId) throw new ForbiddenError('Only the appraiser doing this appraisal can change it.');
}

async function bumpAppraisal(tx: DbOrTx, id: string): Promise<void> {
  await tx.update(appraisals).set({ version: sql`${appraisals.version} + 1` }).where(eq(appraisals.id, id));
}

// ---------- jewel input ----------

const mg = (label: string) => z.number(`Enter the ${label} weight`).int(`Enter the ${label} weight in grams, up to 3 decimals`)
  .min(0, `The ${label} weight cannot be negative`).max(MAX_WEIGHT_MG, `The ${label} weight is too large`);
const ppt = (label: string) => z.number(`Enter the ${label} purity`).int(`Enter the ${label} purity as a whole number like 916`)
  .min(1, `The ${label} purity must be 1 to 999`).max(999, `The ${label} purity must be 1 to 999`);

const jewelSchema = z
  .object({
    description: z.string('Describe the jewel').trim().min(1, 'Describe the jewel').max(200, 'Keep the description under 200 characters'),
    category: z.string('Pick a category').regex(JEWEL_CATEGORY_PATTERN, 'Pick a category'),
    grossMg: mg('gross').refine((v) => v > 0, 'Enter the gross weight'),
    stoneMg: mg('stone'),
    declaredPurityPpt: ppt('declared').nullable(),
    testedPurityPpt: ppt('tested'),
    purityPpt: ppt('valuation'),
    testMethod: z.enum(PURITY_TEST_METHODS, 'Pick how the purity was tested'),
    purityOverrideReason: z.string().trim().max(300, 'Keep the reason under 300 characters').nullish().transform((v) => v || null),
    huid: z.string().nullish().transform((v) => (v ? normaliseHuid(v) : null) || null),
  })
  .superRefine((j, ctx) => {
    if (j.stoneMg >= j.grossMg) ctx.addIssue({ code: 'custom', path: ['stoneMg'], message: 'The stone weight must be less than the gross weight' });
    if (j.purityPpt !== j.testedPurityPpt && (j.purityOverrideReason ?? '').length < 3) {
      ctx.addIssue({ code: 'custom', path: ['purityOverrideReason'], message: 'Give a reason (at least 3 characters) for valuing at a purity different from the test' });
    }
    if (j.huid !== null && !HUID_PATTERN.test(j.huid)) ctx.addIssue({ code: 'custom', path: ['huid'], message: 'HUID is 6 letters or digits' });
  });
type ParsedJewel = z.infer<typeof jewelSchema>;

async function parseJewel(db: DbOrTx, input: unknown): Promise<ParsedJewel & { netMg: number }> {
  const j = parseInput(jewelSchema, input);
  const [purities, categories] = await Promise.all([getSetting(db, 'gold.purities'), getSetting(db, 'appraisal.jewelCategories')]);
  if (!purities.some((p) => p.ppt === j.purityPpt)) {
    throw new ValidationError('Value the jewel at a purity from the list in Settings.', { purityPpt: 'Pick a purity from the list' });
  }
  if (!categories.some((c) => c.code === j.category)) throw new ValidationError('Pick a category from the list.', { category: 'Pick a category' });
  // Keep a reason only when it explains an override.
  return { ...j, purityOverrideReason: j.purityPpt === j.testedPurityPpt ? null : j.purityOverrideReason, netMg: netWeightMg(j.grossMg, j.stoneMg) };
}

const jewelValues = (j: ParsedJewel & { netMg: number }) => ({
  description: j.description, category: j.category, grossMg: j.grossMg, stoneMg: j.stoneMg, netMg: j.netMg,
  declaredPurityPpt: j.declaredPurityPpt, testedPurityPpt: j.testedPurityPpt, purityPpt: j.purityPpt, testMethod: j.testMethod,
  purityOverrideReason: j.purityOverrideReason, huid: j.huid,
});

/**
 * Jewels valued at a purity ABOVE their tested reading (an override in the customer's favour). The APPRAISER_CHECK step
 * and the workbench highlight these so the checker looks at them first.
 */
export function jewelsValuedAboveTest<J extends Pick<JewelRow, 'purityPpt' | 'testedPurityPpt'>>(list: readonly J[]): J[] {
  return list.filter((j) => j.purityPpt > j.testedPurityPpt);
}

/**
 * Cancels an appraisal with a reason. A waiting one (nobody took it) keeps its appraiser empty: CHECK
 * appraisals_appraiser allows a null appraiser on CANCELLED (integration migration 0018).
 */
async function setCancelled(tx: DbOrTx, a: AppraisalRow, reason: string): Promise<void> {
  await tx.update(appraisals).set({ status: 'CANCELLED', cancelReason: reason, version: a.version + 1 }).where(eq(appraisals.id, a.id));
}

// ---------- start / request / take / queue ----------

/**
 * appraisal.create; { customerId, fromJourney? } (branch = the customer's, branch-scoped). Status DRAFT, appraiser = the
 * actor. `fromJourney: true` (the gold-loan journey at /loans/new, track F) also records requested_by = the actor when
 * they may raise requests (e.g. an OH who appraises and raises), so the `appraisal.completed` hand-back reaches them.
 */
export async function startAppraisal(db: DbOrTx, actor: Actor, input: unknown): Promise<{ appraisalId: string }> {
  assertCan(actor, 'appraisal.create');
  const { customerId, fromJourney } = parseInput(
    z.object({ customerId: z.string('Enter the customer’s CID'), fromJourney: z.boolean().optional() }), input,
  );
  const requestedBy = fromJourney && can(actor, 'requests.raise') ? actor.staffId : null;
  return db.transaction(async (tx) => {
    const c = await findCustomer(tx, actor, customerId, 'appraisal.create');
    const [row] = await tx.insert(appraisals)
      .values({ customerId: c.id, branchId: c.branchId, appraiserStaffId: actor.staffId, requestedBy })
      .returning({ id: appraisals.id });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'appraisal.started', entityType: 'appraisal', entityId: row!.id, after: { customerId: c.id }, ip: actor.ip,
    });
    return { appraisalId: row!.id };
  });
}

/**
 * Operations → Appraiser hand-off (requests.raise; { customerId }, branch-scoped). Creates a DRAFT appraisal with no
 * appraiser yet and requested_by = the actor, and the My-actions item `appraisal.waiting` (assigneeRole APPRAISER,
 * branchId = the customer's branch, entity appraisal, href `/appraisals/<appraisalId>`, dedupeKey
 * `appraisal.waiting:<appraisalId>`, params { customer: <name>, cid }). No personal data in any URL — only the id.
 * A customer already waiting (requested, not taken yet) gets the same appraisal back instead of a second one.
 */
export async function requestAppraisal(db: DbOrTx, actor: Actor, input: unknown): Promise<{ appraisalId: string }> {
  assertCan(actor, 'requests.raise');
  const { customerId } = parseInput(z.object({ customerId: z.string('Enter the customer’s CID') }), input);
  return db.transaction(async (tx) => {
    const c = await findCustomer(tx, actor, customerId, 'requests.raise');
    // Serialise requests for one customer so two clicks never queue two appraisals.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`appraisal.request:${c.id}`}, 0))`);
    const [waiting] = await tx.select({ id: appraisals.id }).from(appraisals)
      .where(and(eq(appraisals.customerId, c.id), eq(appraisals.status, 'DRAFT'), isNull(appraisals.appraiserStaffId)));
    if (waiting) return { appraisalId: waiting.id };
    const [row] = await tx.insert(appraisals)
      .values({ customerId: c.id, branchId: c.branchId, requestedBy: actor.staffId })
      .returning({ id: appraisals.id });
    const id = row!.id;
    await createActionItem(tx, {
      kind: 'appraisal.waiting', assigneeRole: 'APPRAISER', branchId: c.branchId, entityType: 'appraisal', entityId: id,
      href: `/appraisals/${id}`, dedupeKey: waitingKey(id), params: { customer: c.fullName, cid: c.cid },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'appraisal.requested', entityType: 'appraisal', entityId: id, after: { customerId: c.id }, ip: actor.ip,
    });
    return { appraisalId: id };
  });
}

/** appraisal.create: an appraiser takes a WAITING appraisal (sets appraiser_staff_id = actor; closes `appraisal.waiting`). */
export async function takeAppraisal(db: DbOrTx, actor: Actor, appraisalId: string, expectedVersion: number): Promise<void> {
  assertCan(actor, 'appraisal.create');
  await db.transaction(async (tx) => {
    const a = await lockAppraisal(tx, actor, appraisalId, 'appraisal.create');
    if (a.status !== 'DRAFT') throw new ConflictError('This appraisal is no longer waiting.');
    if (a.appraiserStaffId === actor.staffId) return;
    if (a.appraiserStaffId !== null) throw new ConflictError('Another appraiser has already taken this appraisal.');
    if (a.version !== expectedVersion) throw new StaleEditError();
    await tx.update(appraisals).set({ appraiserStaffId: actor.staffId, version: a.version + 1 }).where(eq(appraisals.id, a.id));
    await completeActionItemsByDedupeKey(tx, waitingKey(a.id), actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'appraisal.taken', entityType: 'appraisal', entityId: a.id, ip: actor.ip });
  });
}

/**
 * requests.raise: Operations withdraws its OWN request while it is still waiting (no appraiser has taken it), with a
 * reason. The waiting item closes. Once taken, the appraiser (or the OH) cancels it instead.
 */
export async function withdrawAppraisalRequest(db: DbOrTx, actor: Actor, appraisalId: string, reason: string): Promise<void> {
  assertCan(actor, 'requests.raise');
  const why = parseInput(z.object({ reason: reasonSchema }), { reason }).reason;
  await db.transaction(async (tx) => {
    const a = await lockAppraisal(tx, actor, appraisalId, 'requests.raise');
    if (a.requestedBy !== actor.staffId) throw new ForbiddenError('Only the person who asked for this appraisal can withdraw it.');
    if (a.status !== 'DRAFT') throw new ConflictError('This appraisal is no longer waiting.');
    if (a.appraiserStaffId !== null) throw new ConflictError('An appraiser has already taken this appraisal. Ask them or the OH to cancel it.');
    await setCancelled(tx, a, why);
    await completeActionItemsByDedupeKey(tx, waitingKey(a.id), actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'appraisal.withdrawn', entityType: 'appraisal', entityId: a.id, before: { status: a.status }, reason: why, ip: actor.ip,
    });
  });
}

const requester = alias(staff, 'requester');

/**
 * The appraiser's queue for /appraisals (appraisal.create, branch-scoped): WAITING appraisals (requested, not taken),
 * oldest first, then the actor's own DRAFTs.
 */
export async function listAppraisalQueue(db: DbOrTx, actor: Actor): Promise<AppraisalQueueRow[]> {
  assertCan(actor, 'appraisal.create');
  const scope = branchScope(actor, 'appraisal.create');
  const rows = await db
    .select({
      appraisalId: appraisals.id, appraiser: appraisals.appraiserStaffId, customerId: appraisals.customerId, customerCid: customers.cid,
      customerName: customers.fullName, branchId: appraisals.branchId, requestedByName: requester.name, since: appraisals.createdAt,
      version: appraisals.version,
    })
    .from(appraisals)
    .innerJoin(customers, eq(customers.id, appraisals.customerId))
    .leftJoin(requester, eq(requester.id, appraisals.requestedBy))
    .where(and(
      eq(appraisals.status, 'DRAFT'),
      sql`(${appraisals.appraiserStaffId} IS NULL OR ${appraisals.appraiserStaffId} = ${actor.staffId})`,
      scope ? eq(appraisals.branchId, scope) : undefined,
    ))
    .orderBy(sql`${appraisals.appraiserStaffId} IS NOT NULL`, asc(appraisals.createdAt), asc(appraisals.id));
  return rows.map(({ appraiser, ...r }) => ({ ...r, kind: appraiser === null ? 'WAITING' : 'MINE' }));
}

// ---------- jewels ----------

/** Adds a jewel (JewelInput) to a DRAFT appraisal; net = gross − stone; next line number. */
export async function addJewel(db: DbOrTx, actor: Actor, appraisalId: string, input: unknown): Promise<{ jewelId: string; lineNo: number }> {
  assertCan(actor, 'appraisal.create');
  const j = await parseJewel(db, input);
  return db.transaction(async (tx) => {
    const a = await lockAppraisal(tx, actor, appraisalId, 'appraisal.create');
    assertMyDraft(a, actor);
    const [{ next }] = (await tx.select({ next: sql<number>`coalesce(max(${jewels.lineNo}), 0)::int + 1` })
      .from(jewels).where(eq(jewels.appraisalId, a.id))) as [{ next: number }];
    const [row] = await tx.insert(jewels)
      .values({ appraisalId: a.id, lineNo: next, ...jewelValues(j), createdBy: actor.staffId })
      .returning({ id: jewels.id });
    await bumpAppraisal(tx, a.id);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'appraisal.jewelAdded', entityType: 'jewel', entityId: row!.id,
      after: { appraisalId: a.id, lineNo: next, ...jewelValues(j) }, ip: actor.ip,
    });
    return { jewelId: row!.id, lineNo: next };
  });
}

/** Loads a jewel and locks its appraisal (a DRAFT of the actor's). */
async function lockJewel(tx: DbOrTx, actor: Actor, jewelId: string) {
  if (!isUuid(jewelId)) throw new NotFoundError('This jewel was not found.');
  const [ref] = await tx.select({ appraisalId: jewels.appraisalId }).from(jewels).where(eq(jewels.id, jewelId));
  if (!ref) throw new NotFoundError('This jewel was not found.');
  const a = await lockAppraisal(tx, actor, ref.appraisalId, 'appraisal.create');
  assertMyDraft(a, actor);
  const [j] = await tx.select().from(jewels).where(eq(jewels.id, jewelId)).for('update');
  if (!j) throw new NotFoundError('This jewel was not found.');
  return { a, j };
}

/** Edits a jewel of a DRAFT appraisal (StaleEditError on an old expectedVersion). */
export async function updateJewel(db: DbOrTx, actor: Actor, jewelId: string, input: unknown, expectedVersion: number): Promise<void> {
  assertCan(actor, 'appraisal.create');
  const next = await parseJewel(db, input);
  await db.transaction(async (tx) => {
    const { a, j } = await lockJewel(tx, actor, jewelId);
    if (j.version !== expectedVersion) throw new StaleEditError();
    await tx.update(jewels).set({ ...jewelValues(next), version: j.version + 1 }).where(eq(jewels.id, j.id));
    await bumpAppraisal(tx, a.id);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'appraisal.jewelUpdated', entityType: 'jewel', entityId: j.id, before: jewelValues(j), after: jewelValues(next), ip: actor.ip,
    });
  });
}

/** Removes a jewel from a DRAFT appraisal; the later jewels move up one line so the slip has no gaps. */
export async function removeJewel(db: DbOrTx, actor: Actor, jewelId: string): Promise<{ photoKeys: string[] }> {
  assertCan(actor, 'appraisal.create');
  const photoKeys = await db.transaction(async (tx) => {
    const { a, j } = await lockJewel(tx, actor, jewelId);
    await tx.delete(jewels).where(eq(jewels.id, j.id));
    const later = await tx.select({ id: jewels.id, lineNo: jewels.lineNo }).from(jewels)
      .where(and(eq(jewels.appraisalId, a.id), sql`${jewels.lineNo} > ${j.lineNo}`)).orderBy(asc(jewels.lineNo));
    for (const l of later) {
      await tx.update(jewels).set({ lineNo: l.lineNo - 1, version: sql`${jewels.version} + 1` }).where(eq(jewels.id, l.id));
    }
    await bumpAppraisal(tx, a.id);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'appraisal.jewelRemoved', entityType: 'jewel', entityId: j.id,
      before: { appraisalId: a.id, lineNo: j.lineNo, description: j.description, netMg: j.netMg, photoKeys: j.photoKeys }, ip: actor.ip,
    });
    return j.photoKeys;
  });
  return { photoKeys };
}

/**
 * Deletes a removed jewel's photos (personal data with no use left). Call it only after the removal has committed —
 * from an action, as an afterCommit task. Best effort: a failure leaves orphans under vault/appraisals/<id>/ (the
 * 'appraisal.jewelRemoved' audit row lists the keys for a later clean-up).
 */
export async function deleteJewelPhotos(photoKeys: readonly string[]): Promise<void> {
  if (photoKeys.length === 0) return;
  try {
    await deleteObjects(await filesS3(), filesBucket(), [...photoKeys]);
  } catch (e) {
    console.warn('[appraisal] could not delete the photos of a removed jewel', { count: photoKeys.length, error: e instanceof Error ? e.name : typeof e });
  }
}

/** A checked, stored jewel photo waiting to be recorded (prepareJewelPhoto → recordJewelPhoto). */
export interface PreparedJewelPhoto {
  jewelId: string;
  appraisalId: string;
  key: string;
  sha256: string;
  mime: string;
  bytes: number;
}
/**
 * Step 1 of adding a jewel photo, run BEFORE any transaction (an action's gate.prepare; final review M2): checks the
 * file (jpeg/png/webp ≤ 10 MB, readable, not too many pixels), that the jewel is inside the actor's scope and that the
 * actor is the appraiser doing its appraisal — and only then strips the camera metadata and stores the photo under a
 * key of its own (named by its content hash, so a replay writes the same object and two uploads at once never collide).
 * Whether the appraisal is still a draft is checked again when the photo is recorded.
 */
export async function prepareJewelPhoto(
  db: DbOrTx,
  actor: Actor,
  jewelId: string,
  file: { bytes: Uint8Array; mime: string },
): Promise<PreparedJewelPhoto> {
  assertCan(actor, 'appraisal.create');
  if (!GOLD_PHOTO_MIME_TYPES.includes(file.mime)) throw new ValidationError('Use a JPEG, PNG or WebP photo.', { photo: 'Use a JPEG, PNG or WebP photo' });
  if (file.bytes.byteLength === 0) throw new ValidationError('The photo is empty. Take it again.', { photo: 'The photo is empty' });
  if (file.bytes.byteLength > GOLD_PHOTO_MAX_BYTES) throw new ValidationError('The photo is larger than 10 MB.', { photo: 'The photo is larger than 10 MB' });
  if (sniffMime(file.bytes) !== file.mime) throw new ValidationError('This file is not a JPEG, PNG or WebP photo.', { photo: 'This file is not a photo' });
  const size = checkPhotoSize(file.bytes, file.mime);
  if (size === 'unreadable') throw new ValidationError('This photo could not be read. Take it again.', { photo: 'This photo could not be read' });
  if (size === 'too-large') {
    const msg = `This photo is too large (more than ${PHOTO_MAX_PIXELS / 1_000_000} megapixels or ${PHOTO_MAX_SIDE.toLocaleString('en-IN')} pixels a side). Take it again at a lower resolution.`;
    throw new ValidationError(msg, { photo: 'This photo is too large' });
  }
  // M2(a): authorise (read only, no lock) before anything is written to storage.
  if (!isUuid(jewelId)) throw new NotFoundError('This jewel was not found.');
  const [cur] = await db
    .select({
      appraisalId: jewels.appraisalId, branchId: appraisals.branchId, appraiserStaffId: appraisals.appraiserStaffId, status: appraisals.status,
      photoKeys: jewels.photoKeys,
    })
    .from(jewels)
    .innerJoin(appraisals, eq(appraisals.id, jewels.appraisalId))
    .where(eq(jewels.id, jewelId));
  const scope = branchScope(actor, 'appraisal.create');
  if (!cur || (scope && cur.branchId !== scope)) throw new NotFoundError('This jewel was not found.');
  if (cur.appraiserStaffId === null) throw new ConflictError('Take this appraisal from the queue before working on it.');
  if (cur.appraiserStaffId !== actor.staffId) throw new ForbiddenError('Only the appraiser doing this appraisal can change it.');
  // Re-check m2: what recordJewelPhoto would refuse is refused before the photo is stored (no orphan object); record
  // checks both again under the jewel lock.
  if (cur.status !== 'DRAFT') throw new ConflictError('This appraisal is no longer a draft, so its jewels cannot change. Reopen it first.');
  if (cur.photoKeys.length >= MAX_JEWEL_PHOTOS) throw new ValidationError(`A jewel can have up to ${MAX_JEWEL_PHOTOS} photos.`, { photo: 'Too many photos' });
  // Never store the camera's metadata (GPS location, device, time); a JPEG keeps only its orientation.
  const bytes = stripPhotoMetadata(file.bytes, file.mime);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const key = jewelPhotoS3Key(cur.appraisalId, jewelId, sha256, file.mime);
  const s3 = await filesS3(); // the one files client (bucket ensured once per process)
  const bucket = filesBucket();
  await putObject(s3, bucket, key, bytes, file.mime);
  return { jewelId, appraisalId: cur.appraisalId, key, sha256, mime: file.mime, bytes: bytes.byteLength };
}

/**
 * Step 2, database work only (inside the action's keyed transaction): appends the prepared photo to photo_keys under
 * the jewel lock (draft, appraiser, count and "not already on this jewel" checked again); the first photo sets
 * photo_sha256 (duplicate hook). A first photo matching another customer's jewel raises a Compliance action item
 * `appraisal.duplicatePhoto` (no personal data in it beyond the CIDs).
 */
export async function recordJewelPhoto(db: DbOrTx, actor: Actor, p: PreparedJewelPhoto): Promise<{ key: string; sha256: string }> {
  assertCan(actor, 'appraisal.create');
  return db.transaction(async (tx) => {
    const { a, j } = await lockJewel(tx, actor, p.jewelId);
    if (a.id !== p.appraisalId || !p.key.startsWith(`vault/appraisals/${a.id}/jewels/${j.id}/`)) throw new NotFoundError('This jewel was not found.');
    if (j.photoKeys.includes(p.key)) throw new ConflictError('This photo is already on this jewel.');
    if (j.photoKeys.length >= MAX_JEWEL_PHOTOS) throw new ValidationError(`A jewel can have up to ${MAX_JEWEL_PHOTOS} photos.`, { photo: 'Too many photos' });
    const first = j.photoSha256 === null;
    await tx.update(jewels)
      .set({ photoKeys: [...j.photoKeys, p.key], photoSha256: first ? p.sha256 : j.photoSha256, version: j.version + 1 })
      .where(eq(jewels.id, j.id));
    await bumpAppraisal(tx, a.id);
    if (first) {
      const hits = await duplicateHits(tx, p.sha256, a.customerId);
      if (hits.length) {
        const [c] = await tx.select({ cid: customers.cid }).from(customers).where(eq(customers.id, a.customerId));
        await createActionItem(tx, {
          kind: 'appraisal.duplicatePhoto', assigneeRole: 'COMPLIANCE', entityType: 'jewel', entityId: j.id, href: `/appraisals/${a.id}`,
          dedupeKey: `appraisal.duplicatePhoto:${j.id}`, params: { cid: c?.cid ?? '', otherCid: hits[0]!.customerCid, count: hits.length },
        });
      }
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'appraisal.jewelPhotoAdded', entityType: 'jewel', entityId: j.id,
      after: { key: p.key, sha256: p.sha256, mime: p.mime, bytes: p.bytes }, ip: actor.ip,
    });
    return { key: p.key, sha256: p.sha256 };
  });
}

/** prepareJewelPhoto then recordJewelPhoto (callers outside a keyed action; an action splits them, prepare first). */
export async function addJewelPhoto(
  db: DbOrTx,
  actor: Actor,
  jewelId: string,
  file: { bytes: Uint8Array; mime: string },
): Promise<{ key: string; sha256: string }> {
  return recordJewelPhoto(db, actor, await prepareJewelPhoto(db, actor, jewelId, file));
}

// ---------- complete / reopen / cancel / free ----------

/**
 * The APPROVED gold rate of exactly `date` per purity (all purities, or only `purities`), ordered by purity. When several
 * were approved for one day, the latest decided wins, then the latest proposed, then the id — the same order as
 * currentGoldRates. PROPOSED / REJECTED rates never count. Shared with booking (track D) for the rate-pin checks.
 */
export async function approvedGoldRatesOn(db: DbOrTx, date: string, purities?: readonly number[]): Promise<ApprovedGoldRate[]> {
  if (purities && purities.length === 0) return [];
  return db
    .selectDistinctOn([goldRates.purity], { id: goldRates.id, purity: goldRates.purity, rateDate: goldRates.rateDate, ratePaisePerGram: goldRates.ratePaisePerGram })
    .from(goldRates)
    .where(and(eq(goldRates.status, 'APPROVED'), eq(goldRates.rateDate, date), purities ? inArray(goldRates.purity, [...purities]) : undefined))
    .orderBy(goldRates.purity, desc(goldRates.decidedAt), desc(goldRates.proposedAt), desc(goldRates.id));
}

/** "Today’s gold rate is not approved yet for 999 · 24K (no rate approved yet) and Ordinary (latest approved 26 Nov 2026). …" */
async function rateMissingError(db: DbOrTx, today: string, missing: readonly number[]): Promise<ValidationError> {
  const purities = await getSetting(db, 'gold.purities');
  const label = (p: number) => purities.find((x) => x.ppt === p)?.label ?? String(p);
  const latest = await db
    .selectDistinctOn([goldRates.purity], { purity: goldRates.purity, rateDate: goldRates.rateDate })
    .from(goldRates)
    .where(and(eq(goldRates.status, 'APPROVED'), inArray(goldRates.purity, [...missing]), lte(goldRates.rateDate, today)))
    .orderBy(goldRates.purity, desc(goldRates.rateDate));
  const parts = missing.map((p) => {
    const d = latest.find((l) => l.purity === p)?.rateDate;
    return `${label(p)} (${d ? `latest approved ${dayLabel(d)}` : 'no rate approved yet'})`;
  });
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  return new ValidationError(`Today’s gold rate is not approved yet for ${list}. Ask an MD to approve today’s rate, then complete the appraisal.`);
}

const toValuationSnapshot = (v: ReturnType<typeof valueGold>): AppraisalValuationSnapshot => appraisalValuationSchema.parse({
  rateDate: v.rateDate, totalNetMg: v.totalNetMg, metalValuePaise: v.metalValuePaise.toString(),
  byPurity: v.byPurity.map((p) => ({ ...p, ratePaisePerGram: p.ratePaisePerGram.toString(), valuePaise: p.valuePaise.toString() })),
});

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
export async function completeAppraisal(db: DbOrTx, actor: Actor, appraisalId: string, expectedVersion: number, today?: string): Promise<AppraisalDetail> {
  assertCan(actor, 'appraisal.create');
  const day = today ?? todayIST();
  return db.transaction(async (tx) => {
    const a = await lockAppraisal(tx, actor, appraisalId, 'appraisal.create');
    assertMyDraft(a, actor);
    if (a.version !== expectedVersion) throw new StaleEditError();
    const js = await tx.select({ lineNo: jewels.lineNo, netMg: jewels.netMg, purityPpt: jewels.purityPpt, photos: jewels.photoKeys })
      .from(jewels).where(eq(jewels.appraisalId, a.id)).orderBy(asc(jewels.lineNo));
    if (js.length === 0) throw new ValidationError('Add at least one jewel before completing the appraisal.');
    // PDF §7.1: every jewel is photographed.
    const noPhoto = js.find((j) => j.photos.length === 0);
    if (noPhoto) throw new ValidationError(`Add a photo of jewel ${noPhoto.lineNo} before completing the appraisal.`);
    const needed = [...new Set(js.map((j) => j.purityPpt))];
    const rates = await approvedGoldRatesOn(tx, day, needed);
    let valuation: ReturnType<typeof valueGold>;
    try {
      valuation = valueGold(js, rates);
    } catch (e) {
      if (e instanceof GoldRateMissingError) throw await rateMissingError(tx, day, e.purities);
      throw e;
    }
    const candidates = await schemeCandidates(tx);
    const schemesE = eligibilityForSchemes(valuation, js, candidates);
    const rule = await getSetting(tx, 'appraisal.bestFitRule');
    // The safe band = band 0 of ltv.bands (Stage 6 v2). While the bands are unset (or the Stage 1 value no longer parses),
    // "highest amount within the safe band" has no safe band to look in: no recommendation, as for an unset rule.
    const bands = await getSettingStrict(tx, 'ltv.bands').catch(() => null);
    const fit = !rule ? null
      : rule === 'HIGHEST_AMOUNT_WITHIN_SAFE_BAND' && !bands ? null
        : bestFit(schemesE, rule, { safeBelowBps: bands?.limitsBps[0] ?? 0 });
    const eligibility: AppraisalEligibilitySnapshot = appraisalEligibilitySchema.parse({
      schemes: schemesE.map((e) => ({ ...e, eligiblePaise: e.eligiblePaise.toString() })),
      bestFitRule: rule ?? null,
      bestFit: fit,
    });
    const valuationSnap = toValuationSnapshot(valuation);

    await tx.delete(appraisalGoldRates).where(eq(appraisalGoldRates.appraisalId, a.id));
    await tx.insert(appraisalGoldRates).values(valuation.byPurity.map((p) => ({ appraisalId: a.id, purity: p.purityPpt, goldRateId: p.goldRateId })));
    await tx.update(appraisals).set({
      status: 'COMPLETED', rateDate: valuation.rateDate, valuation: valuationSnap, eligibility, totalNetMg: valuation.totalNetMg,
      metalValuePaise: valuation.metalValuePaise, completedAt: new Date(), version: a.version + 1,
    }).where(eq(appraisals.id, a.id));
    await tx.insert(customerEvents).values({
      customerId: a.customerId, kind: 'APPRAISAL_COMPLETED', actorStaffId: actor.staffId, entityType: 'appraisal', entityId: a.id,
      summary: { totalNetMg: valuation.totalNetMg, metalValuePaise: valuation.metalValuePaise.toString(), rateDate: valuation.rateDate, jewels: js.length },
    });
    if (a.requestedBy) {
      const [c] = await tx.select({ cid: customers.cid, name: customers.fullName }).from(customers).where(eq(customers.id, a.customerId));
      await createActionItem(tx, {
        kind: 'appraisal.completed', assigneeStaffId: a.requestedBy, entityType: 'appraisal', entityId: a.id,
        href: `/loans/new?appraisal=${a.id}`, dedupeKey: completedKey(a.id), params: { customer: c!.name, cid: c!.cid },
      });
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'appraisal.completed', entityType: 'appraisal', entityId: a.id,
      after: { rateDate: valuation.rateDate, totalNetMg: valuation.totalNetMg, metalValuePaise: valuation.metalValuePaise.toString(), bestFitRule: rule ?? null, bestFit: fit },
      ip: actor.ip,
    });
    return getAppraisal(tx, actor, a.id);
  });
}

/** COMPLETED → DRAFT (to edit jewels again); clears the snapshots. Not allowed once USED. */
export async function reopenAppraisal(db: DbOrTx, actor: Actor, appraisalId: string, expectedVersion: number): Promise<void> {
  assertCan(actor, 'appraisal.create');
  await db.transaction(async (tx) => {
    const a = await lockAppraisal(tx, actor, appraisalId, 'appraisal.create');
    if (a.status === 'USED') throw new ConflictError('A gold-loan request uses this appraisal, so it cannot be reopened.');
    if (a.status !== 'COMPLETED') throw new ConflictError('Only a completed appraisal can be reopened.');
    if (a.appraiserStaffId !== actor.staffId) throw new ForbiddenError('Only the appraiser who did this appraisal can reopen it.');
    if (a.version !== expectedVersion) throw new StaleEditError();
    await tx.delete(appraisalGoldRates).where(eq(appraisalGoldRates.appraisalId, a.id));
    await tx.update(appraisals).set({
      status: 'DRAFT', rateDate: null, valuation: null, eligibility: null, totalNetMg: null, metalValuePaise: null, completedAt: null,
      version: a.version + 1,
    }).where(eq(appraisals.id, a.id));
    // Operations must not continue the loan on figures that are being changed.
    await completeActionItemsByDedupeKey(tx, completedKey(a.id), actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'appraisal.reopened', entityType: 'appraisal', entityId: a.id, ip: actor.ip });
  });
}

const reasonSchema = z.string('Give a reason').trim().min(3, 'Give a reason').max(300, 'Keep the reason under 300 characters');

/**
 * DRAFT or COMPLETED → CANCELLED with a reason (appraisal.create): the appraiser of record, the OH, or any appraiser for
 * one still waiting in the queue (see setCancelled for the appraiser of record of a waiting one).
 * A USED appraisal is freed with freeAppraisal instead.
 */
export async function cancelAppraisal(db: DbOrTx, actor: Actor, appraisalId: string, reason: string): Promise<void> {
  assertCan(actor, 'appraisal.create');
  const why = parseInput(z.object({ reason: reasonSchema }), { reason }).reason;
  await db.transaction(async (tx) => {
    const a = await lockAppraisal(tx, actor, appraisalId, 'appraisal.create');
    if (a.status === 'CANCELLED') throw new ConflictError('This appraisal is already cancelled.');
    if (a.status === 'USED') throw new ConflictError(await usedByMessage(tx, a.id));
    const mine = a.appraiserStaffId === null || a.appraiserStaffId === actor.staffId || actor.roles.includes('OH');
    if (!mine) throw new ForbiddenError('Only the appraiser doing this appraisal, or the OH, can cancel it.');
    await setCancelled(tx, a, why);
    await completeActionItemsByDedupeKey(tx, waitingKey(a.id), actor.staffId);
    await completeActionItemsByDedupeKey(tx, completedKey(a.id), actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'appraisal.cancelled', entityType: 'appraisal', entityId: a.id, before: { status: a.status }, reason: why, ip: actor.ip,
    });
  });
}

/**
 * Why a USED appraisal cannot be cancelled, naming the real way out: a booked loan keeps it for good; an open request
 * is cancelled by the person who raised it (Approvals or the gold-loan screen), which frees the appraisal.
 */
async function usedByMessage(tx: DbOrTx, appraisalId: string): Promise<string> {
  const [loan] = await tx.select({ id: loans.id }).from(loans).where(eq(loans.appraisalId, appraisalId)).limit(1);
  if (loan) return 'A loan was booked on this appraisal, so it cannot be cancelled.';
  const [r] = await tx.select({ ref: requests.ref }).from(requests)
    .where(and(eq(requests.appraisalId, appraisalId), inArray(requests.status, ['PENDING', 'RETURNED']))).limit(1);
  if (r) {
    return `Request ${r.ref} uses this appraisal. The person who raised it can cancel the request (Approvals screen or the gold-loan screen), or, once a step is approved, an OH or MD can close it on the Approvals screen; the appraisal is then free to use again or to cancel.`;
  }
  return 'A gold-loan request used this appraisal. Ask an OH to check the request on the Approvals screen.';
}

const freeSchema = z
  .object({
    appraisalId: z.string(),
    expectedVersion: z.number().int().min(1),
    to: z.enum(['COMPLETED', 'CANCELLED'], 'Choose whether to reuse or cancel the appraisal'),
    reason: z.string().trim().max(300).nullish(),
  })
  .superRefine((v, ctx) => {
    if (v.to === 'CANCELLED' && (!v.reason || v.reason.length < 3)) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Give a reason' });
  });

/**
 * USED → COMPLETED (reuse) or CANCELLED (FreeAppraisalInput; appraisal.create, requests.raise or requests.close). Allowed only while no
 * loan references it and every request on it is RETURNED / REJECTED / CANCELLED (DB guard appraisals_guard repeats
 * it). A RETURNED request can then be resubmitted with this appraisal (after it is USED again) or a new one
 * (ResubmitInput.appraisalId). Inside the caller's transaction when given a Tx.
 */
export async function freeAppraisal(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  // requests.close (product owner, 30 Nov, Q1): an OH / MD closing a request before its payout frees its appraisal too.
  const p: Permission | null = can(actor, 'appraisal.create') ? 'appraisal.create' : can(actor, 'requests.raise') ? 'requests.raise'
    : can(actor, 'requests.close') ? 'requests.close' : null;
  if (!p) throw new ForbiddenError();
  const v = parseInput(freeSchema, input);
  await db.transaction(async (tx) => {
    const a = await lockAppraisal(tx, actor, v.appraisalId, p);
    if (a.status !== 'USED') throw new ConflictError('Only an appraisal in use by a request can be freed.');
    if (a.version !== v.expectedVersion) throw new StaleEditError();
    const [loan] = await tx.select({ id: loans.id }).from(loans).where(eq(loans.appraisalId, a.id)).limit(1);
    if (loan) throw new ConflictError('A loan was booked on this appraisal, so it cannot be freed.');
    const [open] = await tx.select({ id: requests.id }).from(requests)
      .where(and(eq(requests.appraisalId, a.id), not(inArray(requests.status, ['RETURNED', 'REJECTED', 'CANCELLED'])))).limit(1);
    if (open) throw new ConflictError('A request using this appraisal is still in progress.');
    const reason = v.to === 'CANCELLED' ? v.reason! : null;
    await tx.update(appraisals).set({ status: v.to, cancelReason: reason, version: a.version + 1 }).where(eq(appraisals.id, a.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: v.to === 'COMPLETED' ? 'appraisal.freed' : 'appraisal.cancelled', entityType: 'appraisal',
      entityId: a.id, before: { status: 'USED' }, after: { status: v.to }, reason, ip: actor.ip,
    });
  });
}

// ---------- reads ----------

const appraiser = alias(staff, 'appraiser');

/** customers.view (branch-scoped; NotFound outside). */
export async function getAppraisal(db: DbOrTx, actor: Actor, appraisalId: string): Promise<AppraisalDetail> {
  assertCan(actor, 'customers.view');
  if (!isUuid(appraisalId)) throw new NotFoundError('This appraisal was not found.');
  const scope = branchScope(actor, 'customers.view');
  const [a] = await db
    .select({ a: appraisals, customerCid: customers.cid, customerName: customers.fullName, appraiserName: appraiser.name })
    .from(appraisals)
    .innerJoin(customers, eq(customers.id, appraisals.customerId))
    .leftJoin(appraiser, eq(appraiser.id, appraisals.appraiserStaffId))
    .where(and(eq(appraisals.id, appraisalId), scope ? eq(appraisals.branchId, scope) : undefined));
  if (!a) throw new NotFoundError('This appraisal was not found.');
  const js = await db.select().from(jewels).where(eq(jewels.appraisalId, appraisalId)).orderBy(asc(jewels.lineNo));
  const valuation = a.a.valuation === null ? null : appraisalValuationSchema.parse(a.a.valuation);
  const eligibility = a.a.eligibility === null ? null : appraisalEligibilitySchema.parse(a.a.eligibility);
  return {
    id: a.a.id, customerId: a.a.customerId, customerCid: a.customerCid, customerName: a.customerName, branchId: a.a.branchId,
    status: a.a.status, appraiserStaffId: a.a.appraiserStaffId, appraiserName: a.appraiserName, requestedBy: a.a.requestedBy,
    jewels: js.map((j): JewelRow => ({
      id: j.id, lineNo: j.lineNo, description: j.description, category: j.category, grossMg: j.grossMg, stoneMg: j.stoneMg, netMg: j.netMg,
      declaredPurityPpt: j.declaredPurityPpt, testedPurityPpt: j.testedPurityPpt, purityPpt: j.purityPpt, testMethod: j.testMethod,
      purityOverrideReason: j.purityOverrideReason, huid: j.huid, photoKeys: j.photoKeys, photoSha256: j.photoSha256, goldLotId: j.goldLotId,
      version: j.version,
    })),
    rateDate: a.a.rateDate, valuation, eligibility, completedAt: a.a.completedAt, version: a.a.version,
  };
}

async function duplicateHits(db: DbOrTx, sha: string, excludeCustomerId: string): Promise<DuplicateJewelHit[]> {
  if (!/^[0-9a-f]{64}$/.test(sha)) return [];
  return db
    .select({ jewelId: jewels.id, appraisalId: appraisals.id, customerId: appraisals.customerId, customerCid: customers.cid, appraisedAt: appraisals.createdAt })
    .from(jewels)
    .innerJoin(appraisals, eq(appraisals.id, jewels.appraisalId))
    .innerJoin(customers, eq(customers.id, appraisals.customerId))
    .where(and(eq(jewels.photoSha256, sha), isUuid(excludeCustomerId) ? ne(appraisals.customerId, excludeCustomerId) : undefined))
    .orderBy(desc(appraisals.createdAt))
    .limit(20);
}

/**
 * Jewels of OTHER customers with the same main-photo hash (appraisal.create). Searches every branch on purpose: the same
 * jewel pledged by another customer elsewhere is exactly what Compliance needs to see.
 */
export async function findDuplicateJewels(db: DbOrTx, actor: Actor, photoSha256: string, excludeCustomerId: string): Promise<DuplicateJewelHit[]> {
  assertCan(actor, 'appraisal.create');
  return duplicateHits(db, photoSha256, excludeCustomerId);
}

/**
 * Active GOLD scheme versions (latest per scheme) read with parseStoredSchemeConfig (bookable = no assumed fields;
 * a non-bookable candidate is shown ineligible with NOT_BOOKABLE — the assign-scheme screen never offers it).
 * A version whose stored settings cannot be read at all is left out (it can never be offered).
 */
export async function schemeCandidates(db: DbOrTx, concernId?: string): Promise<SchemeCandidate[]> {
  const rows = await db
    .selectDistinctOn([schemes.id], { s: schemes, version: schemeVersions.version, config: schemeVersions.config })
    .from(schemes)
    .innerJoin(schemeVersions, eq(schemeVersions.schemeId, schemes.id))
    // G-1 (controller rule): no lending under an inactive concern — its schemes are not offered.
    .innerJoin(concerns, and(eq(concerns.id, schemes.concernId), eq(concerns.active, true)))
    .where(and(eq(schemes.loanType, 'GOLD'), eq(schemes.active, true), concernId ? eq(schemes.concernId, concernId) : undefined))
    .orderBy(schemes.id, desc(schemeVersions.version));
  const out: SchemeCandidate[] = [];
  for (const r of rows) {
    try {
      const stored = parseStoredSchemeConfig(r.config);
      out.push({
        schemeId: r.s.id, schemeVersion: r.version, code: r.s.code, name: r.s.name, active: r.s.active,
        bookable: isBookableSchemeConfig(stored), config: stored.config,
      });
    } catch (e) {
      if (!(e instanceof SchemeConfigError)) throw e;
    }
  }
  return out.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}
