// Owner: Stage 4 track A (custody photos). One upload path (/custody/photos → uploadCustodyPhoto) and one serving path
// (getCustodyFile → vaultPhotoResponse) for every custody photo of every track. The upload copies the 3a payout
// lot-photo rules exactly: sniffed JPEG / PNG / WebP, ≤ 10 MB, ≤ 40 MP, camera metadata removed, storage first, the
// audit row records the key. Keys are custodyPhotoS3Key(lotId, scopeId, uuid, mime) and are checked with the exact
// regex (isCustodyPhotoKey) wherever they come back — never a prefix check.
//
// Scopes (what scopeId names, and who may photograph it):
//   a PENDING hand-over of the lot            — its receiver (custody.handover.receive; named, or their role there)
//   an item of an IN_PROGRESS surprise audit  — that audit's auditor (custody.audit.run)                         [track B]
//   an open freeze of the lot                 — an OH (custody.verify / custody.unfreeze.propose): verification
//                                               weighing and the proposed reference photos
//   the lot itself (scopeId = lotId)          — custody.freeze.flag: photos of what looks wrong
//   an imported open gold loan without a lot  — custody.opening.register; lotId = the planned lot id (not a lot yet)  [track B]
//   anything else (a new uuid)                — the giver's optional photos of a hand-over being started
//                                               (custody.handover.give; startHandover creates the hand-over with that id)
import { randomUUID } from 'node:crypto';
import {
  actionItems, and, custodyEvents, custodyHandovers, custodyLocations, customers, eq, goldLotChanges, goldLotFreezes, goldLotUnfreezeRequests, goldLots, isNull, jewels,
  loans, lockerAuditItems, lockerAudits, takeoverOpenings, type DbOrTx,
} from '@mmgc/db';
import { custodyPhotoS3Key, custodyPhotoUploadInputSchema, isUuid } from '@mmgc/domain';
import { LOT_PHOTO_MAX_BYTES, checkPhotoSize, photoMimeOfKey, stripPhotoMetadata } from '@mmgc/lending';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, can, filesBucket, parseInput, putObject, recordAudit, sniffDocumentMime,
  type Actor,
} from '@mmgc/platform';
import { isRunnerOnly, lotVisible } from './a-common';
import { policyFileLocation } from './insurance';
import type { CustodyFileLocation, CustodyFileRef } from './types';

type S3 = Parameters<typeof putObject>[0];
type Scope = 'HANDOVER_RECEIPT' | 'AUDIT_ITEM' | 'FREEZE' | 'FLAG' | 'OPENING' | 'NEW_HANDOVER' | 'COLLECTION';

const PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** Which scope `scopeId` is for this lot, and whether the actor may photograph it (read-only; refuses otherwise). */
async function authoriseScope(db: DbOrTx, actor: Actor, lotId: string, scopeId: string): Promise<Scope> {
  const [lot] = await db.select({ id: goldLots.id, branchId: goldLots.branchId, status: goldLots.status }).from(goldLots).where(eq(goldLots.id, lotId));
  const visible = lot ? await lotVisible(db, actor, lot.id) : false;

  const [h] = await db.select().from(custodyHandovers).where(eq(custodyHandovers.id, scopeId));
  if (h) {
    if (h.lotId !== lotId || !visible) throw new NotFoundError('This hand-over was not found.');
    assertCan(actor, 'custody.handover.receive');
    if (h.status !== 'PENDING_RECEIPT') throw new ConflictError(`Hand-over ${h.ref} is no longer waiting to be received.`);
    if (h.fromStaffId === actor.staffId) throw new ForbiddenError('The receiver takes these photos, on their own phone.');
    const branchId = h.toLocationId
      ? (await db.select({ b: custodyLocations.branchId }).from(custodyLocations).where(eq(custodyLocations.id, h.toLocationId)))[0]?.b ?? null : null;
    const mine = h.toStaffId ? h.toStaffId === actor.staffId
      : Boolean(h.toRole && actor.roles.includes(h.toRole) && can(actor, 'custody.handover.receive', branchId ? { branchId } : {}));
    if (!mine) throw new ForbiddenError(`Hand-over ${h.ref} is for another person.`);
    return 'HANDOVER_RECEIPT';
  }

  const [item] = await db.select({ lotId: lockerAuditItems.lotId, status: lockerAudits.status, startedBy: lockerAudits.startedBy })
    .from(lockerAuditItems).innerJoin(lockerAudits, eq(lockerAudits.id, lockerAuditItems.auditId)).where(eq(lockerAuditItems.id, scopeId));
  if (item) {
    assertCan(actor, 'custody.audit.run');
    if (item.lotId !== lotId || item.startedBy !== actor.staffId || item.status !== 'IN_PROGRESS') throw new NotFoundError('This audit lot was not found.');
    return 'AUDIT_ITEM';
  }

  const [f] = await db.select({ lotId: goldLotFreezes.lotId, unfrozenAt: goldLotFreezes.unfrozenAt }).from(goldLotFreezes).where(eq(goldLotFreezes.id, scopeId));
  if (f) {
    if (!can(actor, 'custody.verify') && !can(actor, 'custody.unfreeze.propose')) throw new ForbiddenError();
    if (f.lotId !== lotId || !visible) throw new NotFoundError('This frozen lot was not found.');
    if (f.unfrozenAt) throw new ConflictError('This lot is no longer frozen.');
    return 'FREEZE';
  }

  if (scopeId === lotId) {
    assertCan(actor, 'custody.freeze.flag');
    if (!lot || !visible) throw new NotFoundError('This gold lot was not found.');
    return 'FLAG';
  }

  const [loan] = await db.select({ source: loans.source, type: loans.type, status: loans.status, goldLotId: loans.goldLotId, branchId: customers.branchId })
    .from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).where(eq(loans.id, scopeId));
  if (loan) {
    assertCan(actor, 'custody.opening.register');
    if (lot) throw new ConflictError('Take the photos again (this lot number is already used).');
    if (!can(actor, 'custody.opening.register', { branchId: loan.branchId }) || loan.source !== 'IMPORT' || loan.type !== 'GOLD'
      || loan.status !== 'OPEN' || loan.goldLotId) {
      throw new NotFoundError('This loan was not found.');
    }
    return 'OPENING';
  }

  // Stage 5: the runner sent to collect a takeover's gold photographs it (lotId = the lot the phone made; the step makes it).
  const [due] = await db.select({ id: actionItems.id }).from(actionItems)
    .where(and(eq(actionItems.dedupeKey, `takeover.collectionDue:${scopeId}`), eq(actionItems.assigneeStaffId, actor.staffId), isNull(actionItems.doneAt)));
  if (due) {
    assertCan(actor, 'takeover.collect');
    if (lot) throw new ConflictError('Take the photos again (this lot number is already used).');
    return 'COLLECTION';
  }

  // Stage 5: a takeover running at go-live whose gold is already WITH_MMGC — the confirming OH photographs it (lotId = the
  // planned lot id, as for an imported loan's opening).
  const [opening] = await db.select({ status: takeoverOpenings.status, goldPlace: takeoverOpenings.goldPlace, branchId: takeoverOpenings.branchId })
    .from(takeoverOpenings).where(eq(takeoverOpenings.id, scopeId));
  if (opening) {
    assertCan(actor, 'takeover.opening.confirm');
    if (lot) throw new ConflictError('Take the photos again (this lot number is already used).');
    if (opening.status !== 'PENDING_CONFIRMATION' || opening.goldPlace !== 'WITH_MMGC' || !can(actor, 'takeover.opening.confirm', { branchId: opening.branchId })) throw new NotFoundError('This record was not found.');
    return 'OPENING';
  }

  // The giver's photos of a hand-over about to start (the new hand-over takes this id).
  assertCan(actor, 'custody.handover.give');
  if (!lot || !visible) throw new NotFoundError('This gold lot was not found.');
  if (lot.status === 'RELEASED') throw new ConflictError('This lot has been released; it is no longer in custody.');
  if (isRunnerOnly(actor, 'custody.handover.give')) {
    const [held] = await db.select({ id: goldLots.id }).from(goldLots).where(and(eq(goldLots.id, lot.id), eq(goldLots.holderStaffId, actor.staffId)));
    if (!held) throw new ForbiddenError('You can photograph only gold you carry.');
  }
  return 'NEW_HANDOVER';
}

/**
 * Route /custody/photos (POST multipart, I6 withIdempotency): custody.handover.give / receive / audit.run /
 * opening.register / freeze.flag as the scope needs; the payout lot-photo rules (sniffed jpeg/png/webp, ≤ 10 MB, ≤ 40 MP,
 * metadata stripped — lending's checkPhotoSize / stripPhotoMetadata); key custodyPhotoS3Key(lotId, scopeId, uuid, mime)
 * (custodyPhotoUploadInputSchema); storage first, audit row records the key.
 */
