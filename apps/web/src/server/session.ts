import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import {
  AUTH, ForbiddenError, actorFromSession, can, getSessionContext, type Actor, type Permission, type SessionContext,
} from '@mmgc/platform';
import { getDb } from './db';
import { isSecureCookie } from './env';
import { getRequestInfo } from './request';

export type CurrentUser = SessionContext & { actor: Actor };

export const SESSION_COOKIE = 'mmgc_session';

export const getCurrentUser = cache(async (): Promise<SessionContext | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return getSessionContext(getDb(), token);
});

/**
 * Gate for every protected page and action. Unless allowPending, it sends the
 * user to finish pending steps first, in this order:
 *   1. 2-step code, if 2-step is already set up (a PIN alone must never be enough
 *      to change anything — including the PIN itself);
 *   2. replace a starter PIN;
 *   3. set up 2-step, if the role needs it and it is not set up yet.
 * A missing permission shows 404 on pages; in server actions (forAction) it throws ForbiddenError so the form shows it.
 * The actor carries the request's client IP so every audit row records it.
 */
export async function requireUser(
  opts: { permission?: Permission; allowPending?: boolean; forAction?: boolean } = {},
): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (!opts.allowPending) {
    if (user.staff.totpEnabled && !user.mfaVerified) redirect('/login/2fa');
    if (user.staff.pinIsStarter) redirect('/account/pin');
    if (user.mfaRequired && !user.staff.totpEnabled) redirect('/account/2fa');
  }
  if (opts.permission && !can(user.roles, opts.permission)) {
    if (opts.forAction) throw new ForbiddenError();
    notFound();
  }
  const { ip } = await getRequestInfo();
  return { ...user, actor: actorFromSession(user, ip) };
}

export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureCookie(),
    path: '/',
    maxAge: AUTH.sessionAbsoluteHours * 3600,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function currentToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}
