'use server';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { isUuid } from '@mmgc/domain';
import { DomainError, NotFoundError, finishPasskeyLogin, loginWithPin, revokeSession, startPasskeyLogin, verifySessionMfa } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { safeNext } from '@/lib/safe-next';
import { gatedAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { getRequestInfo } from '@/server/request';
import { clearSessionCookie, currentToken, setSessionCookie } from '@/server/session';
import { webAuthnConfig } from '@/server/webauthn';

const timeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });

export async function loginAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const t = await getTranslations('auth');
  const { ip, userAgent } = await getRequestInfo();
  const r = await loginWithPin(getDb(), { mobile: str(fd, 'mobile'), pin: str(fd, 'pin'), ip, userAgent });
  if (!r.ok) {
    return {
      status: 'error',
      message: r.reason === 'LOCKED' ? t('locked', { time: timeFmt.format(r.lockedUntil) }) : t('invalid'),
    };
  }
  const old = await currentToken();
  if (old) await revokeSession(getDb(), old);
  await setSessionCookie(r.token);
  if (r.mfaEnrolled) redirect('/login/2fa'); // 2-step first, even before a starter-PIN change
  if (r.mustChangePin) redirect('/account/pin');
  if (r.mfaRequired) redirect('/account/2fa');
  redirect(safeNext(str(fd, 'next')));
}

/** Ends this browser's session (used when the account was locked or removed). */
async function endSession(): Promise<void> {
  const token = await currentToken();
  if (token) await revokeSession(getDb(), token);
  await clearSessionCookie();
}

export async function verifyMfaAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const t = await getTranslations('auth');
  return gatedAction({ allowPending: true }, async (user) => {
    let r: Awaited<ReturnType<typeof verifySessionMfa>>;
    try {
      r = await verifySessionMfa(getDb(), { staffId: user.staff.id, sessionId: user.sessionId, code: str(fd, 'code'), ip: user.actor.ip });
    } catch (e) {
      // The account was deactivated or removed after the PIN step: sign this browser out and say so plainly.
      if (!(e instanceof NotFoundError)) throw e;
      await endSession();
      throw new DomainError('AUTH', t('accountGone'));
    }
    if (r === 'OK') redirect('/');
    if (r === 'LOCKED') {
      await endSession();
      throw new DomainError('AUTH', t('lockedShort'));
    }
    throw new DomainError('AUTH', t('badCode'));
  });
}

export async function logoutAction(): Promise<void> {
  const token = await currentToken();
  if (token) await revokeSession(getDb(), token);
  await clearSessionCookie();
  redirect('/login');
}

export async function startPasskeyLoginAction() {
  return startPasskeyLogin(getDb(), webAuthnConfig());
}

export async function finishPasskeyLoginAction(challengeId: string, response: AuthenticationResponseJSON): Promise<ActionState> {
  const t = await getTranslations('auth');
  const failed: ActionState = { status: 'error', message: t('passkeyFailed') };
  if (!isUuid(challengeId)) return failed;
  if (!response || typeof response !== 'object' || typeof response.id !== 'string') return failed;
  const { ip, userAgent } = await getRequestInfo();
  const r = await finishPasskeyLogin(getDb(), webAuthnConfig(), { challengeId, response, ip, userAgent });
  if (!r.ok) {
    return { status: 'error', message: r.reason === 'LOCKED' ? t('locked', { time: timeFmt.format(r.lockedUntil) }) : t('passkeyFailed') };
  }
  const old = await currentToken();
  if (old) await revokeSession(getDb(), old);
  await setSessionCookie(r.token);
  if (r.mustChangePin) redirect('/account/pin');
  if (r.mfaRequired && !r.mfaEnrolled) redirect('/account/2fa');
  redirect('/');
}
