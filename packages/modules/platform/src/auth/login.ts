import { and, eq, gt, isNull, lte, or, sql, staff, type DbOrTx } from '@mmgc/db';
import { normalizeMobile } from '@mmgc/domain';
import { completeActionItemsByDedupeKey, createActionItem } from '../action-items';
import { recordAudit } from '../audit';
import { requiresMfa } from '../permissions';
import { hashPin, verifyPin } from './pin';
import { AUTH, createSession, rolesOf } from './sessions';
import { claimAuthAttempt, settleAuthAttempt } from './throttle';

export interface LoginInput {
  mobile: string;
  pin: string;
  ip?: string | null;
  userAgent?: string | null;
  /** Stage 4: the server-made device id from the mmgc_device cookie (copied to the session). */
  deviceId?: string | null;
}

export type LoginFailure =
  | { ok: false; reason: 'INVALID' }
  | { ok: false; reason: 'LOCKED'; lockedUntil: Date }
  /** Too many failed sign-ins from this IP (D9). Checked before any account lookup, so it reveals nothing. */
  | { ok: false; reason: 'THROTTLED'; retryAt: Date };
export type LoginResult =
  | { ok: true; token: string; staffId: string; mfaRequired: boolean; mfaEnrolled: boolean; mustChangePin: boolean }
  | LoginFailure;

/** Who hears about repeated locks (D9), each as their own My-actions item. */
const LOCK_ALERT_ROLES = ['IT_ADMIN', 'MD'] as const;
const lockAlertKey = (staffId: string, role: string) => `security.repeatedLocks:${staffId}:${role}`;

// Started at import so the first unknown-mobile request is not slower than later ones.
const dummyHash: Promise<string> = hashPin('000000');

/**
 * Guarded success reset: if sibling requests locked the account meanwhile, do not wipe the lock or sign in.
 * Resets counters only while the account is not locked at `now`; otherwise reports the current lock.
 */
export async function claimLoginSuccess(
  db: DbOrTx,
  staffId: string,
  now: Date,
): Promise<{ ok: true } | { ok: false; lockedUntil: Date }> {
  const reset = await db
    .update(staff)
    .set({ failedPinAttempts: 0, lockedUntil: null })
    .where(and(eq(staff.id, staffId), or(isNull(staff.lockedUntil), lte(staff.lockedUntil, now))))
    .returning({ id: staff.id });
  if (reset.length > 0) return { ok: true };
  const [cur] = await db.select({ lockedUntil: staff.lockedUntil }).from(staff).where(eq(staff.id, staffId));
  return { ok: false, lockedUntil: cur?.lockedUntil ?? new Date(now.getTime() + AUTH.lockMinutes * 60_000) };
}

/**
 * A complete sign-in (every step the account has). After a quiet period with no lock it drops the lock escalation
 * back to the first level and closes the repeated-lock alerts.
 */
export async function noteCleanSignIn(db: DbOrTx, staffId: string, now = new Date()): Promise<void> {
  const quietSince = new Date(now.getTime() - AUTH.lockQuietHours * 3_600_000);
  const reset = await db
    .update(staff)
    .set({ lockCount: 0 })
    .where(and(eq(staff.id, staffId), gt(staff.lockCount, 0), or(isNull(staff.lastLockedAt), lte(staff.lastLockedAt, quietSince))))
    .returning({ id: staff.id });
  if (reset.length === 0) return;
  for (const role of LOCK_ALERT_ROLES) await completeActionItemsByDedupeKey(db, lockAlertKey(staffId, role));
}

/** Closes the repeated-lock alerts and resets the escalation, e.g. when an admin resets the person's PIN. */
export async function clearLockEscalation(db: DbOrTx, staffId: string, doneBy: string | null = null): Promise<void> {
  await db.update(staff).set({ lockCount: 0, lastLockedAt: null }).where(eq(staff.id, staffId));
  for (const role of LOCK_ALERT_ROLES) await completeActionItemsByDedupeKey(db, lockAlertKey(staffId, role), doneBy);
}

