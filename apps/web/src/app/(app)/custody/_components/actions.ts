'use server';
// Owner: Stage 4 track A. The custody screens' server actions. Every mutating action is I6-keyed (gatedAction with the
// form's idempotencyKey): the service runs inside the transaction the key commits in, using the body's `db`; photos are
// already stored (POST /custody/photos) and only their keys arrive here. The device id is the session's
// (actor.deviceId) — never a form value. No customer data in any redirect URL (ids only).
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  cancelHandover, decideUnfreeze, designateVerification, findLots, flagLot, proposeUnfreeze, receiveHandover, startHandover, weighForVerification,
  type FoundLot,
} from '@mmgc/custody';
import { isUuid } from '@mmgc/domain';
import type { ActionState } from '@/lib/action-state';
import { bool, gatedAction, json, str, strs } from '@/server/action';

const id = (fd: FormData, k: string) => {
  const v = str(fd, k);
  return isUuid(v) ? v : '';
};
const refresh = (...paths: string[]) => {
  for (const p of ['/custody', '/', ...paths]) revalidatePath(p);
};
const orNull = (v: string) => (v === '' ? null : v);

export async function startHandoverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.handover.give', idempotency: { form: fd, action: 'custody.handover.start' } }, async (u, db) => {
    const toKind = str(fd, 'toKind');
    const r = await startHandover(db, u.actor, {
      lotId: str(fd, 'lotId'),
      purpose: str(fd, 'purpose'),
      to: {
        kind: toKind,
        locationId: toKind === 'LOCATION' ? orNull(str(fd, 'locationId')) : null,
        staffId: orNull(str(fd, 'staffId')),
        role: toKind === 'LOCATION' ? orNull(str(fd, 'role')) : null,
      },
      giverPhotoKeys: strs(fd, 'giverPhotoKeys'),
      geo: json(fd, 'geo'),
    });
    refresh(`/custody/lots/${id(fd, 'lotId')}`);
    redirect(`/custody/handovers/${r.handoverId}?started=1`);
  });
}

export async function receiveHandoverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.handover.receive', idempotency: { form: fd, action: 'custody.handover.receive' } }, async (u, db) => {
    const mismatch = bool(fd, 'photoMismatch');
    const r = await receiveHandover(db, u.actor, {
      handoverId: str(fd, 'handoverId'),
      weighedGrossGrams: str(fd, 'weighedGrossGrams'),
      photoKeys: strs(fd, 'photoKeys'),
      photoMismatch: mismatch,
      photoMismatchNote: mismatch ? str(fd, 'photoMismatchNote') : null,
      geo: json(fd, 'geo'),
    });
    refresh(`/custody/lots/${id(fd, 'lotId')}`);
    redirect(`/custody/handovers/${r.handoverId}?received=1`);
  });
}

export async function cancelHandoverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.handover.give', idempotency: { form: fd, action: 'custody.handover.cancel' } }, async (u, db) => {
    const r = await cancelHandover(db, u.actor, { handoverId: str(fd, 'handoverId'), reason: str(fd, 'reason') });
    refresh(`/custody/lots/${id(fd, 'lotId')}`);
    redirect(`/custody/handovers/${r.handoverId}?cancelled=1`);
  });
}

export async function flagLotAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.freeze.flag', idempotency: { form: fd, action: 'custody.lot.flag' } }, async (u, db) => {
    const lotId = str(fd, 'lotId');
    await flagLot(db, u.actor, { lotId, note: str(fd, 'note'), photoKeys: strs(fd, 'photoKeys') });
    refresh(`/custody/lots/${id(fd, 'lotId')}`);
    redirect(`/custody/lots/${id(fd, 'lotId')}?flagged=1`);
  });
}

export async function designateVerificationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.verify', idempotency: { form: fd, action: 'custody.verification.designate' } }, async (u, db) => {
    const r = await designateVerification(db, u.actor, { freezeId: str(fd, 'freezeId') });
    refresh(`/custody/freezes/${r.freezeId}`);
    redirect(`/custody/freezes/${r.freezeId}?designated=1`);
  });
}

export async function weighForVerificationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.verify', idempotency: { form: fd, action: 'custody.verification.weigh' } }, async (u, db) => {
    const freezeId = str(fd, 'freezeId');
    await weighForVerification(db, u.actor, {
      freezeId, weighedGrossGrams: str(fd, 'weighedGrossGrams'), photoKeys: strs(fd, 'photoKeys'), geo: { status: 'NOT_REQUIRED' },
    });
    refresh(`/custody/freezes/${id(fd, 'freezeId')}`);
    redirect(`/custody/freezes/${id(fd, 'freezeId')}?weighed=1`);
  });
}

export async function proposeUnfreezeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.unfreeze.propose', idempotency: { form: fd, action: 'custody.unfreeze.propose' } }, async (u, db) => {
    const correct = bool(fd, 'correct');
    const r = await proposeUnfreeze(db, u.actor, {
      freezeId: str(fd, 'freezeId'),
      investigationNote: str(fd, 'investigationNote'),
      verificationEventId: str(fd, 'verificationEventId'),
      referenceCorrection: correct
        ? { grossGrams: str(fd, 'correctGross'), netGrams: str(fd, 'correctNet'), photoKeys: strs(fd, 'correctPhotoKeys'), reason: str(fd, 'correctReason') }
        : null,
    });
    refresh(`/custody/freezes/${r.freezeId}`);
    redirect(`/custody/freezes/${r.freezeId}?proposed=1`);
  });
}

export async function decideUnfreezeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.unfreeze.confirm', idempotency: { form: fd, action: 'custody.unfreeze.decide' } }, async (u, db) => {
    const r = await decideUnfreeze(db, u.actor, { requestId: str(fd, 'requestId'), decision: str(fd, 'decision'), note: orNull(str(fd, 'note')) });
    refresh(`/custody/freezes/${id(fd, 'freezeId')}`, '/custody/lots');
    redirect(`/custody/freezes/${id(fd, 'freezeId')}?${r.decision === 'APPROVE' ? 'approved' : 'rejected'}=1`);
  });
}

/** The lot search (POST body — the text never reaches a URL). Read-only: no idempotency storage. */
export async function findLotsAction(_p: ActionState<FoundLot[]>, fd: FormData): Promise<ActionState<FoundLot[]>> {
  return gatedAction<FoundLot[]>({ permission: 'custody.view', idempotency: false }, async (u, db) => ({
    data: await findLots(db, u.actor, { query: str(fd, 'query') }),
  }));
}
