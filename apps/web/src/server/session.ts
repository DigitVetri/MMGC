import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import {
  AUTH, ForbiddenError, actorFromSession, can, getSessionContext, isDeviceId, newDeviceId, type Actor, type Permission, type SessionContext,
} from '@mmgc/platform';
import { getDb } from './db';
import { isSecureCookie } from './env';
import { getRequestInfo } from './request';
import { deviceCookieName, sessionCookieName } from './security-headers';

export type CurrentUser = SessionContext & { actor: Actor };

/** `__Host-mmgc_session` over https (D10); `mmgc_session` only when SESSION_COOKIE_SECURE=false (local http, E2E). */
export const sessionCookie = () => sessionCookieName(isSecureCookie());

export const getCurrentUser = cache(async (): Promise<SessionContext | null> => {
  const token = (await cookies()).get(sessionCookie())?.value;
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
  /** anyPermission (Stage 5): the person holds at least one of these (screens shared by two-person roles). */
  opts: { permission?: Permission; anyPermission?: readonly Permission[]; allowPending?: boolean; forAction?: boolean } = {},
): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (!opts.allowPending) {
    if (user.staff.totpEnabled && !user.mfaVerified) redirect('/login/2fa');
    if (user.staff.pinIsStarter) redirect('/account/pin');
    if (user.mfaRequired && !user.staff.totpEnabled) redirect('/account/2fa');
  }
  if ((opts.permission && !can(user.roles, opts.permission)) || (opts.anyPermission && !opts.anyPermission.some((p) => can(user.roles, p)))) {
    if (opts.forAction) throw new ForbiddenError();
    notFound();
  }
  const { ip } = await getRequestInfo();
  return { ...user, actor: actorFromSession(user, ip) };
}

const cookieOptions = () => ({ httpOnly: true, sameSite: 'lax' as const, secure: isSecureCookie(), path: '/' });

export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(sessionCookie(), token, { ...cookieOptions(), maxAge: AUTH.sessionAbsoluteHours * 3600 });
}

/** Expires the cookie with the same attributes it was set with (a `__Host-` cookie is only replaced by a Secure one). */
export async function clearSessionCookie(): Promise<void> {
  (await cookies()).set(sessionCookie(), '', { ...cookieOptions(), maxAge: 0 });
}

export async function currentToken(): Promise<string | null> {
  return (await cookies()).get(sessionCookie())?.value ?? null;
}

/** Stage 4: how long a phone keeps its device id (the browser maximum, 400 days). */
export const DEVICE_COOKIE_MAX_AGE = 400 * 24 * 3600;

/**
 * Stage 4: this browser's server-made device id — the mmgc_device cookie, created here (random, httpOnly) when absent or
 * malformed. Called at sign-in; the id is copied to the session (sessions.device_id → actor.deviceId), so custody's
 * "another device" rule never trusts a value from a request body.
 */
export async function ensureDeviceCookie(): Promise<string> {
  const jar = await cookies();
  const name = deviceCookieName(isSecureCookie());
  const cur = jar.get(name)?.value;
  if (isDeviceId(cur)) return cur;
  const id = newDeviceId();
  jar.set(name, id, { ...cookieOptions(), maxAge: DEVICE_COOKIE_MAX_AGE });
  return id;
}