export async function loginWithPin(db: DbOrTx, input: LoginInput, now = new Date()): Promise<LoginResult> {
  const ip = input.ip ?? null;
  const mobile = normalizeMobile(input.mobile);
  const [row] = mobile ? await db.select().from(staff).where(eq(staff.mobile, mobile)).limit(1) : [];
  // I1: the attempt is counted (as a failure) before anything is checked, so parallel guesses cannot slip past.
  // The throttle answer is the same whatever the mobile number, so the lookup above reveals nothing.
  const claim = await claimAuthAttempt(db, { kind: 'PIN', ip, staffId: row?.id ?? null, now });
  if (!claim.ok) return { ok: false, reason: 'THROTTLED', retryAt: claim.retryAt };

  if (!row || !row.active || // 4-6 digits: legacy 4-digit PINs may exist; new PINs are 6 (validateNewPin).
    !/^\d{4,6}$/.test(input.pin)) {
    await verifyPin(await dummyHash, input.pin); // same timing as a real check
    await recordAudit(db, { actorStaffId: null, action: 'auth.login_failed', entityType: 'staff', entityId: row?.id ?? null, ip });
    return { ok: false, reason: 'INVALID' };
  }
  // C1: while locked the real PIN is never checked — not even to tell the person it was right — so a lock really stops
  // guessing and says nothing. Same timing as a real check; the generic answer says sign-in pauses after mistakes.
  if (row.lockedUntil && row.lockedUntil > now) {
    await verifyPin(await dummyHash, input.pin);
    await recordAudit(db, { actorStaffId: null, action: 'auth.login_failed', entityType: 'staff', entityId: row.id, ip });
    return { ok: false, reason: 'INVALID' };
  }
  if (!(await verifyPin(row.pinHash, input.pin))) {
    await registerFailure(db, row.id, now, ip);
    return { ok: false, reason: 'INVALID' };
  }
  // Sibling requests may have locked the account meanwhile: then this is a failure too, with the same answer.
  const claimed = await claimLoginSuccess(db, row.id, now);
  if (!claimed.ok) return { ok: false, reason: 'INVALID' };
  await settleAuthAttempt(db, claim.id, { ok: true });
  // With 2-step set up, the sign-in is complete only after the code (verifySessionMfa).
  if (row.totpEnabledAt === null) await noteCleanSignIn(db, row.id, now);
  const roles = await rolesOf(db, row.id);
  const token = await createSession(db, row.id, { mfaVerified: false, ip, userAgent: input.userAgent, deviceId: input.deviceId }, now);
  await recordAudit(db, { actorStaffId: row.id, action: 'auth.login', entityType: 'staff', entityId: row.id, ip });
  return {
    ok: true,
    token,
    staffId: row.id,
    mfaRequired: requiresMfa(roles),
    mfaEnrolled: row.totpEnabledAt !== null,
    mustChangePin: row.pinIsStarter,
  };
}

/** Plain-English lock message for someone who has already proved who they are (PIN-change, adding a device). */
export function lockedMessage(lockedUntil: Date, now: Date): string {
  const mins = Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 60_000));
  if (mins > 90) {
    const hours = Math.ceil(mins / 60);
    return `Too many wrong attempts. Your account is locked for ${hours} hours. Ask IT if you need help sooner.`;
  }
  return `Too many wrong attempts. Your account is locked for ${mins} ${mins === 1 ? 'minute' : 'minutes'}.`;
}

/** Lock length for the next lock, by how many times the account was locked since its last clean, quiet sign-in. */
export function lockMinutesFor(lockCount: number): number {
  const steps = AUTH.lockMinutesByLevel;
  return steps[Math.min(Math.max(lockCount, 0), steps.length - 1)]!;
}

