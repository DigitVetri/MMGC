'use server';
// Owner: 3a track D.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import {
  BRANCH_CASH, attachPayoutProof, cancelPayout, checkPayout, ensurePayoutCashAccount, generateLoanDocuments, preparePayout,
} from '@mmgc/lending';
import { eq, requests } from '@mmgc/db';
import { requestTypeEntry } from '@mmgc/workflow';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str, strs } from '@/server/action';

const PATH = '/accounts/payouts';

export async function preparePayoutAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payout.prepare', idempotency: { form: fd, action: 'payout.prepare' } }, async (u, db) => {
    const mode = str(fd, 'mode');
    // The branch's cash account is created here, when the first cash payout is prepared (never on a page load).
    let sourceAccountId = str(fd, mode === 'CASH' ? 'sourceCash' : 'sourceBank');
    if (mode === 'CASH' && sourceAccountId === BRANCH_CASH) sourceAccountId = (await ensurePayoutCashAccount(db, u.actor, str(fd, 'requestId'))).id;
    // The purpose is the request type's (registry): LOAN_DISBURSAL, TOPUP, GOLD_PURCHASE or REFUND (Stage 3b).
    const [request] = await db.select({ type: requests.type }).from(requests).where(eq(requests.id, str(fd, 'requestId')));
    await preparePayout(db, u.actor, {
      requestId: str(fd, 'requestId'),
      expectedVersion: str(fd, 'expectedVersion'),
      purpose: (request && requestTypeEntry(request.type).payoutPurpose) ?? 'LOAN_DISBURSAL',
      mode,
      sourceAccountId,
      reference: str(fd, 'reference') || null,
      proofDocumentId: mode === 'CASH' ? null : str(fd, 'proofDocumentId') || null,
      beneficiaryKycSecretId: mode === 'BANK' ? str(fd, 'beneficiaryKycSecretId') || null : null,
      beneficiaryUpiSecretId: mode === 'UPI' ? str(fd, 'beneficiaryUpiSecretId') || null : null,
    });
    revalidatePath(PATH);
    revalidatePath('/');
    const ref = str(fd, 'ref');
    redirect(`${PATH}?prepared=${/^REQ[0-9]{6,}$/.test(ref) ? ref : '1'}`);
  });
}

export async function checkPayoutAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payout.check', idempotency: { form: fd, action: 'payout.check' } }, async (u, db, ctx) => {
    const lotPhotos = strs(fd, 'referencePhotoKeys');
    const done = await checkPayout(db, u.actor, {
      payoutId: str(fd, 'payoutId'), expectedVersion: str(fd, 'expectedVersion'), ...(lotPhotos.length ? { referencePhotoKeys: lotPhotos } : {}),
    });
    // Stage 3b: a payout completes per its purpose (dispatcher); this screen's after-commit PDFs and message are the
    // gold loan's — the 3b kinds go to their own outbox (document_jobs) and the plain "paid" message.
    if (done.kind !== 'GOLD_LOAN_BOOKED') {
      revalidatePath(PATH);
      revalidatePath('/');
      revalidatePath('/accounts/ledger');
      redirect(`${PATH}?paid=1`);
    }
    const booked = done;
    // D-7 / E: the PDFs right after the commit, so the checker sees them at once. Optional here: the booking wrote the
    // loan's outbox row, and the worker's loan-documents job generates (and retries) whatever this run does not.
    ctx.afterCommit({ name: 'loan.documents', run: async (pool) => { await generateLoanDocuments(pool, u.actor, booked.loanId); } });
    revalidatePath(PATH);
    revalidatePath('/');
    revalidatePath('/accounts/ledger');
    redirect(`${PATH}?booked=${encodeURIComponent(booked.subHead)}&lot=${encodeURIComponent(booked.lotNo)}`);
  });
}

export async function cancelPayoutAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payout.check', idempotency: { form: fd, action: 'payout.cancel' } }, async (u, db) => {
    await cancelPayout(db, u.actor, { payoutId: str(fd, 'payoutId'), expectedVersion: str(fd, 'expectedVersion'), reason: str(fd, 'reason') });
    revalidatePath(PATH);
    revalidatePath('/');
    redirect(`${PATH}?cancelled=1`);
  });
}

export async function attachProofAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payout.prepare', idempotency: { form: fd, action: 'payout.attachProof' } }, async (u, db) => {
    await attachPayoutProof(db, u.actor, {
      payoutId: str(fd, 'payoutId'), expectedVersion: str(fd, 'expectedVersion'), proofDocumentId: str(fd, 'proofDocumentId'),
    });
    revalidatePath(PATH);
    return { message: (await getTranslations('payout'))('proofAttached') };
  });
}
