// Stage 10 · D — the photo check before gold goes back to the customer (PDF §15 row 4, §9.4). The giver photographs the
// gold in front of the customer; AI compares with the pledge photos (the lot's and its jewels'). PASS goes; a warning or
// no AI needs the giver's reason at the hand-back; a mismatch is held for an OH (not the checker) under
// ai.jewelMismatchAction = HOLD_FOR_REVIEW or unset, or needs a reason under WARN_ONLY. AI only suggests.
import { randomUUID } from 'node:crypto';
import type { S3Client } from '@aws-sdk/client-s3';
import { AiError, type AiImage, type AiProvider, type ComparePhotosResult } from '@mmgc/ai';
import { and, desc, eq, goldLots, isNull, jewelPhotoChecks, jewels, type DbOrTx } from '@mmgc/db';
import { custodyPhotoS3Key, photoCheckStatus, photoOutcome } from '@mmgc/domain';
import { prepareImageForAi } from '@mmgc/kyc';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, completeActionItemsByDedupeKey, createActionItem, filesBucket, getObjectBytes, getSetting,
  parseInput, putObject, recordAudit, sniffDocumentMime, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { LOT_PHOTO_MAX_BYTES } from './payout';
import { checkPhotoSize, stripPhotoMetadata } from './photo-image';
import { scopedServicingLoan } from './servicing-loan';

const PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const heldKey = (id: string) => `ai.photoHeld:${id}`;
export type PhotoCheck = typeof jewelPhotoChecks.$inferSelect;

/** The newest check of a lot not yet used by a hand-back. */
export async function openPhotoCheck(db: DbOrTx, lotId: string): Promise<PhotoCheck | null> {
  const [c] = await db.select().from(jewelPhotoChecks).where(and(eq(jewelPhotoChecks.lotId, lotId), isNull(jewelPhotoChecks.handoverId)))
    .orderBy(desc(jewelPhotoChecks.createdAt)).limit(1);
  return c ?? null;
}

async function toAiImage(s3: S3Client, key: string): Promise<AiImage | null> {
  try {
    const bytes = await getObjectBytes(s3, filesBucket(), key);
    const mime = sniffDocumentMime(bytes);
    if (!mime || !PHOTO_MIMES.has(mime)) return null;
    const p = await prepareImageForAi(bytes, mime);
    return { mediaType: p.mime as AiImage['mediaType'], dataBase64: Buffer.from(p.bytes).toString('base64') };
  } catch { return null; }
}

/** custody.handover.give: photograph the gold to be returned and compare (1–8 photos). */
export async function checkReturnPhotos(
  db: DbOrTx, s3: S3Client, ai: AiProvider | null, actor: Actor, input: { loanId: string; files: { bytes: Uint8Array; mime: string }[] },
): Promise<PhotoCheck> {
  assertCan(actor, 'custody.handover.give');
  const loan = await scopedServicingLoan(db, actor, input.loanId, 'custody.handover.give');
  if (!loan.goldLotId) throw new ValidationError(`Loan ${loan.subHead} has no gold to hand back.`);
  if (input.files.length < 1 || input.files.length > 8) throw new ValidationError('Take 1 to 8 photos.', { photos: 'Take 1 to 8 photos' });
  const [lot] = await db.select({ id: goldLots.id, refs: goldLots.referencePhotoKeys }).from(goldLots).where(eq(goldLots.id, loan.goldLotId));
  if (!lot) throw new NotFoundError('This loan’s gold lot was not found.');
  const checkId = randomUUID();
  const keys: string[] = [];
  for (const f of input.files) {
    if (f.bytes.byteLength === 0 || f.bytes.byteLength > LOT_PHOTO_MAX_BYTES) throw new ValidationError('Each photo must be at most 10 MB.', { photos: 'At most 10 MB' });
    const mime = sniffDocumentMime(f.bytes);
    if (!mime || !PHOTO_MIMES.has(mime) || checkPhotoSize(f.bytes, mime) !== 'ok') throw new ValidationError('Use a clear JPEG, PNG or WebP photo.', { photos: 'Take it again' });
    const key = custodyPhotoS3Key(lot.id, checkId, randomUUID(), mime);
    await putObject(s3, filesBucket(), key, stripPhotoMetadata(f.bytes, mime), mime);
    keys.push(key);
  }
  const jewelKeys = (await db.select({ k: jewels.photoKeys }).from(jewels).where(and(eq(jewels.goldLotId, lot.id), isNull(jewels.releasedAt)))).flatMap((j) => j.k);
  const refKeys = [...lot.refs, ...jewelKeys].slice(0, 8);
  let result: ComparePhotosResult | null = null;
  if (ai && refKeys.length) {
    const reference = (await Promise.all(refKeys.map((k) => toAiImage(s3, k)))).filter((x): x is AiImage => !!x);
    const current = (await Promise.all(keys.map((k) => toAiImage(s3, k)))).filter((x): x is AiImage => !!x);
    if (reference.length && current.length) {
      try { result = await ai.compareJewelPhotos({ reference, current }, { actorStaffId: actor.staffId, entityType: 'gold_lot', entityId: lot.id }); } catch (e) { if (!(e instanceof AiError)) throw e; }
    }
  }
  const cfg = (await getSetting(db, 'ai.photoMatch'))!;
  const mode = await getSetting(db, 'ai.jewelMismatchAction');
  const { outcome, matchPct } = photoOutcome(result, cfg);
  const status = photoCheckStatus(outcome, mode?.mode ?? null);
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(jewelPhotoChecks).values({
      id: checkId, loanId: loan.id, lotId: lot.id, branchId: loan.branchId, photoKeys: keys, verdict: result?.verdict ?? null, matchPct, note: result?.note ?? null,
      outcome, status, checkedBy: actor.staffId,
    }).returning();
    if (status === 'HELD') {
      await createActionItem(tx, {
        kind: 'ai.photoHeld', assigneeRole: 'OH', branchId: loan.branchId, entityType: 'loan', entityId: loan.id, href: `/loans/${loan.id}/hand-back`,
        params: { loan: loan.subHead }, dedupeKey: heldKey(checkId),
      });
    }
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'handback.photoCheck', entityType: 'gold_lot', entityId: lot.id, after: { checkId, outcome, matchPct, status }, ip: actor.ip });
    return row!;
  });
}

