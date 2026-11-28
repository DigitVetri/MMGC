'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { isUniqueViolation } from '@mmgc/db';
import { ConflictError, ValidationError, finishPasskeyRegistration, removePasskey, startPasskeyRegistration } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { webAuthnConfig } from '@/server/webauthn';

/** D12: the PIN is typed again before a device is added. Not a form action (single-use WebAuthn challenge). */
export async function startPasskeyRegistrationAction(
  pin: string,
): Promise<ActionState<{ options: Awaited<ReturnType<typeof startPasskeyRegistration>> }>> {
  return gatedAction({}, async (user) => {
    if (typeof pin !== 'string') throw new ValidationError((await getTranslations('security'))('passkeyPinNeeded'));
    const options = await startPasskeyRegistration(getDb(), webAuthnConfig(), user.staff.id, { pin, ip: user.actor.ip });
    return { data: { options } };
  });
}

export async function finishPasskeyRegistrationAction(response: RegistrationResponseJSON, deviceName: string): Promise<ActionState> {
  return gatedAction({}, async (user) => {
    const t = await getTranslations('account');
    if (typeof deviceName !== 'string' || deviceName.length > 60) throw new ValidationError(t('deviceNameInvalid'));
    if (!response || typeof response !== 'object' || typeof response.id !== 'string') throw new ValidationError(t('passkeyFailed'));
    try {
      await finishPasskeyRegistration(getDb(), webAuthnConfig(), {
        staffId: user.staff.id, response, deviceName, defaultDeviceName: t('defaultDeviceName'), ip: user.actor.ip,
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
  return gatedAction({ idempotency: { form: fd, action: 'account.removePasskey' } }, async (user) => {
    await removePasskey(getDb(), user.staff.id, str(fd, 'id'), user.sessionId, user.actor.ip);
    revalidatePath('/account');
    return { message: (await getTranslations('account'))('passkeyRemoved') };
  });
}
