// Stage 5 · C — the runner collects the gold (PDF §7.2 step 4): COLLECTION through the custody kernel — the takeover lot is
// created owner TAKEOVER, weighed against the receipt gross at takeover.collectionTolerance (the lower of mg and %), and
// frozen beyond it in the same transaction (OH told). Only after every approved lender is paid and confirmed (DV 5.084).
import { and, eq, isNull, actionItems, custodyEvents, goldLots, lenders, requests, staff, staffRoles, takeoverLenderLoans, takeovers, type DbOrTx, type Tx } from '@mmgc/db';
import {
  collectionToleranceMg, custodyPhotoS3Key, geoSchema, todayIST, recordCollectionInputSchema, startCollectionInputSchema, acceptCollectionDifferenceInputSchema,
} from '@mmgc/domain';
import { recordCustodyEventInTx } from '@mmgc/custody';
import { randomUUID } from 'node:crypto';
import { approvedGoldRatesOn, nextGoldLotNo, stripPhotoMetadata } from '@mmgc/lending';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, createActionItem, filesBucket, parseInput, putObject, recordAudit, sniffDocumentMime, type Actor,
} from '@mmgc/platform';
import { closeToCompleteItem, raiseRequest } from '@mmgc/workflow';
import { requireTakeoverSetting } from './settings';
import { z } from 'zod';

const dueKey = (takeoverId: string) => `takeover.collectionDue:${takeoverId}`;

async function lockTakeover(tx: Tx, takeoverId: string) {
  const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, takeoverId)).for('update');
  if (!t) throw new NotFoundError('This takeover was not found.');
  return t;
}

/** Every approved lender loan paid and its lender's confirmation recorded. */
async function readyToCollect(db: DbOrTx, takeoverId: string) {
  const lines = await db.select().from(takeoverLenderLoans).where(eq(takeoverLenderLoans.takeoverId, takeoverId));
  const approved = lines.filter((l) => l.approved);
  return {
    lines: approved,
    ready: approved.length > 0 && approved.every((l) => l.paidPaise !== null && l.lenderConfirmedAt !== null),
  };
}

/** takeover.convert — assign the runner (takeover.collection roles / named staff; two staff above takeover.transitSafety). */
export async function startCollection(db: DbOrTx, actor: Actor, input: unknown): Promise<{ takeoverId: string }> {
  const i = parseInput(startCollectionInputSchema, input);
  return db.transaction(async (tx) => {
    const t = await lockTakeover(tx, i.takeoverId);
    assertCan(actor, 'takeover.convert', { branchId: t.branchId });
    if (t.status !== 'PAID') throw new ConflictError('The gold is collected only after every approved lender is paid.');
    const { lines, ready } = await readyToCollect(tx, t.id);
    if (!ready) throw new ValidationError('Record each lender\'s confirmation that the money arrived before the runner sets out.');
    const [collection, safety] = await Promise.all([requireTakeoverSetting(tx, 'takeover.collection'), requireTakeoverSetting(tx, 'takeover.transitSafety')]);
    const roles = await tx.select({ role: staffRoles.role }).from(staffRoles).innerJoin(staff, eq(staff.id, staffRoles.staffId))
      .where(and(eq(staffRoles.staffId, i.runnerStaffId), eq(staff.active, true)));
    if (roles.length === 0) throw new ValidationError('Choose an active member of staff to collect the gold.');
    const allowed = collection.namedStaffIds.includes(i.runnerStaffId) || roles.some((r) => (collection.collectorRoles as string[]).includes(r.role));
    if (!allowed) throw new ValidationError('This person may not collect takeover gold (Settings → takeover collection).');
    const paid = lines.reduce((a, l) => a + (l.paidPaise ?? 0n), 0n);
    if (paid > BigInt(safety.twoStaffAbovePaise) && (!i.secondStaffId || i.secondStaffId === i.runnerStaffId)) {
      throw new ValidationError('Above the transit-safety amount two staff go together: choose the second person.', { secondStaffId: 'Choose the second person' });
    }
    await createActionItem(tx, {
      kind: 'takeover.collectionDue', assigneeStaffId: i.runnerStaffId, branchId: t.branchId, entityType: 'takeover', entityId: t.id,
      href: `/takeovers/${t.id}`, params: { ref: t.ref }, dedupeKey: dueKey(t.id),
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.collection_started', entityType: 'takeover', entityId: t.id,
      after: { runnerStaffId: i.runnerStaffId, secondStaffId: i.secondStaffId }, ip: actor.ip,
    });
    return { takeoverId: t.id };
  });
}

