'use server';
// Stage 10 · A: an MD resumes a paused document type.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { resumeAiType } from '@mmgc/kyc';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function resumeAiTypeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ai.resume', idempotency: { form: fd, action: 'ai.resume' } }, async (u, db) => {
    await resumeAiType(db, u.actor, { pauseId: str(fd, 'pauseId'), reason: str(fd, 'reason') });
    revalidatePath('/ai/usage'); return { message: (await getTranslations('ai.usage'))('resumedOk') };
  });
}
