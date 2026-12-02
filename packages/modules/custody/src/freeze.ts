// Owner: Stage 4 track A (freeze, verification, unfreeze). PDF §9.4 "instant freeze", §17 "dual verification": a frozen
// lot is a hard block (service and DB) until an OH proposes the unfreeze — with an investigation note and a verification
// weighing made after the freeze — and a DIFFERENT person, an MD, approves it (Q7a). With custody.unfreeze
// .excludeInvolvedStaff the people of the hand-over that froze the lot take neither half (Q7b). A reference correction
// is allowed only when custody.unfreeze.allowReferenceCorrection, recorded by the OH and confirmed by the MD with a
// written note (Q7c). While custody.unfreeze is unset, unfreezing is refused (the MD's item comes from the watch job).
//
// Lock order (binding): gold lot (lockLot) → freeze row → unfreeze request → audit row last.
import { randomUUID } from 'node:crypto';
import {
  actionItems, and, auditLog, custodyEvents, custodyHandovers, desc, eq, goldLotChanges, goldLotFreezes, goldLotUnfreezeRequests, goldLots, gt, isNull,
  lockerAuditItems, lockerAudits, sql, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  decideUnfreezeInputSchema, designateVerificationInputSchema, flagLotInputSchema, isCustodyPhotoKey, proposeUnfreezeInputSchema,
  weighForVerificationInputSchema,
} from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, completeActionItemsByDedupeKey, createActionItem, parseInput, recordAudit,
  type Actor,
} from '@mmgc/platform';
import { lotVisible, requireDevice, settingNotSet } from './a-common';
import { custodySetting, freezeLotInTx, lockLot, recordCustodyEventInTx } from './core';
import type { FreezeResult, LockedLot, RecordedCustodyEvent, UnfreezeDecisionResult, UnfreezeProposal } from './types';

type Freeze = typeof goldLotFreezes.$inferSelect;

/** The open freeze `freezeId` with its lot locked first (lock order), then the freeze row. */
async function lockFreeze(tx: Tx, freezeId: string): Promise<{ lot: LockedLot; freeze: Freeze }> {
  const [peek] = await tx.select({ lotId: goldLotFreezes.lotId }).from(goldLotFreezes).where(eq(goldLotFreezes.id, freezeId));
  if (!peek) throw new NotFoundError('This frozen lot was not found.');
  const lot = await lockLot(tx, peek.lotId);
  const [freeze] = await tx.select().from(goldLotFreezes).where(eq(goldLotFreezes.id, freezeId)).for('update');
  if (freeze!.unfrozenAt) throw new ConflictError(`Lot ${lot.lotNo} is no longer frozen by this freeze.`);
  return { lot, freeze: freeze! };
}

/** The people of the hand-over that froze the lot (giver and receiver) — Q7(b). */
async function involvedStaff(tx: DbOrTx, freeze: Freeze): Promise<Set<string>> {
  if (!freeze.handoverId) return new Set();
  const [h] = await tx.select({ giver: custodyHandovers.fromStaffId, receiver: custodyHandovers.receivedBy }).from(custodyHandovers)
    .where(eq(custodyHandovers.id, freeze.handoverId));
  return new Set([h?.giver, h?.receiver].filter((x): x is string => Boolean(x)));
}

/** Why a verification weighing no longer stands for its lot (R2, re-review of track B): null while it is the latest fact. */
export type StaleVerification = { kind: 'LATER_WEIGHING' } | { kind: 'NOT_FOUND_IN_AUDIT'; auditRef: string } | { kind: 'FLAGGED_AFTER' };

/**
 * R2: a proposal stands on its verification weighing only while nothing newer is known about the lot — no custody event
 * after it (a later weighing, by audit or verification), no surprise audit that recorded the lot "not found" after it and
 * no staff flag raised on the (already frozen) lot after it.
 * Otherwise the OH must weigh it again and propose on the new weighing; the MD cannot approve the old proposal.
 * (Today the DB already keeps "not found" from following a verification — a verified lot is with the OH, and MISSING is
 * only for a lot recorded in the branch's lockers — so the audit check is the backstop if a later stage changes that.)
 */