/**
 * takeover.collect — the runner, on their phone, at the lender. `lotId` is the id the photos were stored under
 * (the collection route picks it before the upload). A replay (the takeover already collected) returns the same lot.
 */
export async function recordCollection(db: DbOrTx, actor: Actor, input: unknown): Promise<{ lotId: string; eventId: string; frozen: boolean }> {
  const i = parseInput(recordCollectionInputSchema.extend({ lotId: z.uuid(), geo: geoSchema.default({ status: 'NOT_REQUIRED' }) }), input);
  return db.transaction(async (tx) => {
    const t = await lockTakeover(tx, i.takeoverId);
    // Runners travel between branches: the authority is being the person sent (the collectionDue item, below).
    assertCan(actor, 'takeover.collect');
    if (t.goldLotId) {
      if (t.goldLotId !== i.lotId) throw new ConflictError('This takeover\'s gold has already been collected.');
      const [lot] = await tx.select({ frozen: goldLots.frozen }).from(goldLots).where(eq(goldLots.id, t.goldLotId));
      return { lotId: t.goldLotId, eventId: '', frozen: lot?.frozen ?? false };
    }
    if (t.status !== 'PAID') throw new ConflictError('This takeover is not ready for its gold to be collected.');
    const [item] = await tx.select({ id: actionItems.id }).from(actionItems)
      .where(and(eq(actionItems.dedupeKey, dueKey(t.id)), eq(actionItems.assigneeStaffId, actor.staffId), isNull(actionItems.doneAt)));
    if (!item) throw new ValidationError('You are not the person sent to collect this gold.');
    const { lines } = await readyToCollect(tx, t.id);
    const referenceGrossMg = lines.reduce((a, l) => a + (l.grossMg ?? 0), 0);
    const referenceNetMg = lines.reduce((a, l) => a + (l.netMg ?? l.grossMg ?? 0), 0);
    if (referenceGrossMg <= 0) throw new ValidationError('The lender receipts carry no gross weight to compare with.');
    const tol = await requireTakeoverSetting(tx, 'takeover.collectionTolerance');
    const lotNo = await nextGoldLotNo(tx);
    await tx.insert(goldLots).values({
      id: i.lotId, lotNo, ownerKind: 'TAKEOVER', customerId: t.customerId, branchId: t.branchId, referenceGrossMg, referenceNetMg,
      location: 'STAFF', holderStaffId: actor.staffId, createdBy: actor.staffId,
    });
    const ev = await recordCustodyEventInTx(tx, actor, {
      lotId: i.lotId, kind: 'COLLECTION', from: { kind: 'EXTERNAL_LENDER', locationId: null, staffId: null }, to: { kind: 'STAFF', locationId: null, staffId: actor.staffId },
      weighedGrossMg: i.weighedGrossMg, photoKeys: i.photoKeys, geo: i.geo, toleranceOverrideMg: collectionToleranceMg(referenceGrossMg, tol),
      deviceRecordedAt: i.deviceRecordedAt ? new Date(i.deviceRecordedAt) : null,
    });
    await tx.update(takeovers).set({ goldLotId: i.lotId, status: 'COLLECTED', version: t.version + 1 }).where(eq(takeovers.id, t.id));
    await completeActionItemsByDedupeKey(tx, dueKey(t.id), actor.staffId);
    if (ev.frozen) {
      await createActionItem(tx, {
        kind: 'takeover.collectionMismatch', assigneeRole: 'OH', branchId: t.branchId, entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
        params: { ref: t.ref, differenceMg: ev.differenceMg }, dedupeKey: `takeover.collectionMismatch:${t.id}`,
      });
    } else {
      await createActionItem(tx, {
        kind: 'takeover.reappraisalDue', assigneeRole: 'OH', branchId: t.branchId, entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
        params: { ref: t.ref }, dedupeKey: `takeover.reappraisalDue:${t.id}`,
      });
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.collected', entityType: 'takeover', entityId: t.id,
      after: { lotId: i.lotId, lotNo, referenceGrossMg, weighedGrossMg: i.weighedGrossMg, differenceMg: ev.differenceMg, frozen: ev.frozen, weighedOutside: i.weighedOutside },
      ip: actor.ip,
    });
    return { lotId: i.lotId, eventId: ev.eventId, frozen: ev.frozen };
  });
}

