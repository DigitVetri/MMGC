'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { NotFoundError, updateSetting } from '@mmgc/platform';
import { addChainVersion } from '@mmgc/workflow';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, json, str } from '@/server/action';

/** Saves the edited chain as a new version (MD). `expectedVersion` = the version the editor started from. */
export async function addChainVersionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'workflow.manage', idempotency: { form: fd, action: 'workflow.addChainVersion' } }, async (user, db) => {
    const t = await getTranslations('workflow.admin');
    const { version } = await addChainVersion(db, user.actor, str(fd, 'requestType'), json(fd, 'definition'), int(fd, 'expectedVersion') ?? -1, str(fd, 'note'));
    revalidatePath('/admin/workflow');
    return { message: t('saved', { version }) };
  });
}

/** The two escalation settings edited on this screen (also reachable from /admin/settings). */
const KEYS = ['org.roleDepartments', 'workflow.escalation'] as const;

export async function saveEscalationSettingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'settings.manage', idempotency: { form: fd, action: 'workflow.escalationSetting' } }, async (user, db) => {
    const t = await getTranslations('workflow.escalationSettings');
    const key = str(fd, 'key');
    if (!(KEYS as readonly string[]).includes(key)) throw new NotFoundError(t('unknownSetting'));
    await updateSetting(db, user.actor, key as (typeof KEYS)[number], json(fd, 'value'), str(fd, 'reason'), int(fd, 'expectedVersion'));
    revalidatePath('/admin/workflow');
    revalidatePath('/admin/settings');
    return { message: t('saved') };
  });
}