export async function staleVerification(db: DbOrTx, lotId: string, eventId: string): Promise<StaleVerification | null> {
  const [e] = await db.select({ seq: custodyEvents.seq, at: custodyEvents.createdAt }).from(custodyEvents).where(eq(custodyEvents.id, eventId));
  if (!e) return { kind: 'LATER_WEIGHING' };
  const [later] = await db.select({ id: custodyEvents.id }).from(custodyEvents).where(and(eq(custodyEvents.lotId, lotId), gt(custodyEvents.seq, e.seq))).limit(1);
  if (later) return { kind: 'LATER_WEIGHING' };
  const [missing] = await db.select({ ref: lockerAudits.ref }).from(lockerAuditItems).innerJoin(lockerAudits, eq(lockerAudits.id, lockerAuditItems.auditId))
    .where(and(eq(lockerAuditItems.lotId, lotId), eq(lockerAuditItems.result, 'MISSING'), gt(lockerAuditItems.recordedAt, e.at))).limit(1);
  if (missing) return { kind: 'NOT_FOUND_IN_AUDIT', auditRef: missing.ref };
  const [flag] = await db.select({ seq: auditLog.seq }).from(auditLog)
    .where(and(eq(auditLog.entityType, 'gold_lot'), eq(auditLog.entityId, lotId), eq(auditLog.action, 'custody.lot_flagged'), gt(auditLog.at, e.at))).limit(1);
  return flag ? { kind: 'FLAGGED_AFTER' } : null;
}

const staleMessage = (lotNo: string, s: StaleVerification) => {
  if (s.kind === 'LATER_WEIGHING') return `Lot ${lotNo} was weighed again after this verification weighing: propose on the latest weighing.`;
  if (s.kind === 'NOT_FOUND_IN_AUDIT') return `Lot ${lotNo} was not found in surprise audit ${s.auditRef} after this weighing: find it and weigh it again.`;
  return `Lot ${lotNo} was flagged by staff after this weighing: look into the flag and weigh it again.`;
};

/** custody.freeze.flag — STAFF_FLAG freeze with a note (flagLotInputSchema), through freezeLotInTx. */
export async function flagLot(db: DbOrTx, actor: Actor, input: unknown): Promise<FreezeResult> {
  assertCan(actor, 'custody.freeze.flag');
  const v = parseInput(flagLotInputSchema, input);
  return db.transaction(async (tx) => {
    if (!(await lotVisible(tx, actor, v.lotId))) throw new NotFoundError('This gold lot was not found.');
    const lot = await lockLot(tx, v.lotId);
    assertCan(actor, 'custody.freeze.flag', { branchId: lot.branchId });
    if (lot.status === 'RELEASED') throw new ConflictError(`Lot ${lot.lotNo} has been released; it is no longer in custody.`);
    // Optional photos of what looks wrong: taken through /custody/photos with the lot itself as the scope.
    if (!v.photoKeys.every((k) => isCustodyPhotoKey(lot.id, lot.id, k))) {
      throw new ValidationError('Those photos do not belong to this lot. Take them again.', { photoKeys: 'Take the photos again' });
    }
    const r = await freezeLotInTx(tx, actor, { lotId: lot.id, cause: 'STAFF_FLAG', note: v.note });
    if (r.alreadyFrozen) {
      // R2: a flag on an already-frozen lot is a new fact about it, never lost: the note goes on the audit row, the OH and
      // the MDs are told (closed with the unfreeze), and an unfreeze cannot be approved on a weighing made before it.
      const flagId = randomUUID();
      const item = { kind: 'custody.lotFrozen', entityType: 'gold_lot', entityId: lot.id, href: `/custody/freezes/${r.freezeId}`, params: { lotNo: lot.lotNo } };
      await createActionItem(tx, { ...item, assigneeRole: 'OH', branchId: lot.branchId, dedupeKey: `custody.lotFlagged:${flagId}:OH` });
      await createActionItem(tx, { ...item, assigneeRole: 'MD', dedupeKey: `custody.lotFlagged:${flagId}:MD` });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'custody.lot_flagged', entityType: 'gold_lot', entityId: lot.id,
        after: { freezeId: r.freezeId, lotNo: lot.lotNo, alreadyFrozen: true, photoKeys: v.photoKeys }, reason: v.note, ip: actor.ip,
      });
      return r;
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.lot_flagged', entityType: 'gold_lot', entityId: lot.id,
      after: { freezeId: r.freezeId, lotNo: lot.lotNo, photoKeys: v.photoKeys }, ip: actor.ip,
    });
    return r;
  });
}

