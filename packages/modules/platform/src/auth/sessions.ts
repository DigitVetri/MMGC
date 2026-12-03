import { and, eq, gt, isNull, ne, sessions, staff, staffRoles, type DbOrTx } from '@mmgc/db';
import type { Department, Role } from '@mmgc/domain';
import { randomBytes } from 'node:crypto';
import { randomToken, sha256Hex } from '../crypto';
import { requiresMfa, type Actor } from '../permissions';

export const AUTH = {
  maxFailures: 5,
  /** First lock length; later locks escalate (lockMinutesByLevel). */
  lockMinutes: 15,
  /** D9: lock length by staff.lock_count (locks since the last clean sign-in after a quiet period): 15 min, 1 h, 24 h. */
  lockMinutesByLevel: [15, 60, 24 * 60],
  /** A clean sign-in at least this long after the last lock resets the escalation. */
  lockQuietHours: 24,
  sessionAbsoluteHours: 12,
  sessionIdleMinutes: 120,
} as const;

export interface SessionStaff {
  id: string;
  name: string;
  mobile: string;
  branchId: string;
  department: Department;
  isDepartmentHead: boolean;
  pinIsStarter: boolean;
  totpEnabled: boolean;
}

export interface SessionContext {
  sessionId: string;
  /** Stage 4: the server-made device id stored with the session at sign-in (null for sessions from before Stage 4). */
  deviceId: string | null;
  staff: SessionStaff;
  roles: Role[];
  mfaVerified: boolean;
  mfaRequired: boolean;
}

/**
 * Stage 4: the server-made device id (cookie mmgc_device, set at sign-in — newDeviceId) — 16 to 64 URL-safe characters
 * (DB CHECK sessions_device_id). Anything else is ignored, so the session simply has no device id.
 */
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
export const isDeviceId = (v: unknown): v is string => typeof v === 'string' && DEVICE_ID_PATTERN.test(v);
/** A fresh device id: 24 random bytes, base64url (32 characters). */
export const newDeviceId = (): string => randomBytes(24).toString('base64url');

export async function rolesOf(db: DbOrTx, staffId: string): Promise<Role[]> {
  const rows = await db.select({ role: staffRoles.role }).from(staffRoles).where(eq(staffRoles.staffId, staffId));
  return rows.map((r) => r.role).sort();
}

export async function createSession(
  db: DbOrTx,
  staffId: string,
  opts: { mfaVerified: boolean; ip?: string | null; userAgent?: string | null; deviceId?: string | null },
  now = new Date(),
): Promise<string> {
  const token = randomToken();
  await db.insert(sessions).values({
    id: sha256Hex(token),
    staffId,
    mfaVerified: opts.mfaVerified,
    deviceId: isDeviceId(opts.deviceId) ? opts.deviceId : null,
    ip: opts.ip ?? null,
    userAgent: opts.userAgent?.slice(0, 300) ?? null,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + AUTH.sessionAbsoluteHours * 3_600_000),
  });
  return token;
}

export async function getSessionContext(db: DbOrTx, token: string, now = new Date()): Promise<SessionContext | null> {
  const id = sha256Hex(token);
  const [r] = await db
    .select({ s: sessions, st: staff })
    .from(sessions)
    .innerJoin(staff, eq(staff.id, sessions.staffId))
    .where(and(eq(sessions.id, id), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
    .limit(1);
  if (!r || !r.st.active) return null;
  const idleMs = now.getTime() - r.s.lastSeenAt.getTime();
  if (idleMs > AUTH.sessionIdleMinutes * 60_000) {
    await db.update(sessions).set({ revokedAt: now }).where(eq(sessions.id, id));
    return null;
  }
  if (idleMs > 60_000) await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, id));
  const roles = await rolesOf(db, r.st.id);
  return {
    sessionId: id,
    deviceId: r.s.deviceId ?? null,
    staff: {
      id: r.st.id,
      name: r.st.name,
      mobile: r.st.mobile,
      branchId: r.st.branchId,
      department: r.st.department,
      isDepartmentHead: r.st.isDepartmentHead,
      pinIsStarter: r.st.pinIsStarter,
      totpEnabled: r.st.totpEnabledAt !== null,
    },
    roles,
    mfaVerified: r.s.mfaVerified,
    mfaRequired: requiresMfa(roles),
  };
}

/** The actor for audited changes made in this session. Pass the request's client IP so audit rows record it. */
export function actorFromSession(ctx: SessionContext, ip: string | null = null): Actor {
  return { staffId: ctx.staff.id, roles: ctx.roles, branchId: ctx.staff.branchId, ip, sessionId: ctx.sessionId, deviceId: ctx.deviceId };
}

/** Marks a live session of exactly this staff member as 2-step verified. False if it is not theirs or not live. */
export async function markSessionMfaVerified(db: DbOrTx, sessionId: string, staffId: string, now = new Date()): Promise<boolean> {
  const rows = await db
    .update(sessions)
    .set({ mfaVerified: true })
    .where(and(eq(sessions.id, sessionId), eq(sessions.staffId, staffId), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
    .returning({ id: sessions.id });
  return rows.length > 0;
}

/**
 * Replaces a live session of this staff member with a fresh, 2-step-verified one (D10: a new token after 2-step, so a
 * token seen before the second step is worthless). The old row is revoked; the new one keeps its absolute expiry.
 * Returns the new token, or null when the session is not theirs or not live. Run it inside the caller's transaction.
 */
export async function rotateSessionAfterMfa(db: DbOrTx, sessionId: string, staffId: string, now = new Date()): Promise<string | null> {
  const [old] = await db
    .update(sessions)
    .set({ revokedAt: now })
    .where(and(eq(sessions.id, sessionId), eq(sessions.staffId, staffId), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
    .returning({ ip: sessions.ip, userAgent: sessions.userAgent, expiresAt: sessions.expiresAt, deviceId: sessions.deviceId });
  if (!old) return null;
  const token = randomToken();
  await db.insert(sessions).values({
    id: sha256Hex(token),
    staffId,
    mfaVerified: true,
    ip: old.ip,
    userAgent: old.userAgent,
    // Stage 4: the same phone keeps its device id through the 2-step rotation.
    deviceId: old.deviceId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: old.expiresAt,
  });
  return token;
}

/** Cheap pre-check that the session belongs to this staff member and is live. */
export async function sessionBelongsToStaff(db: DbOrTx, sessionId: string, staffId: string, now = new Date()): Promise<boolean> {
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.staffId, staffId), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
    .limit(1);
  return rows.length > 0;
}

export async function revokeSession(db: DbOrTx, token: string): Promise<void> {
  await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sha256Hex(token)));
}

export async function revokeAllSessions(db: DbOrTx, staffId: string, exceptSessionId?: string): Promise<void> {
  const conds = [eq(sessions.staffId, staffId), isNull(sessions.revokedAt)];
  if (exceptSessionId) conds.push(ne(sessions.id, exceptSessionId));
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(...conds));
}
