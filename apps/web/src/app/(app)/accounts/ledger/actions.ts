'use server';
// Owner: 3a track D.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { addBankAccount, decideReversal, postPendingOpeningBalances, requestReversal } from '@mmgc/ledger';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';
import { getDb } from '@/server/db';

const PATH = '/accounts/ledger';

export async function requestReversalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ledger.view', idempotency: { form: fd, action: 'ledger.requestReversal' } }, async (u) => {
    await requestReversal(getDb(), u.actor, { transactionId: str(fd, 'transactionId'), reason: str(fd, 'reason') });
    revalidatePath(PATH);
    revalidatePath('/');
    return { message: (await getTranslations('ledger'))('reversalRequested') };
  });
}

export async function decideReversalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'requests.approve.md', idempotency: { form: fd, action: 'ledger.decideReversal' } }, async (u) => {
    const decision = str(fd, 'decision');
    await decideReversal(getDb(), u.actor, { transactionId: str(fd, 'transactionId'), decision, note: str(fd, 'note') || undefined });
    revalidatePath(PATH);
    revalidatePath('/');
    const t = await getTranslations('ledger');
    return { message: decision === 'APPROVE' ? t('reversalApproved') : t('reversalRejected') };
  });
}

export async function addBankAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'settings.manage', idempotency: { form: fd, action: 'ledger.addBankAccount' } }, async (u) => {
    await addBankAccount(getDb(), u.actor, { name: str(fd, 'name'), bankName: str(fd, 'bankName'), last4: str(fd, 'last4') });
    revalidatePath(PATH);
    return { message: (await getTranslations('ledger'))('bankAdded') };
  });
}

export async function postOpeningBalancesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'import.commit', idempotency: { form: fd, action: 'ledger.openingBalances' } }, async (u) => {
    const r = await postPendingOpeningBalances(getDb(), u.actor);
    revalidatePath(PATH);
    return { message: (await getTranslations('ledger'))('openingDone', r) };
  });
}