/**
 * custody.verify — an OH designates themselves to verify a frozen lot (designateVerificationInputSchema): sets
 * gold_lot_freezes.verification_designated_by once; the holder then starts a VERIFICATION hand-over to that OH. When the
 * OH already holds the lot, they use weighForVerification instead.
 */
export async function designateVerification(db: DbOrTx, actor: Actor, input: unknown): Promise<{ freezeId: string }> {
  assertCan(actor, 'custody.verify');
  const v = parseInput(designateVerificationInputSchema, input);
  return db.transaction(async (tx) => {
    const { lot, freeze } = await lockFreeze(tx, v.freezeId);
    assertCan(actor, 'custody.verify', { branchId: lot.branchId });
    if (freeze.verificationDesignatedBy === actor.staffId) return { freezeId: freeze.id };
    if (freeze.verificationDesignatedBy) throw new ConflictError(`Another OH is already verifying lot ${lot.lotNo}.`);
    await tx.update(goldLotFreezes).set({ verificationDesignatedBy: actor.staffId, verificationDesignatedAt: new Date() }).where(eq(goldLotFreezes.id, freeze.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.verification_designated', entityType: 'gold_lot', entityId: lot.id,
      after: { freezeId: freeze.id, lotNo: lot.lotNo }, ip: actor.ip,
    });
    return { freezeId: freeze.id };
  });
}

/** custody.verify — the OH holding a frozen lot re-weighs it (VERIFICATION_WEIGH, no move; weighForVerificationInputSchema). */
export async function weighForVerification(db: DbOrTx, actor: Actor, input: unknown): Promise<RecordedCustodyEvent> {
  assertCan(actor, 'custody.verify');
  const v = parseInput(weighForVerificationInputSchema, input);
  requireDevice(actor);
  return db.transaction(async (tx) => {
    const { lot, freeze } = await lockFreeze(tx, v.freezeId);
    if (lot.location !== 'STAFF' || lot.holderStaffId !== actor.staffId) {
      throw new ConflictError(`You do not hold lot ${lot.lotNo}: ask the person holding it to hand it to you for verification.`);
    }
    if (freeze.verificationDesignatedBy && freeze.verificationDesignatedBy !== actor.staffId) throw new ConflictError(`Another OH is verifying lot ${lot.lotNo}.`);
    if (!v.photoKeys.every((k) => isCustodyPhotoKey(lot.id, freeze.id, k))) {
      throw new ValidationError('Those photos do not belong to this verification. Take them again.', { photoKeys: 'Take the photos again' });
    }
    if (!freeze.verificationDesignatedBy) {
      await tx.update(goldLotFreezes).set({ verificationDesignatedBy: actor.staffId, verificationDesignatedAt: new Date() }).where(eq(goldLotFreezes.id, freeze.id));
    }
    const me = { kind: 'STAFF' as const, locationId: null, staffId: actor.staffId };
    const r = await recordCustodyEventInTx(tx, actor, {
      lotId: lot.id, kind: 'VERIFICATION_WEIGH', from: me, to: me, weighedGrossMg: v.weighedGrossGrams, photoKeys: v.photoKeys, geo: v.geo,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.verification_weighed', entityType: 'gold_lot', entityId: lot.id,
      after: { freezeId: freeze.id, lotNo: lot.lotNo, eventId: r.eventId, weighedGrossMg: v.weighedGrossGrams, differenceMg: r.differenceMg, photoKeys: v.photoKeys },
      ip: actor.ip,
    });
    return r;
  });
}

