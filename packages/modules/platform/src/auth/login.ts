import { eq, sql, staff, type Db } from '@mmgc/db';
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

let dummyHash: Promise<string> | undefined;
const dummy = () => (dummyHash ??= hashPin('000000'));

export async function loginWithPin(db: Db, input: LoginInput, now = new Date()): Promise<LoginResult> {
  const mobile = normalizeMobile(input.mobile);
  const [row] = mobile ? await db.select().from(staff).where(eq(staff.mobile, mobile)).limit(1) : [];
  if (!row || !row.active || !/^\d{4,6}$/.test(input.pin)) {
    await verifyPin(await dummy(), input.pin); // same timing as a real check
    await recordAudit(db, {
      actorStaffId: null, action: 'auth.login_failed', entityType: 'staff', entityId: row?.id ?? null, ip: input.ip,
    });
    return { ok: false, reason: 'INVALID' };
  }
  if (row.lockedUntil && row.lockedUntil > now) return { ok: false, reason: 'LOCKED', lockedUntil: row.lockedUntil };
  if (!(await verifyPin(row.pinHash, input.pin))) return registerFailure(db, row.id, now, input.ip ?? null);

  await db.update(staff).set({ failedPinAttempts: 0, lockedUntil: null }).where(eq(staff.id, row.id));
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

/** Counts a wrong PIN or 2FA code. Locks the account after AUTH.maxFailures. */
export async function registerFailure(db: Db, staffId: string, now: Date, ip: string | null): Promise<LoginFailure> {
  const [u] = await db
    .update(staff)
    .set({ failedPinAttempts: sql`${staff.failedPinAttempts} + 1` })
    .where(eq(staff.id, staffId))
    .returning({ attempts: staff.failedPinAttempts });
  if ((u?.attempts ?? 0) >= AUTH.maxFailures) {
    const lockedUntil = new Date(now.getTime() + AUTH.lockMinutes * 60_000);
    await db.update(staff).set({ failedPinAttempts: 0, lockedUntil }).where(eq(staff.id, staffId));
    await recordAudit(db, { actorStaffId: staffId, action: 'auth.locked', entityType: 'staff', entityId: staffId, ip });
    return { ok: false, reason: 'LOCKED', lockedUntil };
  }
  await recordAudit(db, { actorStaffId: staffId, action: 'auth.login_failed', entityType: 'staff', entityId: staffId, ip });
  return { ok: false, reason: 'INVALID' };
}
