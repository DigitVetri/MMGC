'use server';
// Stage 6 · E1: margin-call actions (the service checks every rule and role).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { approveMarginCallNotice, extendMarginCall, markMarginCallSent } from '@mmgc/collection';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const done = (id: string) => { revalidatePath(`/collection/margin-calls/${id}`); revalidatePath('/collection/margin-calls'); };

export async function approveMarginCallAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'marginCall.approve', idempotency: { form: fd, action: 'marginCall.approve' } }, async (u, db) => {
    const id = str(fd, 'id');
    const r = await approveMarginCallNotice(db, u.actor, { id });
    done(id);
    return { message: (await getTranslations('marginCalls.detail'))('approved', { deadline: r.deadline }) };
  });
}

export async function markMarginCallSentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'marginCall.send', idempotency: { form: fd, action: 'marginCall.send' } }, async (u, db) => {
    const id = str(fd, 'id');
    await markMarginCallSent(db, u.actor, { id });
    done(id);
    return { message: (await getTranslations('marginCalls.detail'))('markedSent') };
  });
}

export async function extendMarginCallAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'marginCall.extend', idempotency: { form: fd, action: 'marginCall.extend' } }, async (u, db) => {
    const id = str(fd, 'id');
    const r = await extendMarginCall(db, u.actor, { id, days: str(fd, 'days'), reason: str(fd, 'reason') });
    done(id);
    return { message: (await getTranslations('marginCalls.detail'))('extended', { deadline: r.deadline }) };
  });
}
