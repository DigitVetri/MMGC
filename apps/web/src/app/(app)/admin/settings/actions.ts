'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { NotFoundError, isSettingKey, updateSetting } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, json, str } from '@/server/action';

export async function updateSettingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'settings.manage', idempotency: { form: fd, action: 'settings.update' } }, async (user, db) => {
    const t = await getTranslations('settings');
    const key = str(fd, 'key');
    if (!isSettingKey(key)) throw new NotFoundError(t('unknownSetting'));
    // expectedVersion: the version the card was showing, so a save on top of someone else's change is refused.
    await updateSetting(db, user.actor, key, json(fd, 'value'), str(fd, 'reason'), int(fd, 'expectedVersion'));
    revalidatePath('/admin/settings');
    return { message: t('saved') };
  });
}
