'use server';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import QRCode from 'qrcode';
import { beginTotpEnrollment, changePin, confirmTotpEnrollment } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { getRequestInfo } from '@/server/request';
import { requireUser } from '@/server/session';

export async function changePinAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser({ allowPending: true });
  const t = await getTranslations('account');
  if (str(fd, 'newPin') !== str(fd, 'confirmPin')) {
    return { status: 'error', message: t('pinMismatch'), fieldErrors: { confirmPin: t('pinMismatch') } };
  }
  const { ip } = await getRequestInfo();
  const res = await runAction(() =>
    changePin(getDb(), { staffId: user.staff.id, sessionId: user.sessionId, oldPin: str(fd, 'oldPin'), newPin: str(fd, 'newPin'), ip }),
  );
  if (res.status === 'error') return res;
  if (user.mfaRequired && !user.staff.totpEnabled) redirect('/account/2fa');
  redirect('/?notice=pinChanged');
}

export async function beginTotpAction(): Promise<ActionState<{ qr: string; secret: string }>> {
  const user = await requireUser({ allowPending: true });
  return runAction(async () => {
    const { secret, uri } = await beginTotpEnrollment(getDb(), user.staff.id, { ip: (await getRequestInfo()).ip });
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240 });
    return { data: { qr, secret } };
  });
}

export async function confirmTotpAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser({ allowPending: true });
  const res = await runAction(async () => {
    await confirmTotpEnrollment(getDb(), {
      staffId: user.staff.id, sessionId: user.sessionId, code: str(fd, 'code'), ip: (await getRequestInfo()).ip,
    });
  });
  if (res.status === 'error') return res;
  redirect('/?notice=totpOn');
}
