import { and, authAttempts, authChallenges, count, desc, eq, gt, inArray, type DbOrTx } from '@mmgc/db';
import { DomainError } from '../errors';

/** D9 per-IP limits. Sliding windows over `auth_attempts`; an unknown IP (no trusted proxy) is never IP-throttled. */
export const THROTTLE = {
  windowMinutes: 15,
  /** Failed PIN, 2-step code and passkey sign-ins from one IP within the window. */
  maxFailedSignInsPerIp: 20,
  /** Passkey sign-in starts (each writes a challenge row) from one IP within the window. */
  maxPasskeyStartsPerIp: 30,
  /** Unexpired passkey sign-in challenges overall, so requests without a known IP cannot fill the table. */
  maxOpenPasskeyChallenges: 500,
} as const;

export type AuthAttemptKind = 'PIN' | 'TOTP' | 'PASSKEY_START' | 'PASSKEY';
export type ThrottleScope = 'SIGN_IN' | 'PASSKEY_START';

/** Too many attempts from this network. Says nothing about any account. */
export class RateLimitError extends DomainError {
  constructor(public readonly retryAt: Date) {
    super('RATE_LIMIT', 'Too many sign-in attempts from this network. Wait a few minutes and try again.');
  }
}

/** Client IPs come from X-Forwarded-For; keep the column bounded. */
const cleanIp = (ip: string | null | undefined) => (ip ? ip.slice(0, 64) : null);

export async function recordAuthAttempt(
  db: DbOrTx,
  a: { kind: AuthAttemptKind; ip?: string | null; staffId?: string | null; ok: boolean; at?: Date },
): Promise<void> {
  await db.insert(authAttempts).values({ kind: a.kind, ip: cleanIp(a.ip), staffId: a.staffId ?? null, ok: a.ok, at: a.at ?? new Date() });
}

/**
 * When this IP may try again, or null if it is not throttled. SIGN_IN counts failed PIN / 2-step / passkey sign-ins;
 * PASSKEY_START counts passkey starts. The window slides: the answer is when the oldest attempt that still keeps the
 * IP at the limit leaves the window.
 */
export async function ipThrottledUntil(db: DbOrTx, ip: string | null | undefined, scope: ThrottleScope, now = new Date()): Promise<Date | null> {
  const key = cleanIp(ip);
  if (!key) return null;
  const since = new Date(now.getTime() - THROTTLE.windowMinutes * 60_000);
  const limit = scope === 'SIGN_IN' ? THROTTLE.maxFailedSignInsPerIp : THROTTLE.maxPasskeyStartsPerIp;
  const which = scope === 'SIGN_IN'
    ? and(inArray(authAttempts.kind, ['PIN', 'TOTP', 'PASSKEY']), eq(authAttempts.ok, false))
    : eq(authAttempts.kind, 'PASSKEY_START');
  const [row] = await db
    .select({ at: authAttempts.at })
    .from(authAttempts)
    .where(and(eq(authAttempts.ip, key), which, gt(authAttempts.at, since)))
    .orderBy(desc(authAttempts.at))
    .offset(limit - 1)
    .limit(1);
  return row ? new Date(row.at.getTime() + THROTTLE.windowMinutes * 60_000) : null;
}

/** Throws RateLimitError when a passkey sign-in may not start now (per-IP starts, per-IP failures, or the global cap). */
export async function assertPasskeyStartAllowed(db: DbOrTx, purpose: string, ip: string | null | undefined, now: Date): Promise<void> {
  const until = (await ipThrottledUntil(db, ip, 'SIGN_IN', now)) ?? (await ipThrottledUntil(db, ip, 'PASSKEY_START', now));
  if (until) throw new RateLimitError(until);
  const [open] = await db
    .select({ n: count() })
    .from(authChallenges)
    .where(and(eq(authChallenges.purpose, purpose), gt(authChallenges.expiresAt, now)));
  if ((open?.n ?? 0) >= THROTTLE.maxOpenPasskeyChallenges) throw new RateLimitError(new Date(now.getTime() + 5 * 60_000));
}
