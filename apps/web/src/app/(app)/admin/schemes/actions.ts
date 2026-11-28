'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { addSchemeVersion, createScheme, setSchemeActive } from '@mmgc/lending';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, int, json, str } from '@/server/action';
import { getDb } from '@/server/db';

const GATE = { permission: 'schemes.manage' } as const;

export async function createSchemeAction(_p: ActionState, fd: FormData): Promise<ActionState<{ schemeId: string }>> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'schemes.create' } }, async (u) => {
    const r = await createScheme(getDb(), u.actor, {
      code: str(fd, 'code'), name: str(fd, 'name'), concernId: str(fd, 'concernId'), loanType: str(fd, 'loanType'), config: json(fd, 'config'),
    });
    revalidatePath('/admin/schemes');
    return { data: { schemeId: r.schemeId } };
  });
}

export async function addSchemeVersionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'schemes.addVersion' } }, async (u) => {
    // expectedVersion: the version the editor was showing, so a save on top of someone else's change is refused.
    await addSchemeVersion(getDb(), u.actor, str(fd, 'schemeId'), json(fd, 'config'), int(fd, 'expectedVersion'));
    revalidatePath('/admin/schemes');
    return { message: (await getTranslations('common'))('saved') };
  });
}

export async function setSchemeActiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ ...GATE, idempotency: { form: fd, action: 'schemes.setActive' } }, async (u) => {
    await setSchemeActive(getDb(), u.actor, str(fd, 'schemeId'), str(fd, 'active') === 'true');
    revalidatePath('/admin/schemes');
  });
}