const reviewInput = z.object({ checkId: z.uuid(), decision: z.enum(['CLEAR', 'REFUSE']), reason: z.string().trim().min(5, 'Say what you saw.').max(500) }).strict();
/** photos.review (OH, MD): a held check is cleared (the hand-back may go ahead) or refused. Not the person who checked. */
export async function reviewPhotoCheck(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'photos.review');
  const v = parseInput(reviewInput, input);
  await db.transaction(async (tx) => {
    const [c] = await tx.select().from(jewelPhotoChecks).where(eq(jewelPhotoChecks.id, v.checkId)).for('update');
    if (!c) throw new NotFoundError('This photo check was not found.');
    assertCan(actor, 'photos.review', { branchId: c.branchId });
    if (c.checkedBy === actor.staffId) throw new ForbiddenError('Someone other than the person who took the photos must review them.');
    if (c.status !== 'HELD') throw new ConflictError('This photo check is not waiting for review.');
    await tx.update(jewelPhotoChecks).set({ status: v.decision === 'CLEAR' ? 'CLEARED' : 'REFUSED', reviewedBy: actor.staffId, reviewedAt: new Date(), reviewReason: v.reason })
      .where(eq(jewelPhotoChecks.id, c.id));
    await completeActionItemsByDedupeKey(tx, heldKey(c.id), actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'handback.photoReviewed', entityType: 'gold_lot', entityId: c.lotId, reason: v.reason, after: { checkId: c.id, decision: v.decision }, ip: actor.ip });
  });
}

/** At startHandback: what the photo check allows. Returns the check to mark used (with the reason), or null. */
export async function photoGate(db: DbOrTx, lotId: string, reason: string | null | undefined): Promise<{ id: string; reason: string | null } | null> {
  const cfg = (await getSetting(db, 'ai.photoMatch'))!;
  const c = await openPhotoCheck(db, lotId);
  if (!c) {
    if (cfg.requiredAtReturn) throw new ValidationError('Photograph the gold and check it against the pledge photos first.', { photos: 'Check the photos first' });
    return null;
  }
  if (c.status === 'HELD') throw new ConflictError('The photos did not match the pledge photos. An OH must review them before the gold goes back.');
  if (c.status === 'REFUSED') throw new ConflictError('An OH refused this return after the photo check. Take the photos again or ask the OH.');
  if (c.status === 'NEEDS_REASON') {
    const why = reason?.trim() ?? '';
    if (why.length < 5) throw new ValidationError('The photo check was not sure (or AI was not available). Say why this is the customer’s gold.', { photoReason: 'Give a reason' });
    return { id: c.id, reason: why };
  }
  return { id: c.id, reason: null };
}

export async function markPhotoCheckUsed(db: DbOrTx, gate: { id: string; reason: string | null }, handoverId: string): Promise<void> {
  await db.update(jewelPhotoChecks).set({ handoverId, ...(gate.reason ? { reason: gate.reason } : {}) }).where(eq(jewelPhotoChecks.id, gate.id));
}
