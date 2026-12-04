'use server';
// Owner: 3b track C. Start the hand-back: Stage 4's RETURN_TO_CUSTOMER hand-over (keyed, I6). Lending may import only
// the custody kernel, so Stage 4's startHandover is registered here for startHandback (registerHandoverStarter).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { startHandover } from '@mmgc/custody';
import { registerHandoverStarter, reviewPhotoCheck, startHandback } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str, strs } from '@/server/action';

registerHandoverStarter(startHandover);

export async function startHandbackAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.handover.give', idempotency: { form: fd, action: 'handback.start' } }, async (u, db) => {
    const loanId = str(fd, 'loanId');
    const r = await startHandback(db, u.actor, { loanId, witnessStaffId: str(fd, 'witnessStaffId'), giverPhotoKeys: strs(fd, 'giverPhotoKeys'), photoReason: str(fd, 'photoReason') || null });
    revalidatePath(`/loans/${loanId}`);
    return { message: (await getTranslations('closing.handback'))('started', { ref: r.ref, witness: str(fd, 'witnessName') }) };
  });
}

/** Stage 10 · D: an OH clears or refuses a held photo check. */
export async function reviewPhotoCheckAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'photos.review', idempotency: { form: fd, action: 'handback.photoReview' } }, async (u, db) => {
    await reviewPhotoCheck(db, u.actor, { checkId: str(fd, 'checkId'), decision: str(fd, 'decision'), reason: str(fd, 'reason') });
    revalidatePath('/loans', 'layout'); return { message: (await getTranslations('ai.photos'))('reviewed') };
  });
}
