'use server';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import QRCode from 'qrcode';
import { ValidationError, beginTotpEnrollment, changePin, confirmTotpEnrollment } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { setSessionCookie } from '@/server/session';

const PENDING = { allowPending: true } as const;

export async function changePinAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction(PENDING, async (user) => {
    const t = await getTranslations('account');
    if (str(fd, 'newPin') !== str(fd, 'confirmPin')) throw new ValidationError(t('pinMismatch'), { confirmPin: t('pinMismatch') });
    await changePin(getDb(), {
      staffId: user.staff.id, sessionId: user.sessionId, oldPin: str(fd, 'oldPin'), newPin: str(fd, 'newPin'), ip: user.actor.ip,
    });
    if (user.mfaRequired && !user.staff.totpEnabled) redirect('/account/2fa');
    redirect('/?notice=pinChanged');
  });
}

export async function beginTotpAction(): Promise<ActionState<{ qr: string; secret: string }>> {
  return gatedAction(PENDING, async (user) => {
    const { secret, uri } = await beginTotpEnrollment(getDb(), user.staff.id, { ip: user.actor.ip });
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240 });
    return { data: { qr, secret } };
  });
}

export async function confirmTotpAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction(PENDING, async (user) => {
    const { token } = await confirmTotpEnrollment(getDb(), { staffId: user.staff.id, sessionId: user.sessionId, code: str(fd, 'code'), ip: user.actor.ip });
    await setSessionCookie(token); // D10: new token after the 2-step step
    redirect('/?notice=totpOn');
  });
}