/**
 * takeover.convert — raises TAKEOVER_EXCEPTION kind COLLECTION_DIFFERENCE for the weight that differs from the lender
 * receipt, valued at today's approved rate of its purity (916 for a takeover lot) — the chain sends it to the OH up to
 * takeover.collectionTolerance.ohMayAcceptUpToPaise and to an MD above. Unfreezing the lot stays Stage 4's (OH proposes,
 * MD confirms).
 */
export async function acceptCollectionDifference(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  const i = parseInput(acceptCollectionDifferenceInputSchema, input);
  return db.transaction(async (tx) => {
    const t = await lockTakeover(tx, i.takeoverId);
    assertCan(actor, 'takeover.convert', { branchId: t.branchId });
    if (!t.goldLotId || t.collectionDifferenceRequestId) throw new ConflictError('There is no collection difference waiting on this takeover.');
    const [ev] = await tx.select({ weighed: custodyEvents.weighedGrossMg, ref: custodyEvents.referenceGrossMg }).from(custodyEvents)
      .where(and(eq(custodyEvents.lotId, t.goldLotId), eq(custodyEvents.seq, 1)));
    const diffMg = Math.abs((ev?.weighed ?? 0) - (ev?.ref ?? 0));
    if (diffMg === 0) throw new ValidationError('The collected weight matches the lender receipt.');
    const [rate] = await approvedGoldRatesOn(tx, todayIST(), [916]);
    if (!rate) throw new ValidationError('Today\'s 916 gold rate is not approved yet, so the difference cannot be valued. Ask Accounts and an MD to set it.');
    const valuePaise = (BigInt(diffMg) * rate.ratePaisePerGram + 999n) / 1000n;
    const r = await raiseRequest(tx, actor, {
      type: 'TAKEOVER_EXCEPTION', customerId: t.customerId, amountPaise: valuePaise.toString(),
      data: { takeoverId: t.id, kind: 'COLLECTION_DIFFERENCE', amountPaise: valuePaise.toString(), reason: i.reason },
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.difference_requested', entityType: 'takeover', entityId: t.id, after: { requestId: r.requestId, diffMg, valuePaise }, reason: i.reason, ip: actor.ip });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/** takeover.convert — on the COMPLETED COLLECTION_DIFFERENCE request: the takeover records the accepted difference. */
export async function completeCollectionDifference(db: DbOrTx, actor: Actor, input: unknown): Promise<{ takeoverId: string }> {
  const { requestId } = parseInput(z.object({ requestId: z.uuid() }), input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requests).where(eq(requests.id, requestId)).for('update');
    const d = r?.data as { takeoverId?: string; kind?: string } | undefined;
    if (!r || r.type !== 'TAKEOVER_EXCEPTION' || d?.kind !== 'COLLECTION_DIFFERENCE' || !d.takeoverId) throw new NotFoundError('This request was not found.');
    if (r.status !== 'COMPLETED' || r.withdrawnAt) throw new ConflictError('The difference has not been accepted.');
    const t = await lockTakeover(tx, d.takeoverId);
    assertCan(actor, 'takeover.convert', { branchId: t.branchId });
    await tx.update(takeovers).set({ collectionDifferenceRequestId: r.id, version: t.version + 1 }).where(eq(takeovers.id, t.id));
    await completeActionItemsByDedupeKey(tx, `takeover.collectionMismatch:${t.id}`, actor.staffId);
    await closeToCompleteItem(tx, r.id, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.difference_accepted', entityType: 'takeover', entityId: t.id, after: { requestId: r.id }, ip: actor.ip });
    return { takeoverId: t.id };
  });
}

/**
 * takeover.collect — the runner's photo of the whole lot, stored before the collection (the kernel takes stored keys):
 * key = custodyPhotoS3Key(lotId, takeoverId, …) with the lot id the collection then creates; JPEG / PNG / WebP ≤ 10 MB,
 * metadata stripped. Only the runner sent to collect this takeover.
 */
export async function storeCollectionPhoto(
  db: DbOrTx, s3: Parameters<typeof putObject>[0], actor: Actor, input: { takeoverId: string; lotId: string; file: { bytes: Uint8Array } },
): Promise<{ key: string }> {
  assertCan(actor, 'takeover.collect');
  if (!z.uuid().safeParse(input.takeoverId).success || !z.uuid().safeParse(input.lotId).success) throw new NotFoundError('This takeover was not found.');
  const [item] = await db.select({ id: actionItems.id }).from(actionItems)
    .where(and(eq(actionItems.dedupeKey, dueKey(input.takeoverId)), eq(actionItems.assigneeStaffId, actor.staffId), isNull(actionItems.doneAt)));
  if (!item) throw new ValidationError('You are not the person sent to collect this gold.');
  if (input.file.bytes.byteLength === 0 || input.file.bytes.byteLength > 10 * 1024 * 1024) throw new ValidationError('The photo must be at most 10 MB.');
  const mime = sniffDocumentMime(input.file.bytes);
  if (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'image/webp') throw new ValidationError('Use a JPEG, PNG or WebP photo.');
  const key = custodyPhotoS3Key(input.lotId, input.takeoverId, randomUUID(), mime);
  await putObject(s3, filesBucket(), key, stripPhotoMetadata(input.file.bytes, mime), mime);
  await recordAudit(db, { actorStaffId: actor.staffId, action: 'takeover.collection_photo', entityType: 'takeover', entityId: input.takeoverId, after: { key }, ip: actor.ip });
  return { key };
}

/** The sync's COLLECTION step (Stage 4 queue): the queued collection recorded with its device time and step id. */
export async function recordQueuedCollection(tx: Tx, actor: Actor, input: { takeoverId: string; lotId: string; weighedGrossMg: number; photoKeys: string[]; weighedOutside: boolean; geo: unknown; clientActionId: string; deviceRecordedAt: string }): Promise<{ lotId: string; eventId: string; lotNo: string | null }> {
  const r = await recordCollection(tx, actor, input);
  const [lot] = await tx.select({ lotNo: goldLots.lotNo }).from(goldLots).where(eq(goldLots.id, r.lotId));
  return { lotId: r.lotId, eventId: r.eventId, lotNo: lot?.lotNo ?? null };
}

export interface RunnerCollection {
  takeoverId: string; ref: string; lenders: { name: string; branchName: string | null; town: string | null; phone: string | null; loanNo: string }[];
  expectedGrossMg: number; toleranceMg: number | null;
}

/**
 * takeover.collect — the collections the runner is sent on (open collectionDue items assigned to them): lender, branch,
 * town, phone and the expected weight from the receipts. No customer data (the phone keeps this offline).
 */
export async function runnerCollections(db: DbOrTx, actor: Actor): Promise<RunnerCollection[]> {
  if (!can(actor, 'takeover.collect')) return [];
  const items = await db.select({ entityId: actionItems.entityId }).from(actionItems)
    .where(and(eq(actionItems.kind, 'takeover.collectionDue'), eq(actionItems.assigneeStaffId, actor.staffId), isNull(actionItems.doneAt)));
  if (items.length === 0) return [];
  const tol = await requireTakeoverSetting(db, 'takeover.collectionTolerance').catch(() => null);
  const out: RunnerCollection[] = [];
  for (const it of items) {
    if (!it.entityId) continue;
    const [t] = await db.select({ id: takeovers.id, ref: takeovers.ref, status: takeovers.status, goldLotId: takeovers.goldLotId }).from(takeovers).where(eq(takeovers.id, it.entityId));
    if (!t || t.status !== 'PAID' || t.goldLotId) continue;
    const lines = await db.select({ l: takeoverLenderLoans, name: lenders.name, branchName: lenders.branchName, town: lenders.town, phone: lenders.contactPhone })
      .from(takeoverLenderLoans).innerJoin(lenders, eq(lenders.id, takeoverLenderLoans.lenderId))
      .where(and(eq(takeoverLenderLoans.takeoverId, t.id), eq(takeoverLenderLoans.approved, true)));
    const expectedGrossMg = lines.reduce((a, r) => a + (r.l.grossMg ?? 0), 0);
    out.push({
      takeoverId: t.id, ref: t.ref, expectedGrossMg,
      toleranceMg: tol && expectedGrossMg > 0 ? collectionToleranceMg(expectedGrossMg, tol) : null,
      lenders: lines.map((r) => ({ name: r.name, branchName: r.branchName, town: r.town, phone: r.phone, loanNo: r.l.lenderLoanNo ?? '—' })),
    });
  }
  return out;
}
