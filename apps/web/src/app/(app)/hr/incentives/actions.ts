'use server';
// Stage 9 · E: prepare a month's incentive list; the OH reviews, an MD approves; either changes an amount with a reason.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { advanceIncentiveList, changeIncentiveAmount, prepareIncentiveList } from '@mmgc/hrms';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const msg = async (k: string, v?: Record<string, string>) => (await getTranslations('hr.incentives'))(k, v);

export async function prepareIncentivesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'incentives.prepare', idempotency: { form: fd, action: 'incentives.prepare' } }, async (u, db) => {
    const r = await prepareIncentiveList(db, u.actor, str(fd, 'month'));
    revalidatePath('/hr/incentives'); return { message: await msg('prepared', { n: String(r.people) }) };
  });
}
export async function advanceIncentivesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const step = str(fd, 'step') === 'approve' ? 'approve' : 'review';
  return gatedAction({ permission: step === 'approve' ? 'incentives.approve' : 'incentives.review', idempotency: { form: fd, action: `incentives.${step}` } }, async (u, db) => {
    await advanceIncentiveList(db, u.actor, { listId: str(fd, 'listId'), step });
    revalidatePath('/hr/incentives'); return { message: await msg(step === 'approve' ? 'approved' : 'reviewed') };
  });
}
export async function changeIncentiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'incentives.view', idempotency: { form: fd, action: 'incentives.change' } }, async (u, db) => {
    await changeIncentiveAmount(db, u.actor, { lineId: str(fd, 'lineId'), rupees: str(fd, 'rupees'), reason: str(fd, 'reason') });
    revalidatePath('/hr/incentives'); return { message: await msg('changed') };
  });
}
