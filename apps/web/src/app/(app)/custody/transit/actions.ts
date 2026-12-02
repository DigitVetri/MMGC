'use server';
// Owner: Stage 4 track C. The OH records what was found for an offline sync conflict (custody.conflicts.resolve). I6: in
// the idempotency key's transaction (the body's db); the stale step is never applied again.
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { resolveSyncConflict } from '@mmgc/custody';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';

export async function resolveSyncConflictAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'custody.conflicts.resolve', idempotency: { form: fd, action: 'custody.resolveSyncConflict' } }, async (user, db) => {
    const t = await getTranslations('transit.conflicts');
    await resolveSyncConflict(db, user.actor, { offlineActionId: str(fd, 'offlineActionId'), note: str(fd, 'note') });
    revalidatePath('/custody/transit');
    return { message: t('resolved') };
  });
}
