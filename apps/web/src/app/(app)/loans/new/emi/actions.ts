'use server';
// Owner: 3b track E. EMI loan request (submitEmiLoan) — I6: the request, the vehicle and the key commit in one transaction.
import { getTranslations } from 'next-intl/server';
import { submitEmiLoan } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, json } from '@/server/action';

export async function submitEmiLoanAction(_p: ActionState<{ requestId: string; ref: string }>, fd: FormData): Promise<ActionState<{ requestId: string; ref: string }>> {
  return gatedAction({ permission: 'emiLoan.request', idempotency: { form: fd, action: 'emiLoan.submit' } }, async (u, db) => {
    const r = await submitEmiLoan(db, u.actor, json(fd, 'input'));
    return { data: r, message: (await getTranslations('emi.book'))('submitted', { ref: r.ref }) };
  });
}
