import { and, authAttempts, count, eq, gt, inArray, isNull, max, sql, type DbOrTx } from '@mmgc/db';
import { createActionItem } from '../action-items';
import { DomainError } from '../errors';

/**
 * D9 per-IP limits over sliding windows of `auth_attempts`.
 * - Sign-ins: an IP is paused when its failed sign-ins in the window hit too many *different accounts* (each unknown
 *   mobile counts as one — that is what spraying looks like), or too many failures overall. One office behind a shared
 *   NAT mistyping a few PINs is a few targets, not a block.
 * - Requests without a known client IP (TRUSTED_PROXY_HOPS=0) share one bucket with higher limits, and IT Admin is told
 *   when it trips — the throttle is never simply off.
 */
export const THROTTLE = {
  windowMinutes: 15,
  /** Distinct accounts (unknown numbers each count) with a failed PIN / 2-step / passkey sign-in from one IP. */
  maxTargetsPerIp: 10,
  /** Raw failed sign-ins from one IP (ceiling for guessing at a few accounts). */
  maxFailuresPerIp: 50,
  maxTargetsUnknownIp: 30,
  maxFailuresUnknownIp: 150,
  /** Passkey sign-in starts (each writes a challenge row) per IP, and for the unknown-IP bucket. */
  maxPasskeyStartsPerIp: 30,
  maxPasskeyStartsUnknownIp: 300,
} as const;

export type AuthAttemptKind = 'PIN' | 'TOTP' | 'PASSKEY_START' | 'PASSKEY';
export type ThrottleScope = 'SIGN_IN' | 'PASSKEY_START';

/** Too many attempts from this network. Says nothing about any account. */
export class RateLimitError extends DomainError {
  constructor(public readonly retryAt: Date) {
    super('RATE_LIMIT', 'Too many sign-in attempts from this network. Wait a few minutes and try again.');
  }
}

function expandIpv6(v6: string): number[] | null {
  const halves = v6.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string) => (part ? part.split(':') : []);
  const head = parse(halves[0]!);
  const tail = halves.length === 2 ? parse(halves[1]!) : [];
  const fill = 8 - head.length - tail.length;
  if (fill < 0 || (halves.length === 1 && fill !== 0)) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...tail];
  const nums = all.map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? Number.parseInt(h, 16) : Number.NaN));
  return nums.length === 8 && nums.every((n) => !Number.isNaN(n)) ? nums : null;
}

/**
 * The throttle bucket for a client IP: IPv4 as is, IPv6 grouped by /64 (one subscriber usually owns a whole /64, so
 * rotating the low bits must not reset the count), IPv4-mapped IPv6 unwrapped. Bounded to 64 characters.
 */
export function ipKey(ip: string | null | undefined): string | null {
  const raw = ip?.trim().toLowerCase();
  if (!raw) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(raw);
  if (mapped) return mapped[1]!;
  if (raw.includes(':')) {
    const nums = expandIpv6(raw.replace(/%.*$/, ''));
    if (nums) return `${nums.slice(0, 4).map((n) => n.toString(16)).join(':')}::/64`;
  }
  return raw.slice(0, 64);
}

const bucket = (key: string | null) => (key === null ? isNull(authAttempts.ip) : eq(authAttempts.ip, key));

/** An attempt row without the throttle (authenticated steps: changing the PIN, adding a device). */
export async function recordAuthAttempt(
  db: DbOrTx,
  a: { kind: AuthAttemptKind; ip?: string | null; staffId?: string | null; ok: boolean; at?: Date },
): Promise<void> {
  await db.insert(authAttempts).values({ kind: a.kind, ip: ipKey(a.ip), staffId: a.staffId ?? null, ok: a.ok, at: a.at ?? new Date() });
}

/**
 * When this IP (or the unknown-IP bucket for null) may try again, or null if it is not throttled. Read-only.
 * The answer is when the newest counted attempt leaves the window (an upper bound: nothing older can still count).
 */
