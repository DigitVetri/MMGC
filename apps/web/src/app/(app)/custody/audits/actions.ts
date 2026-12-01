'use server';
// Owner: Stage 4 track B. Surprise audit steps — each keyed (I6): the business write and the key commit in one
// transaction through the body's db. Photos are already stored (/custody/photos) and only their keys come here.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cancelAudit, completeAudit, countersignAudit, markAuditLotMissing, markAuditLotMoved, startAudit, weighAuditLot } from '@mmgc/custody';
import { formatGrams } from '@mmgc/domain';
import type { ActionState } from '@/lib/action-state';
import { bool, gatedAction, str, strs } from '@/server/action';

const refresh = (auditId: string) => {
  revalidatePath('/custody/audits');
  revalidatePath(`/custody/audits/${auditId}`);
};
const signed = (d: number) => `${d < 0 ? '−' : d > 0 ? '+' : ''}${formatGrams(Math.abs(d))}`;

export async function startAuditAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.audit.run', idempotency: { form: fd, action: 'custody.audit.start' } }, async (u, db) => {
    const auditId = str(fd, 'auditId');
    await startAudit(db, u.actor, { auditId });
    refresh(auditId);
    return { message: (await getTranslations('audits'))('done.started') };
  });
}

export async function weighAuditLotAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.audit.run', idempotency: { form: fd, action: 'custody.audit.weigh' } }, async (u, db) => {
    const photoMismatch = bool(fd, 'photoMismatch');
    const r = await weighAuditLot(db, u.actor, {
      auditItemId: str(fd, 'auditItemId'), weighedGrossGrams: str(fd, 'weighedGrossGrams'), photoKeys: strs(fd, 'photoKeys'),
      photoMismatch, photoMismatchNote: photoMismatch ? str(fd, 'photoMismatchNote') : null,
    });
    refresh(str(fd, 'auditId'));
    const t = await getTranslations('audits');
    // The message follows this weighing: a difference freezes now (freezeId), or the lot was frozen before and stays so.
    const differs = !r.withinTolerance || photoMismatch;
    if (!differs) return { message: r.frozen ? t('done.matchedStillFrozen') : t('done.matched') };
    if (!r.freezeId) return { message: t('done.stillFrozen') };
    return { message: r.withinTolerance ? t('done.photoFrozen') : t('done.frozen', { diff: signed(r.differenceMg) }) };
  });
}

export async function markMissingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.audit.run', idempotency: { form: fd, action: 'custody.audit.missing' } }, async (u, db) => {
    const r = await markAuditLotMissing(db, u.actor, { auditItemId: str(fd, 'auditItemId'), note: str(fd, 'note') });
    refresh(str(fd, 'auditId'));
    return { message: (await getTranslations('audits'))(r.alreadyFrozen ? 'done.missingAlreadyFrozen' : 'done.missing') };
  });
}

/** A sampled lot whose custody record shows it outside the branch's counters and lockers (decision 1 Dec): MOVED. */
export async function markMovedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.audit.run', idempotency: { form: fd, action: 'custody.audit.moved' } }, async (u, db) => {
    await markAuditLotMoved(db, u.actor, { auditItemId: str(fd, 'auditItemId') });
    refresh(str(fd, 'auditId'));
    return { message: (await getTranslations('audits'))('done.moved') };
  });
}

/** The second person countersigns every lot and completes the audit (seed revealed) in one transaction. */
export async function countersignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.audit.countersign', idempotency: { form: fd, action: 'custody.audit.countersign' } }, async (u, db) => {
    const auditId = str(fd, 'auditId');
    await countersignAudit(db, u.actor, { auditId });
    await completeAudit(db, u.actor, { auditId });
    refresh(auditId);
    return { message: (await getTranslations('audits'))('done.completed') };
  });
}

export async function cancelAuditAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.audit.schedule', idempotency: { form: fd, action: 'custody.audit.cancel' } }, async (u, db) => {
    const auditId = str(fd, 'auditId');
    await cancelAudit(db, u.actor, { auditId, reason: str(fd, 'reason') });
    refresh(auditId);
    return { message: (await getTranslations('audits'))('done.cancelled') };
  });
}
