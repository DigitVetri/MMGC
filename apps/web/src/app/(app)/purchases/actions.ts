'use server';
// Owner: 3b track D. Gold-purchase actions. I6: every mutation is keyed (gatedAction + the form's idempotencyKey) and
// writes through the body's `db`; the consent form / slip PDFs are made from the outbox row after the commit
// (best effort, redoable — the worker's documents-generate job makes them otherwise).
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import {
  cancelPurchase, confirmConsent, findPurchaseCustomer, generatePurchaseDocument, getPurchase, purchaseDocumentJobId, startPurchase, submitPurchase,
} from '@mmgc/lending';
import { NotFoundError } from '@mmgc/platform';
import type { Db } from '@mmgc/db';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, str } from '@/server/action';

const purchaseHref = (id: string) => `/purchases/${encodeURIComponent(id)}`;

/** Customer step: the CID goes in the POST body; the answer is a redirect with the customer's id only. */
export async function findPurchaseCustomerAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'purchase.request', idempotency: false }, async (u, db) => {
    const c = await findPurchaseCustomer(db, u.actor, str(fd, 'cid'));
    redirect(`/purchases/new?customer=${encodeURIComponent(c.id)}`);
  });
}

/** Starts the purchase with today's figures; the consent form is made right after the commit (else by the worker). */
export async function startPurchaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'purchase.request', idempotency: { form: fd, action: 'purchase.start' } }, async (u, db, ctx) => {
    const source = str(fd, 'source');
    const input = source === 'LOAN_LOT'
      ? { source, customerId: str(fd, 'customerId'), loanId: str(fd, 'loanId') }
      : { source, customerId: str(fd, 'customerId'), appraisalId: str(fd, 'appraisalId') };
    const { purchaseId } = await startPurchase(db, u.actor, input);
    ctx.afterCommit({
      name: 'purchase.consentForm',
      run: async (pool) => {
        const jobId = await purchaseDocumentJobId(pool, purchaseId, 'PURCHASE_CONSENT');
        if (jobId) await generatePurchaseDocument(pool, jobId, u.actor);
      },
    });
    redirect(purchaseHref(purchaseId));
  });
}

/** Makes the consent form now when the after-commit run did not (a printer is waiting). Redoable; idempotent per job. */
export async function prepareConsentFormAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  // Not keyed: `db` is the pool here (no transaction is open), so storage runs before any lock.
  return gatedAction({ permission: 'purchase.request', idempotency: false }, async (u, db) => {
    const purchaseId = str(fd, 'purchaseId');
    if (!(await getPurchase(db, u.actor, purchaseId))) throw new NotFoundError((await getTranslations('purchase'))('errors.notFound'));
    const jobId = await purchaseDocumentJobId(db, purchaseId, 'PURCHASE_CONSENT');
    if (jobId) await generatePurchaseDocument(db as Db, jobId, u.actor);
    revalidatePath(purchaseHref(purchaseId));
    return { message: (await getTranslations('purchase'))('detail.formReady') };
  });
}

export async function confirmConsentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'purchase.request', idempotency: { form: fd, action: 'purchase.confirmConsent' } }, async (u, db) => {
    const purchaseId = str(fd, 'purchaseId');
    await confirmConsent(db, u.actor, { purchaseId, expectedVersion: int(fd, 'expectedVersion') });
    revalidatePath(purchaseHref(purchaseId));
    return { message: (await getTranslations('purchase'))('consent.confirmed') };
  });
}

export async function submitPurchaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'purchase.request', idempotency: { form: fd, action: 'purchase.submit' } }, async (u, db) => {
    const purchaseId = str(fd, 'purchaseId');
    const r = await submitPurchase(db, u.actor, { purchaseId, expectedVersion: int(fd, 'expectedVersion') });
    revalidatePath(purchaseHref(purchaseId));
    return { message: (await getTranslations('purchase'))('submit.sent', { ref: r.ref }) };
  });
}

export async function cancelPurchaseAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'purchase.request', idempotency: { form: fd, action: 'purchase.cancel' } }, async (u, db) => {
    const purchaseId = str(fd, 'purchaseId');
    await cancelPurchase(db, u.actor, { purchaseId, expectedVersion: int(fd, 'expectedVersion'), reason: str(fd, 'reason') });
    revalidatePath(purchaseHref(purchaseId));
    return { message: (await getTranslations('purchase'))('cancel.done') };
  });
}
