'use server';
// Owner: Stage 5 track B. Server actions: the takeover approval (per-line), lender payouts (prepare / check / cancel /
// lender confirmed / transfer failed) and MMGC bank accounts unavailable. I6: each keyed, one transaction.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import {
  approveBackdatedPayout, cancelLenderPayout, checkLenderPayout, decideTakeoverLines, prepareLenderPayout, recordLenderConfirmation, recordTransferFailure, requestOverpayApproval, setBankAccountUnavailable,
} from '@mmgc/takeovers';
import type { ActionState } from '@/lib/action-state';
import { withFundingShortfall } from '@/server/funding-shortfall';
import { gatedAction, int, str } from '@/server/action';

const opt = (fd: FormData, k: string) => (str(fd, k).trim() === '' ? null : str(fd, k).trim());
const msg = async (key: string) => ({ message: (await getTranslations('takeoverPayouts'))(`done.${key}`) });
const refresh = (takeoverId: string) => { revalidatePath(`/takeovers/${takeoverId}`); revalidatePath('/takeovers'); revalidatePath('/takeovers/money-at-risk'); };

export async function decideTakeoverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.view', idempotency: { form: fd, action: 'takeover.decide' } }, async (u, db) => {
    const lines = [...fd.keys()].filter((k) => k.startsWith('line:')).map((k) => ({ lenderLoanId: k.slice(5), approved: str(fd, k) === 'yes' }));
    const decision = str(fd, 'decision');
    await withFundingShortfall(() => decideTakeoverLines(db, u.actor, { requestId: str(fd, 'requestId'), expectedVersion: int(fd, 'expectedVersion'), decision, reason: opt(fd, 'reason'), lines }));
    revalidatePath('/approvals');
    return msg(`decided.${decision === 'APPROVE' || decision === 'RETURN' ? decision : 'REJECT'}`);
  });
}

export async function prepareLenderPayoutAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.pay.prepare', idempotency: { form: fd, action: 'takeover.payout.prepare' } }, async (u, db) => {
    let amountPaise: string;
    try { amountPaise = parseRupees(str(fd, 'amountRupees')).toString(); } catch { throw new ValidationError('Enter the amount in rupees, like 50500.', { amountRupees: 'Amount in rupees' }); }
    const mode = str(fd, 'mode');
    await prepareLenderPayout(db, u.actor, {
      lenderLoanId: str(fd, 'lenderLoanId'), mode, sourceAccountId: str(fd, 'sourceAccountId'), lenderAccountId: mode === 'CASH' ? null : opt(fd, 'lenderAccountId'),
      amountPaise, reference: mode === 'CASH' ? null : opt(fd, 'reference'), paidOn: opt(fd, 'paidOn'),
    });
    refresh(str(fd, 'takeoverId'));
    return msg('prepared');
  });
}

export async function overpayApprovalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.convert', idempotency: { form: fd, action: 'takeover.overpay.request' } }, async (u, db) => {
    let dayFigurePaise: string;
    try { dayFigurePaise = parseRupees(str(fd, 'dayFigureRupees')).toString(); } catch { throw new ValidationError('Enter the amount in rupees, like 50500.', { dayFigureRupees: 'Amount in rupees' }); }
    const r = await requestOverpayApproval(db, u.actor, { lenderLoanId: str(fd, 'lenderLoanId'), dayFigurePaise, reason: str(fd, 'reason') });
    refresh(str(fd, 'takeoverId'));
    return { message: (await getTranslations('takeoverPayouts'))('done.overpayRequested', { ref: r.ref }) };
  });
}

export async function approveBackdateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.approve.oh', idempotency: { form: fd, action: 'takeover.payout.backdate' } }, async (u, db) => {
    await approveBackdatedPayout(db, u.actor, { payoutId: str(fd, 'payoutId'), version: int(fd, 'version') });
    refresh(str(fd, 'takeoverId'));
    return msg('backdateApproved');
  });
}

export async function checkLenderPayoutAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.pay.check', idempotency: { form: fd, action: 'takeover.payout.check' } }, async (u, db) => {
    await checkLenderPayout(db, u.actor, { payoutId: str(fd, 'payoutId'), version: int(fd, 'version') });
    refresh(str(fd, 'takeoverId'));
    return msg('checked');
  });
}

export async function cancelLenderPayoutAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.view', idempotency: { form: fd, action: 'takeover.payout.cancel' } }, async (u, db) => {
    await cancelLenderPayout(db, u.actor, { payoutId: str(fd, 'payoutId'), version: int(fd, 'version'), reason: str(fd, 'reason') });
    refresh(str(fd, 'takeoverId'));
    return msg('cancelled');
  });
}

export async function lenderConfirmedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.pay.prepare', idempotency: { form: fd, action: 'takeover.lender.confirmed' } }, async (u, db) => {
    await recordLenderConfirmation(db, u.actor, { lenderLoanId: str(fd, 'lenderLoanId'), note: opt(fd, 'note') });
    refresh(str(fd, 'takeoverId'));
    return msg('confirmed');
  });
}

export async function transferFailedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'takeover.pay.check', idempotency: { form: fd, action: 'takeover.payout.failed' } }, async (u, db) => {
    await recordTransferFailure(db, u.actor, { payoutId: str(fd, 'payoutId'), reason: str(fd, 'reason') });
    refresh(str(fd, 'takeoverId'));
    return msg('failed');
  });
}

export async function bankAccountUnavailableAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'bankAccounts.setUnavailable', idempotency: { form: fd, action: 'ledger.account.unavailable' } }, async (u, db) => {
    const unavailable = str(fd, 'unavailable') === 'true';
    await setBankAccountUnavailable(db, u.actor, { accountId: str(fd, 'accountId'), unavailable, reason: opt(fd, 'reason') });
    revalidatePath('/accounts/bank-accounts');
    return msg(unavailable ? 'markedUnavailable' : 'markedAvailable');
  });
}
