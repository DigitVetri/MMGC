'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { isUniqueViolation } from '@mmgc/db';
import { ConflictError, ValidationError, finishPasskeyRegistration, removePasskey, startPasskeyRegistration } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { webAuthnConfig } from '@/server/webauthn';

export async function startPasskeyRegistrationAction(): Promise<ActionState<{ options: Awaited<ReturnType<typeof startPasskeyRegistration>> }>> {
  const user = await requireUser();
  return runAction(async () => ({ data: { options: await startPasskeyRegistration(getDb(), webAuthnConfig(), user.staff.id) } }));
}

export async function finishPasskeyRegistrationAction(response: RegistrationResponseJSON, deviceName: string): Promise<ActionState> {
  const user = await requireUser();
  const t = await getTranslations('account');
  return runAction(async () => {
    if (typeof deviceName !== 'string' || deviceName.length > 60) throw new ValidationError(t('deviceNameInvalid'));
    if (!response || typeof response !== 'object' || typeof response.id !== 'string') throw new ValidationError(t('passkeyFailed'));
    try {
      await finishPasskeyRegistration(getDb(), webAuthnConfig(), {
        staffId: user.staff.id, response, deviceName, defaultDeviceName: t('defaultDeviceName'),
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictError(t('deviceAlreadyAdded'));
      throw e;
    }
    revalidatePath('/account');
    return { message: t('passkeyAdded') };
  });
}

export async function removePasskeyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const t = await getTranslations('account');
  return runAction(async () => {
    await removePasskey(getDb(), user.staff.id, str(fd, 'id'), user.sessionId);
    revalidatePath('/account');
    return { message: t('passkeyRemoved') };
  });
}
