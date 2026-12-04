'use server';
// Stage 8 · C: the daily close — prepare, blind count, witness, explain, sign, reopen.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { DENOMINATIONS } from '@mmgc/domain';
import { explainCloseDifference, prepareDayClose, recordCashCount, reopenDayClose, signDayClose, witnessCashCount } from '@mmgc/ledger';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const path = (fd: FormData) => `/accounts/close/${str(fd, 'closeId')}`;

export async function prepareCloseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'close.count', idempotency: { form: fd, action: 'close.prepare' } }, async (u, db) => {
    const c = await prepareDayClose(db, u.actor, { branchId: str(fd, 'branchId'), businessDate: str(fd, 'businessDate') });
    redirect(`/accounts/close/${c.id}`);
  });
}

export async function cashCountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'close.count', idempotency: { form: fd, action: 'close.count' } }, async (u, db) => {
    const denominations = Object.fromEntries(DENOMINATIONS.map((d) => [d.key, Number(str(fd, d.key) || '0')]));
    await recordCashCount(db, u.actor, { closeId: str(fd, 'closeId'), accountId: str(fd, 'accountId'), denominations });
    revalidatePath(path(fd));
    return { message: (await getTranslations('close'))('counted') };
  });
}

export async function witnessAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'close.count', idempotency: { form: fd, action: 'close.witness' } }, async (u, db) => {
    await witnessCashCount(db, u.actor, { countId: str(fd, 'countId') });
    revalidatePath(path(fd));
    return { message: (await getTranslations('close'))('witnessed') };
  });
}

export async function explainAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'close.view', idempotency: { form: fd, action: 'close.explain' } }, async (u, db) => {
    await explainCloseDifference(db, u.actor, { closeId: str(fd, 'closeId'), code: str(fd, 'code'), note: str(fd, 'note'), clearsBy: str(fd, 'clearsBy') || null });
    revalidatePath(path(fd));
    return { message: (await getTranslations('close'))('explained') };
  });
}

export async function signAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'close.sign', idempotency: { form: fd, action: 'close.sign' } }, async (u, db) => {
    const r = await signDayClose(db, u.actor, { closeId: str(fd, 'closeId') });
    revalidatePath(path(fd));
    return { message: (await getTranslations('close'))(r.status === 'LOCKED' ? 'locked' : 'accountsSigned') };
  });
}

export async function reopenAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'close.reopen', idempotency: { form: fd, action: 'close.reopen' } }, async (u, db) => {
    await reopenDayClose(db, u.actor, { closeId: str(fd, 'closeId'), reason: str(fd, 'reason') });
    revalidatePath(path(fd));
    return { message: (await getTranslations('close'))('reopened') };
  });
}
