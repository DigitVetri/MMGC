'use server';
// Owner: 3b track B. Renewal actions — I6: raising / resubmitting LOAN_RENEWAL, and carrying out an approved renewal
// (payment + old loan closed + new loan, one transaction), each commit together with its idempotency key.
import { getTranslations } from 'next-intl/server';
import { completeRenewal, requestRenewal, resubmitRenewal } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, str } from '@/server/action';

export async function sendRenewalAction(_p: ActionState<{ requestId: string; ref: string }>, fd: FormData): Promise<ActionState<{ requestId: string; ref: string }>> {
  return gatedAction({ permission: 'renewal.request', idempotency: { form: fd, action: 'renewal.request' } }, async (u, db) => {
    const t = await getTranslations('renewal.form');
    const [schemeId, version] = str(fd, 'scheme').split(':');
    const choice = {
      schemeId: schemeId ?? '', schemeVersion: Number(version), schemeChoiceReason: str(fd, 'schemeChoiceReason') || null,
      expectedRequiredPaymentPaise: str(fd, `payment:${str(fd, 'scheme')}`),
    };
    const requestId = str(fd, 'requestId');
    if (requestId) {
      const r = await resubmitRenewal(db, u.actor, { requestId, expectedVersion: int(fd, 'expectedVersion'), ...choice });
      return { data: r, message: t('resent', { ref: r.ref }) };
    }
    const r = await requestRenewal(db, u.actor, { loanId: str(fd, 'loanId'), ...choice });
    return { data: r, message: t('sent', { ref: r.ref }) };
  });
}

export async function completeRenewalAction(
  _p: ActionState<{ newLoanId: string; newSubHead: string }>, fd: FormData,
): Promise<ActionState<{ newLoanId: string; newSubHead: string }>> {
  return gatedAction({ permission: 'renewal.request', idempotency: { form: fd, action: 'renewal.complete' } }, async (u, db) => {
    const t = await getTranslations('renewal.counter');
    const expected = str(fd, 'expectedPaymentPaise');
    const mode = str(fd, 'mode');
    const payment = expected === '0' ? null : {
      mode: mode as 'CASH' | 'UPI' | 'BANK', reference: str(fd, 'reference') || null, proofDocumentId: null,
      receivingAccountId: mode === 'CASH' ? null : str(fd, 'receivingAccountId') || null,
    };
    const r = await completeRenewal(db, u.actor, { requestId: str(fd, 'requestId'), expectedPaymentPaise: expected, payment });
    return { data: { newLoanId: r.newLoanId, newSubHead: r.newSubHead }, message: t('done', { subHead: r.newSubHead }) };
  });
}
