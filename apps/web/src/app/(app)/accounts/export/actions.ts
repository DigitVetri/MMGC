'use server';
// Stage 8 · G: an account's Tally ledger (Accounts, with the CA).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { setTallyMapping } from '@mmgc/ledger';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function setMappingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'accounts.mapping', idempotency: { form: fd, action: 'accounts.mapping' } }, async (u, db) => {
    await setTallyMapping(db, u.actor, { accountId: str(fd, 'accountId'), tallyLedger: str(fd, 'tallyLedger'), tallyGroup: str(fd, 'tallyGroup') || null });
    revalidatePath('/accounts/export');
    return { message: (await getTranslations('expenses.tally'))('mapped') };
  });
}
