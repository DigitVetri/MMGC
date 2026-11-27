'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { SETTING_KEYS, updateSetting, type SettingKey } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { json, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export async function updateSettingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser({ permission: 'settings.manage' });
  const key = str(fd, 'key');
  const t = await getTranslations('settings');
  if (!(SETTING_KEYS as string[]).includes(key)) return { status: 'error', message: t('unknownSetting') };
  return runAction(async () => {
    await updateSetting(getDb(), user.actor, key as SettingKey, json(fd, 'value'), str(fd, 'reason'));
    revalidatePath('/admin/settings');
    return { message: t('saved') };
  });
}