/**
 * custody.unfreeze.propose — the OH proposes (proposeUnfreezeInputSchema): investigation note, a VERIFICATION_WEIGH after
 * the freeze, an optional reference correction only if custody.unfreeze.allowReferenceCorrection; refused while
 * custody.unfreeze is unset; excluded people per custody.unfreeze.excludeInvolvedStaff. Raises custody.unfreezeToDecide (MD).
 */
export async function proposeUnfreeze(db: DbOrTx, actor: Actor, input: unknown): Promise<UnfreezeProposal> {
  assertCan(actor, 'custody.unfreeze.propose');
  const v = parseInput(proposeUnfreezeInputSchema, input);
  return db.transaction(async (tx) => {
    const unfreeze = await custodySetting(tx, 'custody.unfreeze');
    if (!unfreeze) throw settingNotSet('custody.unfreeze');
    const { lot, freeze } = await lockFreeze(tx, v.freezeId);
    assertCan(actor, 'custody.unfreeze.propose', { branchId: lot.branchId });
    if (unfreeze.excludeInvolvedStaff && (await involvedStaff(tx, freeze)).has(actor.staffId)) {
      throw new ForbiddenError('You were part of the hand-over that froze this lot, so another OH must propose the unfreeze.');
    }
    const [e] = await tx.select({ id: custodyEvents.id, kind: custodyEvents.kind, lotId: custodyEvents.lotId, at: custodyEvents.createdAt })
      .from(custodyEvents).where(eq(custodyEvents.id, v.verificationEventId));
    if (!e || e.lotId !== lot.id || e.kind !== 'VERIFICATION_WEIGH' || e.at < freeze.raisedAt) {
      throw new ValidationError('Weigh the lot for verification (after it was frozen) before proposing the unfreeze.', { verificationEventId: 'Weigh it first' });
    }
    const stale = await staleVerification(tx, lot.id, e.id);
    if (stale) throw new ValidationError(staleMessage(lot.lotNo, stale), { verificationEventId: 'Weigh it again' });
    const [open] = await tx.select({ id: goldLotUnfreezeRequests.id }).from(goldLotUnfreezeRequests)
      .where(and(eq(goldLotUnfreezeRequests.freezeId, freeze.id), isNull(goldLotUnfreezeRequests.decision)));
    if (open) throw new ConflictError(`An unfreeze of lot ${lot.lotNo} is already waiting for an MD.`);
    const c = v.referenceCorrection;
    if (c) {
      if (!unfreeze.allowReferenceCorrection) throw new ValidationError('The MDs do not allow correcting a lot\'s reference weight when unfreezing it.');
      if (!c.photoKeys.every((k) => isCustodyPhotoKey(lot.id, freeze.id, k))) {
        throw new ValidationError('Those photos do not belong to this lot\'s verification. Take them again.', { 'referenceCorrection.photoKeys': 'Take the photos again' });
      }
    }
    const [req] = await tx.insert(goldLotUnfreezeRequests).values({
      freezeId: freeze.id, proposedBy: actor.staffId, investigationNote: v.investigationNote, verificationEventId: e.id,
      proposedReferenceGrossMg: c?.grossGrams ?? null, proposedReferenceNetMg: c?.netGrams ?? null, proposedReferencePhotoKeys: c ? [...c.photoKeys] : null,
      referenceCorrectionReason: c?.reason ?? null,
    }).returning({ id: goldLotUnfreezeRequests.id });
    await createActionItem(tx, {
      kind: 'custody.unfreezeToDecide', assigneeRole: 'MD', entityType: 'gold_lot', entityId: lot.id, href: `/custody/freezes/${freeze.id}`,
      params: { lotNo: lot.lotNo }, dedupeKey: `custody.unfreezeToDecide:${req!.id}`,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.unfreeze_proposed', entityType: 'gold_lot', entityId: lot.id,
      after: {
        requestId: req!.id, freezeId: freeze.id, lotNo: lot.lotNo, verificationEventId: e.id,
        referenceCorrection: c ? { grossMg: c.grossGrams, netMg: c.netGrams, photoKeys: c.photoKeys } : null,
      },
      reason: v.investigationNote, ip: actor.ip,
    });
    return { requestId: req!.id, freezeId: freeze.id };
  });
}

