'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { NotFoundError, completeActionItem } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';
import { getDb } from '@/server/db';

/**
 * My actions → "Mark done". completeActionItem closes the item only when it reaches the signed-in person (their own
 * item, or one for their role — in their branch for branch roles) and records who closed it (done_by).
 */
export async function completeActionItemAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ idempotency: { form: fd, action: 'actionItems.complete' } }, async (user) => {
    const closed = await completeActionItem(getDb(), user.actor, str(fd, 'itemId'));
    if (!closed) throw new NotFoundError((await getTranslations('home'))('itemNotYours'));
    revalidatePath('/');
    return {};
  });
}
