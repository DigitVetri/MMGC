'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { goldLoanRequestDataSchema } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import { cancelGoldLoanRequest, closeGoldLoanRequest, closePurchaseRequest, resubmitGoldLoanRequest } from '@mmgc/lending';
import { cancelRequest, closeRequest, decideStep, getRequest, reassignRequest, requestTypeEntry, resubmitRequest } from '@mmgc/workflow';
import type { ActionState } from '@/lib/action-state';
import { withFundingShortfall } from '@/server/funding-shortfall';
import { gatedAction, int, str } from '@/server/action';

const opt = (fd: FormData, k: string) => str(fd, k).trim() || null;

/** Approve / send back / reject the current step (the clicked button carries `decision`). */
export async function decideAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.view', idempotency: { form: fd, action: 'requests.decide' } }, async (user, db) => {
    const t = await getTranslations('workflow.decide');
    const decision = str(fd, 'decision');
    const req = await getRequest(db, user.actor, str(fd, 'requestId'));
    if (req.type === 'TAKEOVER' || req.type === 'TAKEOVER_FUNDING') throw new ValidationError('Decide a takeover in its summary: each lender loan is approved or rejected there.');
    await withFundingShortfall(() => decideStep(db, user.actor, { requestId: str(fd, 'requestId'), expectedVersion: int(fd, 'expectedVersion'), decision, reason: opt(fd, 'reason') }));
    revalidatePath('/approvals');
    return { message: decision === 'APPROVE' || decision === 'RETURN' || decision === 'REJECT' ? t(`done.${decision}`) : undefined };
  });
}

export async function reassignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.approve.oh', idempotency: { form: fd, action: 'requests.reassign' } }, async (user, db) => {
    const t = await getTranslations('workflow.reassign');
    await reassignRequest(db, user.actor, {
      requestId: str(fd, 'requestId'), expectedVersion: int(fd, 'expectedVersion'), toStaffId: opt(fd, 'toStaffId'), toRole: opt(fd, 'toRole'),
      reason: str(fd, 'reason'),
    });
    revalidatePath('/approvals');
    return { message: t('done') };
  });
}

/**
 * The raiser cancels. A gold-loan request goes through the journey's cancel (final review I1): the request is cancelled
 * and its appraisal freed in ONE transaction, whichever screen is used (one way per case).
 */
export async function cancelAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.raise', idempotency: { form: fd, action: 'requests.cancel' } }, async (user, db) => {
    const t = await getTranslations('workflow.cancel');
    const input = { requestId: str(fd, 'requestId'), expectedVersion: int(fd, 'expectedVersion'), reason: str(fd, 'reason') };
    const r = await getRequest(db, user.actor, input.requestId);
    if (r.type === 'GOLD_LOAN') await cancelGoldLoanRequest(db, user.actor, input);
    else await cancelRequest(db, user.actor, input);
    revalidatePath('/approvals');
    return { message: t('done') };
  });
}

/**
 * Product owner, 30 Nov (Q1): an OH or MD who did not raise it closes an approved request before its payout. A gold
 * loan goes through closeGoldLoanRequest, so its appraisal is freed in the same transaction; a gold purchase through
 * closePurchaseRequest, so the purchase is cancelled with it.
 */
export async function closeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.close', idempotency: { form: fd, action: 'requests.close' } }, async (user, db) => {
    const t = await getTranslations('workflow.close');
    const input = { requestId: str(fd, 'requestId'), expectedVersion: int(fd, 'expectedVersion'), reason: str(fd, 'reason') };
    const r = await getRequest(db, user.actor, input.requestId);
    if (r.type === 'GOLD_LOAN') await closeGoldLoanRequest(db, user.actor, input);
    // Final review m-D4: a gold purchase is cancelled (its appraisal freed) with its request.
    else if (r.type === 'GOLD_PURCHASE') await closePurchaseRequest(db, user.actor, input);
    else await closeRequest(db, user.actor, input);
    revalidatePath('/approvals');
    return { message: t('done') };
  });
}

/** Sends a returned request again as it is (changes to the loan itself go through the journey). */
export async function resubmitAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  // requests.view here; the service checks the type's own raise permission (registry — 3b types have their own).
  return gatedAction({ permission: 'requests.view', idempotency: { form: fd, action: 'requests.resubmit' } }, async (user, db) => {
    const t = await getTranslations('workflow.resubmit');
    const requestId = str(fd, 'requestId');
    const expectedVersion = int(fd, 'expectedVersion');
    const r = await getRequest(db, user.actor, requestId);
    if (r.type === 'GOLD_LOAN') {
      // Integration: a gold-loan request goes through the journey's resubmit, so every submit-time check runs again
      // (gold rate age and approval, latest scheme version, eligibility, checklist, the flagged-customer policy).
      const d = goldLoanRequestDataSchema.parse(r.data);
      await resubmitGoldLoanRequest(db, user.actor, {
        requestId, expectedVersion, schemeId: d.schemeId, schemeVersion: d.schemeVersion, schemeChoiceReason: d.schemeChoiceReason,
        amountPaise: d.amountPaise, checklist: d.checklist,
      });
    } else if (requestTypeEntry(r.type).resubmit === 'OWN_SERVICE') {
      // Stage 3b: a type with its own screen re-runs its checks there (eligibility, quotes, rates).
      throw new ValidationError(t('ownScreen'));
    } else {
      await resubmitRequest(db, user.actor, { requestId, expectedVersion });
    }
    revalidatePath('/approvals');
    return { message: t('done') };
  });
}
