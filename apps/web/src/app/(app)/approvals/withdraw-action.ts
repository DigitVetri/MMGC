'use server';
// Final review P-I3: withdraw an approval that can no longer be carried out (lending withdrawApprovedRequest: the raiser
// or someone who may carry it out; reason required; audited). Keyed like every mutation.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { withdrawApprovedRequest } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

/** The page to refresh after the withdrawal: only an in-app path of plain segments (never a URL from elsewhere). */
const safePath = (p: string) => (/^\/[A-Za-z0-9/_-]{0,200}$/.test(p) && !p.startsWith('//') ? p : null);

export async function withdrawApprovalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.view', idempotency: { form: fd, action: 'requests.withdrawApproval' } }, async (u, db) => {
    const r = await withdrawApprovedRequest(db, u.actor, { requestId: str(fd, 'requestId'), reason: str(fd, 'reason') });
    const path = safePath(str(fd, 'back'));
    if (path) revalidatePath(path);
    return { message: (await getTranslations('workflow.withdraw'))('done', { ref: r.ref }) };
  });
}