/**
 * custody.unfreeze.confirm — a different person, an MD, decides once (decideUnfreezeInputSchema). APPROVE → the freeze is
 * lifted, gold_lots unfrozen and (if proposed) the REFERENCE_CORRECTION lot change written, in one transaction.
 */
export async function decideUnfreeze(db: DbOrTx, actor: Actor, input: unknown): Promise<UnfreezeDecisionResult> {
  assertCan(actor, 'custody.unfreeze.confirm');
  const v = parseInput(decideUnfreezeInputSchema, input);
  return db.transaction(async (tx) => {
    const unfreeze = await custodySetting(tx, 'custody.unfreeze');
    if (!unfreeze) throw settingNotSet('custody.unfreeze');
    const [peek] = await tx.select({ freezeId: goldLotUnfreezeRequests.freezeId }).from(goldLotUnfreezeRequests).where(eq(goldLotUnfreezeRequests.id, v.requestId));
    if (!peek) throw new NotFoundError('This unfreeze request was not found.');
    const { lot, freeze } = await lockFreeze(tx, peek.freezeId);
    const [req] = await tx.select().from(goldLotUnfreezeRequests).where(eq(goldLotUnfreezeRequests.id, v.requestId)).for('update');
    if (req!.decision) throw new ConflictError(`The unfreeze of lot ${lot.lotNo} was already decided.`);
    if (req!.proposedBy === actor.staffId) throw new ForbiddenError('A different person must confirm the unfreeze you proposed.');
    if (unfreeze.excludeInvolvedStaff && (await involvedStaff(tx, freeze)).has(actor.staffId)) {
      throw new ForbiddenError('You were part of the hand-over that froze this lot, so another MD must decide.');
    }
    const correction = req!.proposedReferenceGrossMg !== null;
    if (v.decision === 'APPROVE') {
      // R2: approve only what the proposal stood on; anything newer about the lot needs a new weighing and proposal.
      const stale = await staleVerification(tx, lot.id, req!.verificationEventId);
      if (stale) throw new ConflictError(`${staleMessage(lot.lotNo, stale)} Reject this request; the OH proposes again.`);
    }
    if (v.decision === 'APPROVE' && correction) {
      if (!unfreeze.allowReferenceCorrection) throw new ValidationError('The MDs no longer allow reference corrections: reject this request and ask the OH to propose again.');
      if ((v.note ?? '').length < 3) throw new ValidationError('Write why the reference weight is corrected (at least 3 characters).', { note: 'Write the reason' });
    }
    const now = new Date();
    await tx.update(goldLotUnfreezeRequests).set({ decidedBy: actor.staffId, decision: v.decision, decidedAt: now, decisionNote: v.note })
      .where(eq(goldLotUnfreezeRequests.id, req!.id));
    await completeActionItemsByDedupeKey(tx, `custody.unfreezeToDecide:${req!.id}`, actor.staffId);
    if (v.decision === 'APPROVE') {
      if (correction) {
        await tx.insert(goldLotChanges).values({
          lotId: lot.id, kind: 'REFERENCE_CORRECTION', referenceGrossBeforeMg: lot.referenceGrossMg, referenceGrossAfterMg: req!.proposedReferenceGrossMg,
          referenceNetBeforeMg: lot.referenceNetMg, referenceNetAfterMg: req!.proposedReferenceNetMg, referencePhotoKeysAfter: req!.proposedReferencePhotoKeys,
          unfreezeRequestId: req!.id, reason: req!.referenceCorrectionReason!, recordedBy: req!.proposedBy, confirmedBy: actor.staffId,
        });
      }
      await tx.update(goldLotFreezes).set({ unfrozenByRequestId: req!.id, unfrozenAt: now }).where(eq(goldLotFreezes.id, freeze.id));
      await tx.update(goldLots).set({
        frozen: false, frozenReason: null, frozenAt: null, frozenBy: null, version: sql`${goldLots.version} + 1`,
        ...(correction ? {
          referenceGrossMg: req!.proposedReferenceGrossMg!, referenceNetMg: req!.proposedReferenceNetMg!, referencePhotoKeys: req!.proposedReferencePhotoKeys!,
        } : {}),
      }).where(eq(goldLots.id, lot.id));
      for (const role of ['OH', 'MD']) await completeActionItemsByDedupeKey(tx, `custody.lotFrozen:${freeze.id}:${role}`, actor.staffId);
      // R2: the alerts raised on an already-frozen lot — track B's "not found in a surprise audit"
      // (custody.auditMissing:<item>:<role>) and a later staff flag (custody.lotFlagged:<flag>:<role>).
      const missing = await tx.select({ key: actionItems.dedupeKey }).from(actionItems).where(and(
        eq(actionItems.entityId, lot.id), isNull(actionItems.doneAt),
        sql`(${actionItems.dedupeKey} LIKE 'custody.auditMissing:%' OR ${actionItems.dedupeKey} LIKE 'custody.lotFlagged:%')`,
      ));
      for (const { key } of missing) if (key) await completeActionItemsByDedupeKey(tx, key, actor.staffId);
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: v.decision === 'APPROVE' ? 'custody.unfreeze_approved' : 'custody.unfreeze_rejected', entityType: 'gold_lot',
      entityId: lot.id,
      before: correction && v.decision === 'APPROVE' ? { referenceGrossMg: lot.referenceGrossMg, referenceNetMg: lot.referenceNetMg } : undefined,
      after: {
        requestId: req!.id, freezeId: freeze.id, lotNo: lot.lotNo, decision: v.decision,
        ...(correction && v.decision === 'APPROVE' ? { referenceGrossMg: req!.proposedReferenceGrossMg, referenceNetMg: req!.proposedReferenceNetMg } : {}),
      },
      reason: v.note, ip: actor.ip,
    });
    return { requestId: req!.id, decision: v.decision, unfrozen: v.decision === 'APPROVE', referenceCorrected: v.decision === 'APPROVE' && correction };
  });
}

/** The latest VERIFICATION_WEIGH of a lot made after a freeze (the proposal names it). */
export async function latestVerificationWeigh(db: DbOrTx, freeze: Pick<Freeze, 'lotId' | 'raisedAt'>) {
  const [e] = await db.select({ id: custodyEvents.id, at: custodyEvents.createdAt, weighedGrossMg: custodyEvents.weighedGrossMg, differenceMg: custodyEvents.differenceMg })
    .from(custodyEvents)
    .where(and(eq(custodyEvents.lotId, freeze.lotId), eq(custodyEvents.kind, 'VERIFICATION_WEIGH'), sql`${custodyEvents.createdAt} >= ${freeze.raisedAt}`))
    .orderBy(desc(custodyEvents.seq)).limit(1);
  return e ?? null;
}
