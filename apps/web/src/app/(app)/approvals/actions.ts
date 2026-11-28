'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { cancelRequest, decideStep, reassignRequest, resubmitRequest } from '@mmgc/workflow';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, str } from '@/server/action';
import { getDb } from '@/server/db';

const opt = (fd: FormData, k: string) => str(fd, k).trim() || null;

/** Approve / send back / reject the current step (the clicked button carries `decision`). */
export async function decideAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.view', idempotency: { form: fd, action: 'requests.decide' } }, async (user) => {
    const t = await getTranslations('workflow.decide');
    const decision = str(fd, 'decision');
    await decideStep(getDb(), user.actor, { requestId: str(fd, 'requestId'), expectedVersion: int(fd, 'expectedVersion'), decision, reason: opt(fd, 'reason') });
    revalidatePath('/approvals');
    return { message: decision === 'APPROVE' || decision === 'RETURN' || decision === 'REJECT' ? t(`done.${decision}`) : undefined };
  });
}

export async function reassignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.approve.oh', idempotency: { form: fd, action: 'requests.reassign' } }, async (user) => {
    const t = await getTranslations('workflow.reassign');
    await reassignRequest(getDb(), user.actor, {
      requestId: str(fd, 'requestId'), expectedVersion: int(fd, 'expectedVersion'), toStaffId: opt(fd, 'toStaffId'), toRole: opt(fd, 'toRole'),
      reason: str(fd, 'reason'),
    });
    revalidatePath('/approvals');
    return { message: t('done') };
  });
}

export async function cancelAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.raise', idempotency: { form: fd, action: 'requests.cancel' } }, async (user) => {
    const t = await getTranslations('workflow.cancel');
    await cancelRequest(getDb(), user.actor, { requestId: str(fd, 'requestId'), expectedVersion: int(fd, 'expectedVersion'), reason: str(fd, 'reason') });
    revalidatePath('/approvals');
    return { message: t('done') };
  });
}

/** Sends a returned request again as it is (changes to the loan itself go through the journey). */
export async function resubmitAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.raise', idempotency: { form: fd, action: 'requests.resubmit' } }, async (user) => {
    const t = await getTranslations('workflow.resubmit');
    await resubmitRequest(getDb(), user.actor, { requestId: str(fd, 'requestId'), expectedVersion: int(fd, 'expectedVersion') });
    revalidatePath('/approvals');
    return { message: t('done') };
  });
}
