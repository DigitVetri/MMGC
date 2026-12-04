'use server';
// Stage 10 · B: Compliance clears a customer's document mismatches with a reason.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { clearDocumentMismatches } from '@mmgc/kyc';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function clearMismatchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'documents.verify', idempotency: { form: fd, action: 'documents.mismatchClear' } }, async (u, db) => {
    await clearDocumentMismatches(db, u.actor, str(fd, 'customerId'), str(fd, 'reason'));
    revalidatePath('/compliance/mismatches'); return { message: (await getTranslations('ai.checks'))('cleared') };
  });
}
