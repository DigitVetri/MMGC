'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { finishPasskeyRegistration, removePasskey, startPasskeyRegistration } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { webAuthnConfig } from '@/server/webauthn';

export async function startPasskeyRegistrationAction() {
  const user = await requireUser();
  return startPasskeyRegistration(getDb(), webAuthnConfig(), user.staff.id);
}

export async function finishPasskeyRegistrationAction(response: RegistrationResponseJSON, deviceName: string): Promise<ActionState> {
  const user = await requireUser();
  const t = await getTranslations('account');
  return runAction(async () => {
    await finishPasskeyRegistration(getDb(), webAuthnConfig(), { staffId: user.staff.id, response, deviceName });
    revalidatePath('/account');
    return { message: t('passkeyAdded') };
  });
}

export async function removePasskeyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const t = await getTranslations('account');
  return runAction(async () => {
    await removePasskey(getDb(), user.staff.id, str(fd, 'id'));
    revalidatePath('/account');
    return { message: t('passkeyRemoved') };
  });
}
