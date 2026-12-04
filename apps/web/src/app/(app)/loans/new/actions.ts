'use server';
// Owner: 3a track F. Server actions of the gold-loan journey. Search text (a CID) arrives in the POST body only.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { parseRupees } from '@mmgc/domain';
import {
  cancelGoldLoanRequest, findJourneyCustomer, requestAppraisal, resubmitGoldLoanRequest, startAppraisal, submitGoldLoanRequest,
} from '@mmgc/lending';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { goldLoanRequestHref } from '@/lib/loan-links';
import { newLoanHref } from '@/lib/loan-links';
import { gatedAction, int, json, str } from '@/server/action';

/** Customer step: a CID → the journey continues with that customer (only the opaque id goes into the URL). */
export async function findCustomerAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.raise', idempotency: false }, async (u, db) => {
    const c = await findJourneyCustomer(db, u.actor, str(fd, 'cid'));
    redirect(newLoanHref(c.id));
  });
}

/** Appraisal step: Operations hands the customer to the appraisers (B's queue + `appraisal.waiting` action item). */
export async function requestAppraisalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.raise', idempotency: { form: fd, action: 'goldLoan.requestAppraisal' } }, async (u, db) => {
    await requestAppraisal(db, u.actor, { customerId: str(fd, 'customerId') });
    revalidatePath('/loans/new');
    return { message: (await getTranslations('goldLoan'))('appraisal.requested') };
  });
}

/**
 * B (integration): someone who may both raise and appraise (an OH) appraises the gold themselves from the journey —
 * startAppraisal({ fromJourney: true }) records them as the requester, so the "appraisal completed" hand-back reaches
 * them; then the appraisal workbench opens.
 */
export async function appraiseMyselfAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'appraisal.create', idempotency: { form: fd, action: 'goldLoan.appraiseMyself' } }, async (u, db) => {
    const { appraisalId } = await startAppraisal(db, u.actor, { customerId: str(fd, 'customerId'), fromJourney: true });
    revalidatePath('/loans/new');
    redirect(`/appraisals/${appraisalId}`);
  });
}

function paiseFrom(fd: FormData): string {
  try {
    return parseRupees(str(fd, 'amount')).toString();
  } catch (e) {
    throw new ValidationError((e as Error).message, { amountPaise: (e as Error).message });
  }
}

function choiceFrom(fd: FormData) {
  return {
    schemeId: str(fd, 'schemeId'),
    schemeVersion: int(fd, 'schemeVersion'),
    schemeChoiceReason: str(fd, 'schemeChoiceReason') || null,
    amountPaise: paiseFrom(fd),
    checklist: json(fd, 'checklist'),
    copilotReason: str(fd, 'copilotReason') || null,
  };
}

/** Review step: submit for approval. Returns the request id; the screen clears its draft and opens the status. */
export async function submitGoldLoanAction(_p: ActionState, fd: FormData): Promise<ActionState<{ requestId: string; ref: string }>> {
  return gatedAction({ permission: 'requests.raise', idempotency: { form: fd, action: 'goldLoan.submit' } }, async (u, db) => {
    const r = await submitGoldLoanRequest(db, u.actor, { appraisalId: str(fd, 'appraisalId'), ...choiceFrom(fd) });
    revalidatePath('/loans/new');
    // Integration: go to the request's status from the server. Revalidating re-renders the choice page (its appraisal is
    // now used), which unmounted the steps before the client could navigate. (A draft left behind is tied to the old
    // appraisal version, so it is never restored.)
    redirect(goldLoanRequestHref(r.requestId));
  });
}

/** A returned request goes back for approval with the corrected choice, on its own appraisal or another chosen one. */
export async function resubmitGoldLoanAction(_p: ActionState, fd: FormData): Promise<ActionState<{ requestId: string; ref: string }>> {
  return gatedAction({ permission: 'requests.raise', idempotency: { form: fd, action: 'goldLoan.resubmit' } }, async (u, db) => {
    const appraisalId = str(fd, 'appraisalId');
    const r = await resubmitGoldLoanRequest(db, u.actor, {
      requestId: str(fd, 'requestId'), expectedVersion: int(fd, 'expectedVersion'), ...choiceFrom(fd), ...(appraisalId ? { appraisalId } : {}),
    });
    revalidatePath('/loans/new');
    redirect(goldLoanRequestHref(r.requestId));
  });
}

export async function cancelGoldLoanAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.raise', idempotency: { form: fd, action: 'goldLoan.cancel' } }, async (u, db) => {
    await cancelGoldLoanRequest(db, u.actor, { requestId: str(fd, 'requestId'), expectedVersion: int(fd, 'expectedVersion'), reason: str(fd, 'reason') });
    revalidatePath('/loans/new');
    return { message: (await getTranslations('goldLoan'))('status.cancelled') };
  });
}
