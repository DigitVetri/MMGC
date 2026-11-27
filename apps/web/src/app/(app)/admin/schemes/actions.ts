'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { addSchemeVersion, createScheme, setSchemeActive } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { json, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

const gate = () => requireUser({ permission: 'schemes.manage' });

export async function createSchemeAction(_p: ActionState, fd: FormData): Promise<ActionState<{ schemeId: string }>> {
  const u = await gate();
  return runAction(async () => {
    const r = await createScheme(getDb(), u.actor, {
      code: str(fd, 'code'), name: str(fd, 'name'), concernId: str(fd, 'concernId'), loanType: str(fd, 'loanType'), config: json(fd, 'config'),
    });
    revalidatePath('/admin/schemes');
    return { data: { schemeId: r.schemeId } };
  });
}

export async function addSchemeVersionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  const t = await getTranslations('common');
  return runAction(async () => {
    await addSchemeVersion(getDb(), u.actor, str(fd, 'schemeId'), json(fd, 'config'));
    revalidatePath('/admin/schemes');
    return { message: t('saved') };
  });
}

export async function setSchemeActiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const u = await gate();
  return runAction(async () => {
    await setSchemeActive(getDb(), u.actor, str(fd, 'schemeId'), str(fd, 'active') === 'true');
    revalidatePath('/admin/schemes');
  });
}