/**
 * Counts a wrong PIN or 2FA code on its own counter (kind). Callers record the attempt row (auth_attempts) themselves.
 * One atomic statement increments and, on reaching AUTH.maxFailures, locks the account (15 min -> 1 h -> 24 h by
 * staff.lock_count) and resets the counter. An already-locked account is left untouched (LOCKED).
 * The second and later locks raise a My-actions alert for IT Admin and MD.
 */
export async function registerFailure(
  db: DbOrTx,
  staffId: string,
  now: Date,
  ip: string | null,
  kind: 'PIN' | 'TOTP' = 'PIN',
): Promise<LoginFailure> {
  // A TOTP lock resets only the TOTP counter; PIN failures carry over by design.
  const col = kind === 'TOTP' ? sql.raw('failed_totp_attempts') : sql.raw('failed_pin_attempts');
  // One WHEN per escalation level, from AUTH.lockMinutesByLevel; the last level repeats.
  const levels = AUTH.lockMinutesByLevel;
  const lockAt = (n: number) => new Date(now.getTime() + lockMinutesFor(n) * 60_000);
  const levelCase = sql`CASE ${sql.join(
    levels.slice(0, -1).map((_, i) => sql`WHEN s.lock_count <= ${i} THEN ${lockAt(i)}::timestamptz`),
    sql` `,
  )} ELSE ${lockAt(levels.length - 1)}::timestamptz END`;
  const reaches = sql`(o.locked_until IS NULL OR o.locked_until <= ${now}) AND s.${col} + 1 >= ${AUTH.maxFailures}`;
  const res = await db.execute(sql`
    UPDATE staff s SET
      ${col} = CASE
        WHEN o.locked_until > ${now} THEN s.${col}
        WHEN s.${col} + 1 >= ${AUTH.maxFailures} THEN 0
        ELSE s.${col} + 1 END,
      locked_until = CASE
        WHEN ${reaches} THEN ${levelCase}
        ELSE s.locked_until END,
      lock_count = CASE WHEN ${reaches} THEN LEAST(s.lock_count, 1000) + 1 ELSE s.lock_count END,
      last_locked_at = CASE WHEN ${reaches} THEN ${now}::timestamptz ELSE s.last_locked_at END
    FROM (SELECT id, locked_until FROM staff WHERE id = ${staffId} FOR UPDATE) o
    WHERE s.id = o.id
    RETURNING (o.locked_until IS NOT NULL AND o.locked_until > ${now}) AS was_locked,
              (s.locked_until IS NOT NULL AND s.locked_until > ${now}) AS is_locked,
              s.locked_until AS locked_until, s.lock_count AS lock_count, s.name AS name`);
  const u = res.rows[0] as
    | { was_locked: boolean; is_locked: boolean; locked_until: Date | string | null; lock_count: number; name: string }
    | undefined;
  if (u?.is_locked && u.locked_until) {
    const lockedUntil = new Date(u.locked_until);
    if (!u.was_locked) {
      // Nobody proved who they are, so there is no actor; the targeted account is the entity.
      await recordAudit(db, {
        actorStaffId: null, action: 'auth.locked', entityType: 'staff', entityId: staffId, ip,
        after: { lockCount: Number(u.lock_count), lockedUntil: lockedUntil.toISOString() },
      });
      if (Number(u.lock_count) >= 2) {
        for (const role of LOCK_ALERT_ROLES) {
          await createActionItem(db, {
            kind: 'security.repeatedLocks', assigneeRole: role, entityType: 'staff', entityId: staffId,
            href: `/admin/staff?open=${staffId}`, params: { name: u.name }, dedupeKey: lockAlertKey(staffId, role),
          });
        }
      }
    }
    return { ok: false, reason: 'LOCKED', lockedUntil };
  }
  await recordAudit(db, { actorStaffId: null, action: 'auth.login_failed', entityType: 'staff', entityId: staffId, ip });
  return { ok: false, reason: 'INVALID' };
}
