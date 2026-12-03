'use server';
// Owner: Stage 6 track A. "Revalue now": an OH or MD revalues every live gold loan at once (pending rate approvals too).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { revalueNow } from '@mmgc/collection';
import type { ActionState } from '@/lib/action-state';
import { gatedAction } from '@/server/action';

export async function revalueNowAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'risk.revalue', idempotency: { form: fd, action: 'risk.revalue' } }, async (u, db) => {
    const r = await revalueNow(db, u.actor, null);
    revalidatePath('/risk/bands');
    revalidatePath('/dashboard');
    const t = await getTranslations('risk.revalue');
    return { message: r.waitingForSettings ? t('waiting') : t('done', { written: r.written, skipped: r.skipped, unknown: r.owedUnknown }) };
  });
}
