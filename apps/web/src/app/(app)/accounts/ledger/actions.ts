'use server';
// Owner: 3a track D.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { addBankAccount, decideReversal, requestOpeningBalancesRun, requestReversal } from '@mmgc/ledger';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

const PATH = '/accounts/ledger';

export async function requestReversalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ledger.reverse.request', idempotency: { form: fd, action: 'ledger.requestReversal' } }, async (u, db) => {
    await requestReversal(db, u.actor, { transactionId: str(fd, 'transactionId'), reason: str(fd, 'reason') });
    revalidatePath(PATH);
    revalidatePath('/');
    return { message: (await getTranslations('ledger'))('reversalRequested') };
  });
}

export async function decideReversalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ledger.reverse.approve', idempotency: { form: fd, action: 'ledger.decideReversal' } }, async (u, db) => {
    const decision = str(fd, 'decision');
    await decideReversal(db, u.actor, { transactionId: str(fd, 'transactionId'), decision, note: str(fd, 'note') || undefined });
    revalidatePath(PATH);
    revalidatePath('/');
    const t = await getTranslations('ledger');
    return { message: decision === 'APPROVE' ? t('reversalApproved') : t('reversalRejected') };
  });
}

export async function addBankAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ledger.accounts.manage', idempotency: { form: fd, action: 'ledger.addBankAccount' } }, async (u, db) => {
    await addBankAccount(db, u.actor, { name: str(fd, 'name'), bankName: str(fd, 'bankName'), last4: str(fd, 'last4') });
    revalidatePath(PATH);
    return { message: (await getTranslations('ledger'))('bankAdded') };
  });
}

/**
 * I-3: queues a "Post opening balances" run (requestOpeningBalancesRun: one row + the audit of who started it — short,
 * so it is fine in the keyed transaction). The worker job posts each loan in its own transaction; the page shows progress.
 * A double-click replays the key; a click while a run is open returns that run.
 */
export async function postOpeningBalancesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'ledger.openingBalances.post', idempotency: { form: fd, action: 'ledger.openingBalances' } }, async (u, db) => {
    const r = await requestOpeningBalancesRun(db, u.actor);
    revalidatePath(PATH);
    return { message: (await getTranslations('ledger'))(r.alreadyQueued ? 'openingAlreadyQueued' : 'openingQueued') };
  });
}
