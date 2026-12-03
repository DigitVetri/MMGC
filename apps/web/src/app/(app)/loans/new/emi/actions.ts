'use server';
// Owner: 3b track E. EMI loan request (submitEmiLoan) — I6: the request, the vehicle and the key commit in one transaction.
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { findJourneyCustomer, submitEmiLoan } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, json, str } from '@/server/action';

/** Final review P-M8: the CID goes in the POST body; the answer is a redirect that carries only the customer's id. */
export async function findEmiCustomerAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'emiLoan.request', idempotency: false }, async (u, db) => {
    const c = await findJourneyCustomer(db, u.actor, str(fd, 'cid'));
    redirect(`/loans/new/emi?customer=${encodeURIComponent(c.id)}`);
  });
}

export async function submitEmiLoanAction(_p: ActionState<{ requestId: string; ref: string }>, fd: FormData): Promise<ActionState<{ requestId: string; ref: string }>> {
  return gatedAction({ permission: 'emiLoan.request', idempotency: { form: fd, action: 'emiLoan.submit' } }, async (u, db) => {
    const r = await submitEmiLoan(db, u.actor, json(fd, 'input'));
    return { data: r, message: (await getTranslations('emi.book'))('submitted', { ref: r.ref }) };
  });
}
