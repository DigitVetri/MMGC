'use server';
// Owner: 3b track C. Close a loan at the counter: one keyed action (I6) — the payment of exactly today's quote (A) and
// the closure (C) commit with the idempotency key in the body's transaction; a double tap returns the first result.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { closeLoan } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function closeLoanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'closing.request', idempotency: { form: fd, action: 'closing.close' } }, async (u, db) => {
    const loanId = str(fd, 'loanId');
    const mode = str(fd, 'mode');
    const reference = str(fd, 'reference').trim();
    await closeLoan(db, u.actor, {
      loanId, expectedTotalPaise: str(fd, 'expectedTotalPaise'), mode, reference: mode === 'CASH' || reference === '' ? null : reference,
      receivingAccountId: mode === 'CASH' ? null : str(fd, 'receivingAccountId') || null,
      proofDocumentId: mode === 'CASH' ? null : str(fd, 'proofDocumentId') || null,
    });
    revalidatePath(`/loans/${loanId}`);
    return { message: (await getTranslations('closing.done'))('closed', { subHead: str(fd, 'subHead') }) };
  });
}
