'use server';
// Owner: 3a track D.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { BRANCH_CASH, attachPayoutProof, cancelPayout, checkPayout, ensurePayoutCashAccount, preparePayout } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';
import { getDb } from '@/server/db';

const PATH = '/accounts/payouts';

export async function preparePayoutAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payout.prepare', idempotency: { form: fd, action: 'payout.prepare' } }, async (u) => {
    const mode = str(fd, 'mode');
    const db = getDb();
    // The branch's cash account is created here, when the first cash payout is prepared (never on a page load).
    let sourceAccountId = str(fd, mode === 'CASH' ? 'sourceCash' : 'sourceBank');
    if (mode === 'CASH' && sourceAccountId === BRANCH_CASH) sourceAccountId = (await ensurePayoutCashAccount(db, u.actor, str(fd, 'requestId'))).id;
    await preparePayout(db, u.actor, {
      requestId: str(fd, 'requestId'),
      expectedVersion: str(fd, 'expectedVersion'),
      purpose: 'LOAN_DISBURSAL',
      mode,
      sourceAccountId,
      reference: str(fd, 'reference') || null,
      proofDocumentId: mode === 'CASH' ? null : str(fd, 'proofDocumentId') || null,
      beneficiaryKycSecretId: mode === 'BANK' ? str(fd, 'beneficiaryKycSecretId') || null : null,
      beneficiaryUpi: mode === 'UPI' ? str(fd, 'beneficiaryUpi') || null : null,
    });
    revalidatePath(PATH);
    revalidatePath('/');
    const ref = str(fd, 'ref');
    redirect(`${PATH}?prepared=${/^REQ[0-9]{6,}$/.test(ref) ? ref : '1'}`);
  });
}

export async function checkPayoutAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payout.check', idempotency: { form: fd, action: 'payout.check' } }, async (u) => {
    const booked = await checkPayout(getDb(), u.actor, { payoutId: str(fd, 'payoutId'), expectedVersion: str(fd, 'expectedVersion') });
    revalidatePath(PATH);
    revalidatePath('/');
    revalidatePath('/accounts/ledger');
    redirect(`${PATH}?booked=${encodeURIComponent(booked.subHead)}&lot=${encodeURIComponent(booked.lotNo)}`);
  });
}

export async function cancelPayoutAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payout.check', idempotency: { form: fd, action: 'payout.cancel' } }, async (u) => {
    await cancelPayout(getDb(), u.actor, { payoutId: str(fd, 'payoutId'), expectedVersion: str(fd, 'expectedVersion'), reason: str(fd, 'reason') });
    revalidatePath(PATH);
    revalidatePath('/');
    redirect(`${PATH}?cancelled=1`);
  });
}

export async function attachProofAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payout.prepare', idempotency: { form: fd, action: 'payout.attachProof' } }, async (u) => {
    await attachPayoutProof(getDb(), u.actor, {
      payoutId: str(fd, 'payoutId'), expectedVersion: str(fd, 'expectedVersion'), proofDocumentId: str(fd, 'proofDocumentId'),
    });
    revalidatePath(PATH);
    return { message: (await getTranslations('payout'))('proofAttached') };
  });
}
