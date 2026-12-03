'use server';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { isUuid } from '@mmgc/domain';
import {
  DomainError, NotFoundError, RateLimitError, finishPasskeyLogin, loginWithPin, revokeSession, startPasskeyLogin, verifySessionMfa,
  type LoginFailure,
} from '@mmgc/platform';
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';
import type { ActionState } from '@/lib/action-state';
import { safeNext } from '@/lib/safe-next';
import { gatedAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { getRequestInfo } from '@/server/request';
import { clearSessionCookie, currentToken, ensureDeviceCookie, setSessionCookie } from '@/server/session';
import { webAuthnConfig } from '@/server/webauthn';

// Locks can last 24 hours (D9), so the day is part of the time shown.
const timeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** One message per failure. THROTTLED is about the network, never the account (no account enumeration). */
async function failureMessage(r: LoginFailure, invalidKey: 'invalid' | 'passkeyFailed'): Promise<string> {
  if (r.reason === 'THROTTLED') return (await getTranslations('security'))('throttled', { time: timeFmt.format(r.retryAt) });
  const t = await getTranslations('auth');
  return r.reason === 'LOCKED' ? t('locked', { time: timeFmt.format(r.lockedUntil) }) : t(invalidKey);
}

export async function loginAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { ip, userAgent } = await getRequestInfo();
  // Stage 4: the server-made device id goes with the session (custody: another person on another device).
  const deviceId = await ensureDeviceCookie();
  const r = await loginWithPin(getDb(), { mobile: str(fd, 'mobile'), pin: str(fd, 'pin'), ip, userAgent, deviceId });
  if (!r.ok) return { status: 'error', message: await failureMessage(r, 'invalid') };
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
  return gatedAction({ allowPending: true }, async (user, db) => {
    let r: Awaited<ReturnType<typeof verifySessionMfa>>;
    try {
      r = await verifySessionMfa(db, { staffId: user.staff.id, sessionId: user.sessionId, code: str(fd, 'code'), ip: user.actor.ip });
    } catch (e) {
      // The account was deactivated or removed after the PIN step: sign this browser out and say so plainly.
      if (!(e instanceof NotFoundError)) throw e;
      await endSession();
      throw new DomainError('AUTH', t('accountGone'));
    }
    if (r.status === 'OK') {
      // D10: the token changes once 2-step is done; the old one was revoked with it.
      await setSessionCookie(r.token);
      redirect('/');
    }
    if (r.status === 'LOCKED') {
      await endSession();
      throw new DomainError('AUTH', t('locked', { time: timeFmt.format(r.lockedUntil) }));
    }
    if (r.status === 'THROTTLED') throw new DomainError('AUTH', (await getTranslations('security'))('throttled', { time: timeFmt.format(r.retryAt) }));
    throw new DomainError('AUTH', t('badCode'));
  });
}

export async function logoutAction(): Promise<void> {
  const token = await currentToken();
  if (token) await revokeSession(getDb(), token);
  await clearSessionCookie();
  redirect('/login');
}

export type PasskeyStart =
  | { ok: true; challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }
  | { ok: false; message: string };

/** Not a form action (single-use WebAuthn challenge, no idempotency key); throttled per IP (D9). */
export async function startPasskeyLoginAction(): Promise<PasskeyStart> {
  const { ip } = await getRequestInfo();
  try {
    return { ok: true, ...(await startPasskeyLogin(getDb(), webAuthnConfig(), { ip })) };
  } catch (e) {
    if (!(e instanceof RateLimitError)) throw e;
    return { ok: false, message: (await getTranslations('security'))('throttled', { time: timeFmt.format(e.retryAt) }) };
  }
}

export async function finishPasskeyLoginAction(challengeId: string, response: AuthenticationResponseJSON): Promise<ActionState> {
  const t = await getTranslations('auth');
  const failed: ActionState = { status: 'error', message: t('passkeyFailed') };
  if (!isUuid(challengeId)) return failed;
  if (!response || typeof response !== 'object' || typeof response.id !== 'string') return failed;
  const { ip, userAgent } = await getRequestInfo();
  const deviceId = await ensureDeviceCookie();
  const r = await finishPasskeyLogin(getDb(), webAuthnConfig(), { challengeId, response, ip, userAgent, deviceId });
  if (!r.ok) return { status: 'error', message: await failureMessage(r, 'passkeyFailed') };
  const old = await currentToken();
  if (old) await revokeSession(getDb(), old);
  await setSessionCookie(r.token);
  if (r.mustChangePin) redirect('/account/pin');
  if (r.mfaRequired && !r.mfaEnrolled) redirect('/account/2fa');
  redirect('/');
}
