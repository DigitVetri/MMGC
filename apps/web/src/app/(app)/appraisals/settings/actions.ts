'use server';
// Owner: 3a track B. Saves the two appraisal settings MMGC must choose (required, no default).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { NotFoundError, updateSetting } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, json, str } from '@/server/action';
import { getDb } from '@/server/db';

const KEYS = ['appraisal.bestFitRule', 'appraisal.maxRateAgeDays'] as const;
type Key = (typeof KEYS)[number];
const isKey = (k: string): k is Key => (KEYS as readonly string[]).includes(k);

export async function saveAppraisalSettingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'settings.manage', idempotency: { form: fd, action: 'settings.update' } }, async (user) => {
    const key = str(fd, 'key');
    if (!isKey(key)) throw new NotFoundError('Unknown setting.');
    await updateSetting(getDb(), user.actor, key, json(fd, 'value'), str(fd, 'reason'), int(fd, 'expectedVersion'));
    revalidatePath('/appraisals/settings');
    revalidatePath('/admin/settings');
    return { message: (await getTranslations('appraisal'))('settings.saved') };
  });
}
