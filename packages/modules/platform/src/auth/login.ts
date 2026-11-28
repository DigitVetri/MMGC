import { and, eq, isNull, lte, or, sql, staff, type Db } from '@mmgc/db';
import { normalizeMobile } from '@mmgc/domain';
import { recordAudit } from '../audit';
import { requiresMfa } from '../permissions';
import { hashPin, verifyPin } from './pin';
import { AUTH, createSession, rolesOf } from './sessions';

export interface LoginInput {
  mobile: string;
  pin: string;
  ip?: string | null;
  userAgent?: string | null;
}

export type LoginFailure = { ok: false; reason: 'INVALID' } | { ok: false; reason: 'LOCKED'; lockedUntil: Date };
export type LoginResult =
  | { ok: true; token: string; staffId: string; mfaRequired: boolean; mfaEnrolled: boolean; mustChangePin: boolean }
  | LoginFailure;

// Started at import so the first unknown-mobile request is not slower than later ones.
const dummyHash: Promise<string> = hashPin('000000');

/**
 * Guarded success reset: if sibling requests locked the account meanwhile, do not wipe the lock or sign in.
 * Resets counters only while the account is not locked at `now`; otherwise reports the current lock.
 */
export async function claimLoginSuccess(
  db: Db,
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

export async function loginWithPin(db: Db, input: LoginInput, now = new Date()): Promise<LoginResult> {
  const mobile = normalizeMobile(input.mobile);
  const [row] = mobile ? await db.select().from(staff).where(eq(staff.mobile, mobile)).limit(1) : [];
  if (!row || !row.active || // 4-6 digits: legacy 4-digit PINs may exist; new PINs are 6 (validateNewPin).
    !/^\d{4,6}$/.test(input.pin)) {
    await verifyPin(await dummyHash, input.pin); // same timing as a real check
    await recordAudit(db, {
      actorStaffId: null, action: 'auth.login_failed', entityType: 'staff', entityId: row?.id ?? null, ip: input.ip,
    });
    return { ok: false, reason: 'INVALID' };
  }
  if (row.lockedUntil && row.lockedUntil > now) return { ok: false, reason: 'LOCKED', lockedUntil: row.lockedUntil };
  if (!(await verifyPin(row.pinHash, input.pin))) return registerFailure(db, row.id, now, input.ip ?? null);

  const claim = await claimLoginSuccess(db, row.id, now);
  if (!claim.ok) return { ok: false, reason: 'LOCKED', lockedUntil: claim.lockedUntil };
  const roles = await rolesOf(db, row.id);
  const token = await createSession(db, row.id, { mfaVerified: false, ip: input.ip, userAgent: input.userAgent }, now);
  await recordAudit(db, { actorStaffId: row.id, action: 'auth.login', entityType: 'staff', entityId: row.id, ip: input.ip });
  return {
    ok: true,
    token,
    staffId: row.id,
    mfaRequired: requiresMfa(roles),
    mfaEnrolled: row.totpEnabledAt !== null,
    mustChangePin: row.pinIsStarter,
  };
}

/**
 * Counts a wrong PIN or 2FA code on its own counter (kind). One atomic statement increments and, on reaching AUTH.maxFailures,
 * locks the account and resets the counter. An already-locked account is left untouched (LOCKED).
 */
export async function registerFailure(
  db: Db,
  staffId: string,
  now: Date,
  ip: string | null,
  kind: 'PIN' | 'TOTP' = 'PIN',
): Promise<LoginFailure> {
  // A TOTP lock resets only the TOTP counter; PIN failures carry over by design.
  const col = kind === 'TOTP' ? sql.raw('failed_totp_attempts') : sql.raw('failed_pin_attempts');
  const newLock = new Date(now.getTime() + AUTH.lockMinutes * 60_000);
  const res = await db.execute(sql`
    UPDATE staff s SET
      ${col} = CASE
        WHEN o.locked_until > ${now} THEN s.${col}
        WHEN s.${col} + 1 >= ${AUTH.maxFailures} THEN 0
        ELSE s.${col} + 1 END,
      locked_until = CASE
        WHEN o.locked_until > ${now} THEN s.locked_until
        WHEN s.${col} + 1 >= ${AUTH.maxFailures} THEN ${newLock}::timestamptz
        ELSE s.locked_until END
    FROM (SELECT id, locked_until FROM staff WHERE id = ${staffId} FOR UPDATE) o
    WHERE s.id = o.id
    RETURNING (o.locked_until IS NOT NULL AND o.locked_until > ${now}) AS was_locked,
              (s.locked_until IS NOT NULL AND s.locked_until > ${now}) AS is_locked,
              s.locked_until AS locked_until`);
  const u = res.rows[0] as { was_locked: boolean; is_locked: boolean; locked_until: Date | string | null } | undefined;
  if (u?.is_locked && u.locked_until) {
    const lockedUntil = new Date(u.locked_until);
    if (!u.was_locked) {
      // Nobody proved who they are, so there is no actor; the targeted account is the entity.
      await recordAudit(db, { actorStaffId: null, action: 'auth.locked', entityType: 'staff', entityId: staffId, ip });
    }
    return { ok: false, reason: 'LOCKED', lockedUntil };
  }
  await recordAudit(db, { actorStaffId: null, action: 'auth.login_failed', entityType: 'staff', entityId: staffId, ip });
  return { ok: false, reason: 'INVALID' };
}