export async function ipThrottledUntil(db: DbOrTx, ip: string | null | undefined, scope: ThrottleScope, now = new Date()): Promise<Date | null> {
  const key = ipKey(ip);
  const since = new Date(now.getTime() - THROTTLE.windowMinutes * 60_000);
  const windowEnd = (last: Date | null) => (last ? new Date(last.getTime() + THROTTLE.windowMinutes * 60_000) : null);
  if (scope === 'PASSKEY_START') {
    const [r] = await db
      .select({ n: count(), last: max(authAttempts.at) })
      .from(authAttempts)
      .where(and(bucket(key), eq(authAttempts.kind, 'PASSKEY_START'), gt(authAttempts.at, since)));
    const limit = key === null ? THROTTLE.maxPasskeyStartsUnknownIp : THROTTLE.maxPasskeyStartsPerIp;
    return r && r.n >= limit ? windowEnd(r.last) : null;
  }
  const [r] = await db
    .select({
      raw: count(),
      targets: sql<number>`(count(DISTINCT ${authAttempts.staffId}) + count(*) FILTER (WHERE ${authAttempts.staffId} IS NULL))::int`,
      last: max(authAttempts.at),
    })
    .from(authAttempts)
    .where(and(bucket(key), inArray(authAttempts.kind, ['PIN', 'TOTP', 'PASSKEY']), eq(authAttempts.ok, false), gt(authAttempts.at, since)));
  if (!r) return null;
  const [maxTargets, maxRaw] = key === null
    ? [THROTTLE.maxTargetsUnknownIp, THROTTLE.maxFailuresUnknownIp]
    : [THROTTLE.maxTargetsPerIp, THROTTLE.maxFailuresPerIp];
  return Number(r.targets) >= maxTargets || r.raw >= maxRaw ? windowEnd(r.last) : null;
}

/** True at most once per `everyMs` (per process). */
export function unknownIpAlertGate(everyMs: number): (nowMs: number) => boolean {
  let last = -Infinity;
  return (nowMs) => {
    if (nowMs - last < everyMs) return false;
    last = nowMs;
    return true;
  };
}
const raiseUnknownIpAlert = unknownIpAlertGate(60_000);

const LOCK_NS = 727361; // advisory-lock namespace for per-bucket throttle claims

export type AttemptClaim = { ok: true; id: string } | { ok: false; retryAt: Date };

/**
 * I1: check-and-record in one step, serialised per bucket with an advisory lock, so parallel requests cannot all pass
 * the check before any of them is counted. The row is written as a failure first; `settleAuthAttempt` flips it to a
 * success. PASSKEY_START also respects the sign-in throttle. A refusal is not recorded (no write per flood request).
 */
export async function claimAuthAttempt(
  db: DbOrTx,
  a: { kind: AuthAttemptKind; ip?: string | null; staffId?: string | null; now?: Date },
): Promise<AttemptClaim> {
  const now = a.now ?? new Date();
  const key = ipKey(a.ip);
  const res = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LOCK_NS}, hashtext(${key ?? '<unknown-ip>'}))`);
    // Without a client IP the sign-in bucket is shared by everyone, so it must not stop passkey starts (a verified
    // passkey cannot be guessed); those have their own cap. With a known IP, sign-in failures also stop starts.
    const signInChecked = !(a.kind === 'PASSKEY_START' && key === null);
    const until = (signInChecked ? await ipThrottledUntil(tx, key, 'SIGN_IN', now) : null)
      ?? (a.kind === 'PASSKEY_START' ? await ipThrottledUntil(tx, key, 'PASSKEY_START', now) : null);
    if (until) return { ok: false as const, retryAt: until };
    const [row] = await tx
      .insert(authAttempts)
      .values({ kind: a.kind, ip: key, staffId: a.staffId ?? null, ok: a.kind === 'PASSKEY_START', at: now })
      .returning({ id: authAttempts.id });
    return { ok: true as const, id: row!.id };
  });
  if (!res.ok && key === null && raiseUnknownIpAlert(now.getTime())) {
    // Without a client IP everyone shares this bucket: tell IT (usually TRUSTED_PROXY_HOPS is wrong, or an attack).
    // Gated to once a minute per process, so a flood of refused requests is not a flood of inserts.
    await createActionItem(db, {
      kind: 'security.unknownIpThrottled', assigneeRole: 'IT_ADMIN', href: '/admin/audit', dedupeKey: 'security.unknownIpThrottled',
    });
  }
  return res;
}

/** Marks a claimed attempt as a success (and/or names the account it turned out to target). */
export async function settleAuthAttempt(db: DbOrTx, id: string, s: { ok?: boolean; staffId?: string | null }): Promise<void> {
  const set: { ok?: boolean; staffId?: string | null } = {};
  if (s.ok !== undefined) set.ok = s.ok;
  if (s.staffId !== undefined) set.staffId = s.staffId;
  if (Object.keys(set).length) await db.update(authAttempts).set(set).where(eq(authAttempts.id, id));
}

/** Throws RateLimitError when a passkey sign-in may not start now; otherwise records the start. */
export async function claimPasskeyStart(db: DbOrTx, ip: string | null | undefined, now: Date): Promise<void> {
  const c = await claimAuthAttempt(db, { kind: 'PASSKEY_START', ip, now });
  if (!c.ok) throw new RateLimitError(c.retryAt);
}