export async function uploadCustodyPhoto(
  db: DbOrTx, s3: S3, actor: Actor, input: { lotId: string; scopeId: string; file: { bytes: Uint8Array; mime: string } },
): Promise<{ key: string }> {
  assertCan(actor, 'custody.view');
  const { lotId, scopeId } = parseInput(custodyPhotoUploadInputSchema, { lotId: input.lotId, scopeId: input.scopeId });
  const bytes = input.file.bytes;
  if (bytes.byteLength === 0 || bytes.byteLength > LOT_PHOTO_MAX_BYTES) throw new ValidationError('The photo must be at most 10 MB.', { photo: 'At most 10 MB' });
  const mime = sniffDocumentMime(bytes);
  if (!mime || !PHOTO_MIMES.has(mime)) throw new ValidationError('Use a JPEG, PNG or WebP photo.', { photo: 'Use a JPEG, PNG or WebP photo' });
  if (checkPhotoSize(bytes, mime) !== 'ok') throw new ValidationError('This photo cannot be used (unreadable or too large). Take it again.', { photo: 'Take it again' });
  const scope = await authoriseScope(db, actor, lotId, scopeId);
  const key = custodyPhotoS3Key(lotId, scopeId, randomUUID(), mime);
  // Storage first, before any lock or audit row (I6); the audit row records the key.
  await putObject(s3, filesBucket(), key, stripPhotoMetadata(bytes, mime), mime);
  await recordAudit(db, {
    actorStaffId: actor.staffId, action: 'custody.photo_uploaded', entityType: 'gold_lot', entityId: lotId, after: { scope, scopeId, key, mime }, ip: actor.ip,
  });
  return { key };
}

/**
 * The photos of a lot that may be served, by the id of the record holding them: the lot itself (its current reference
 * photos), a custody event, a hand-over (the giver's photos), a lot change (new reference photos), an unfreeze request
 * (the proposed reference photos) or a jewel of the lot (its appraisal photos). Null when the id is none of them.
 */
async function photoKeysOf(db: DbOrTx, lotId: string, sourceId: string): Promise<string[] | null> {
  if (sourceId === lotId) return (await db.select({ k: goldLots.referencePhotoKeys }).from(goldLots).where(eq(goldLots.id, lotId)))[0]?.k ?? null;
  const [e] = await db.select({ k: custodyEvents.photoKeys }).from(custodyEvents).where(and(eq(custodyEvents.id, sourceId), eq(custodyEvents.lotId, lotId)));
  if (e) return e.k;
  const [h] = await db.select({ k: custodyHandovers.giverPhotoKeys }).from(custodyHandovers).where(and(eq(custodyHandovers.id, sourceId), eq(custodyHandovers.lotId, lotId)));
  if (h) return h.k;
  const [c] = await db.select({ k: goldLotChanges.referencePhotoKeysAfter }).from(goldLotChanges).where(and(eq(goldLotChanges.id, sourceId), eq(goldLotChanges.lotId, lotId)));
  if (c) return c.k ?? [];
  const [r] = await db.select({ k: goldLotUnfreezeRequests.proposedReferencePhotoKeys }).from(goldLotUnfreezeRequests)
    .innerJoin(goldLotFreezes, eq(goldLotFreezes.id, goldLotUnfreezeRequests.freezeId))
    .where(and(eq(goldLotUnfreezeRequests.id, sourceId), eq(goldLotFreezes.lotId, lotId)));
  if (r) return r.k ?? [];
  const [j] = await db.select({ k: jewels.photoKeys }).from(jewels).where(and(eq(jewels.id, sourceId), eq(jewels.goldLotId, lotId), isNull(jewels.releasedAt)));
  if (j) return j.k;
  return null;
}

/**
 * The locator for vaultPhotoResponse (the one photo path): an event's photo (custody.view, branch-scoped through the lot,
 * 1-based index) or an insurance policy file (insurance.view — delegates to D's policyFileLocation). NotFound otherwise.
 * "Event" is any photo-holding record of the lot (photoKeysOf): the lot's own reference photos (id = the lot id), a
 * custody event, a hand-over's giver photos, a lot change, an unfreeze proposal or a jewel of the lot.
 */
export async function getCustodyFile(db: DbOrTx, actor: Actor, ref: CustodyFileRef): Promise<CustodyFileLocation> {
  if (ref.kind === 'insurancePolicyFile') return policyFileLocation(db, actor, ref.policyId);
  assertCan(actor, 'custody.view');
  const notFound = () => new NotFoundError('This photo was not found.');
  if (!isUuid(ref.lotId) || !isUuid(ref.eventId) || !Number.isSafeInteger(ref.index) || ref.index < 1) throw notFound();
  if (!(await lotVisible(db, actor, ref.lotId))) throw notFound();
  const keys = await photoKeysOf(db, ref.lotId, ref.eventId);
  const key = keys?.[ref.index - 1];
  if (!key) throw notFound();
  const [lot] = await db.select({ lotNo: goldLots.lotNo }).from(goldLots).where(eq(goldLots.id, ref.lotId));
  const ext = /\.([a-z0-9]+)$/i.exec(key)?.[1]?.toLowerCase() ?? 'bin';
  return { s3Key: key, mime: photoMimeOfKey(key), fileName: `${lot!.lotNo}-${ref.index}.${ext}` };
}
