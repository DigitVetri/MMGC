import { and, eq, isNull, lt, lte, or, passkeys, sessions, staff, type DbOrTx } from '@mmgc/db';
import { recordAudit } from '../audit';
import { decryptSecret, encryptSecret } from '../crypto';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { lockedMessage, noteCleanSignIn, registerFailure } from './login';
import { hashPin, validateNewPin, verifyPin } from './pin';
import { revokeAllSessions, rotateSessionAfterMfa, sessionBelongsToStaff } from './sessions';
import { claimAuthAttempt, recordAuthAttempt, settleAuthAttempt } from './throttle';
import { matchTotpStep, newTotpSecret, totpUri } from './totp';

async function loadStaff(db: DbOrTx, staffId: string) {
  const [row] = await db.select().from(staff).where(eq(staff.id, staffId)).limit(1);
  if (!row || !row.active) throw new NotFoundError();
  return row;
}

export async function beginTotpEnrollment(
  db: DbOrTx,
  staffId: string,
  opts: { ip?: string | null } = {},
): Promise<{ secret: string; uri: string }> {
  const row = await loadStaff(db, staffId);
  const secret = newTotpSecret();
  // Only an account without 2-step enabled may (re)start setup; a concurrent enable makes this match nothing.
  const updated = await db
    .update(staff)
    .set({ totpSecretEnc: encryptSecret(secret) })
    .where(and(eq(staff.id, staffId), isNull(staff.totpEnabledAt)))
    .returning({ id: staff.id });
  if (updated.length === 0) throw new ConflictError('2-step verification is already set up for this account.');
  await recordAudit(db, { actorStaffId: staffId, action: 'auth.totp_setup_started', entityType: 'staff', entityId: staffId, ip: opts.ip });
  return { secret, uri: totpUri(secret, `${row.name} (${row.mobile})`) };
}

export async function confirmTotpEnrollment(
  db: DbOrTx,
  input: { staffId: string; sessionId: string; code: string; ip?: string | null; now?: Date },
): Promise<{ token: string }> {
  const row = await loadStaff(db, input.staffId);
  if (row.totpEnabledAt) throw new ConflictError('2-step verification is already set up for this account.');
  if (!row.totpSecretEnc) throw new ValidationError('Start the 2-step verification setup first.');
  const now = input.now ?? new Date();
  if (!(await sessionBelongsToStaff(db, input.sessionId, input.staffId, now))) {
    throw new ValidationError('Your session has ended. Please sign in again.');
  }
  const step = matchTotpStep(decryptSecret(row.totpSecretEnc), input.code.trim(), now.getTime());
  if (step === null) {
    throw new ValidationError('That code is not right. Check the time on your phone and try the newest code.', {
      code: 'That code is not right',
    });
  }
  // Enable, session rotation and audit commit together, so 2-step is never on without its audit row.
  return db.transaction(async (tx) => {
    // The enabled secret must be exactly the one the code was checked against.
    const updated = await tx
      .update(staff)
      .set({ totpEnabledAt: now, totpLastStep: step })
      .where(and(eq(staff.id, input.staffId), isNull(staff.totpEnabledAt), eq(staff.totpSecretEnc, row.totpSecretEnc!)))
      .returning({ id: staff.id });
    if (updated.length === 0) throw new ConflictError('2-step setup changed — please start again.');
    // The 2-step step is done: the browser gets a new token (the old one is revoked).
    const token = await rotateSessionAfterMfa(tx, input.sessionId, input.staffId, now);
    if (!token) throw new ValidationError('Your session has ended. Please sign in again.');
    await recordAudit(tx, {
      actorStaffId: input.staffId, action: 'auth.totp_enabled', entityType: 'staff', entityId: input.staffId, ip: input.ip,
    });
    return { token };
  });
}

export type MfaResult =
  /** Verified; `token` replaces the session token (the old one no longer works). */
  | { status: 'OK'; token: string }
  | { status: 'INVALID' }
  | { status: 'LOCKED'; lockedUntil: Date }
  /** Too many failed sign-ins from this IP (D9). */
  | { status: 'THROTTLED'; retryAt: Date };

export async function verifySessionMfa(
  db: DbOrTx,
  input: { staffId: string; sessionId: string; code: string; ip?: string | null; now?: Date },
): Promise<MfaResult> {
  const now = input.now ?? new Date();
  const ip = input.ip ?? null;
  const claim = await claimAuthAttempt(db, { kind: 'TOTP', ip, staffId: input.staffId, now });
  if (!claim.ok) return { status: 'THROTTLED', retryAt: claim.retryAt };
  const row = await loadStaff(db, input.staffId);
  if (row.lockedUntil && row.lockedUntil > now) return { status: 'LOCKED', lockedUntil: row.lockedUntil };
  if (!row.totpSecretEnc || !row.totpEnabledAt) return { status: 'INVALID' };
  if (!(await sessionBelongsToStaff(db, input.sessionId, input.staffId, now))) return { status: 'INVALID' };
  const step = matchTotpStep(decryptSecret(row.totpSecretEnc), input.code.trim(), now.getTime());
  // Atomic replay guard: only the request that advances totp_last_step wins, and never past a lock set in flight.
  const claimed =
    step === null
      ? []
      : await db
          .update(staff)
          .set({ totpLastStep: step, failedTotpAttempts: 0 })
          .where(
            and(
              eq(staff.id, input.staffId),
              or(isNull(staff.totpLastStep), lt(staff.totpLastStep, step)),
              or(isNull(staff.lockedUntil), lte(staff.lockedUntil, now)),
            ),
          )
          .returning({ id: staff.id });
  if (claimed.length === 0) {
    if (step !== null) {
      const [cur] = await db.select({ lockedUntil: staff.lockedUntil }).from(staff).where(eq(staff.id, input.staffId));
      if (cur?.lockedUntil && cur.lockedUntil > now) return { status: 'LOCKED', lockedUntil: cur.lockedUntil };
    }
    const r = await registerFailure(db, input.staffId, now, ip, 'TOTP');
    return r.reason === 'LOCKED' ? { status: 'LOCKED', lockedUntil: r.lockedUntil } : { status: 'INVALID' };
  }
  const token = await db.transaction(async (tx) => {
    const fresh = await rotateSessionAfterMfa(tx, input.sessionId, input.staffId, now);
    if (!fresh) return null;
    await settleAuthAttempt(tx, claim.id, { ok: true });
    await noteCleanSignIn(tx, input.staffId, now);
    await recordAudit(tx, { actorStaffId: input.staffId, action: 'auth.mfa_verified', entityType: 'staff', entityId: input.staffId, ip });
    return fresh;
  });
  return token ? { status: 'OK', token } : { status: 'INVALID' };
}

export async function changePin(
  db: DbOrTx,
  input: { staffId: string; sessionId: string; oldPin: string; newPin: string; ip?: string | null; now?: Date },
): Promise<void> {
  const now = input.now ?? new Date();
  const row = await loadStaff(db, input.staffId);
  if (row.lockedUntil && row.lockedUntil > now) throw new ValidationError(lockedMessage(row.lockedUntil, now));
  const [sess] = await db.select().from(sessions).where(eq(sessions.id, input.sessionId)).limit(1);
  if (!sess || sess.staffId !== input.staffId || sess.revokedAt !== null || sess.expiresAt <= now) {
    throw new ValidationError('Your session has ended. Please sign in again.');
  }
  if (row.totpEnabledAt && !sess.mfaVerified) {
    throw new ValidationError('Finish 2-step verification before changing your PIN.');
  }
  if (!(await verifyPin(row.pinHash, input.oldPin))) {
    await recordAuthAttempt(db, { kind: 'PIN', ip: input.ip, staffId: input.staffId, ok: false, at: now });
    const r = await registerFailure(db, input.staffId, now, input.ip ?? null, 'PIN');
    if (r.reason === 'LOCKED') {
      await revokeAllSessions(db, input.staffId);
      throw new ValidationError(lockedMessage(r.lockedUntil, now));
    }
    throw new ValidationError('Your current PIN is not right.', { oldPin: 'Your current PIN is not right' });
  }
  const problem = validateNewPin(input.newPin);
  if (problem) throw new ValidationError(problem, { newPin: problem });
  if (input.newPin === input.oldPin) {
    throw new ValidationError('Choose a PIN different from the current one.', { newPin: 'Choose a different PIN' });
  }
  const newHash = await hashPin(input.newPin);
  // PIN, sessions, devices and the audit row change together (D12: no window where the new PIN works but an old device
  // added with the old PIN still does).
  await db.transaction(async (tx) => {
    // Compare-and-swap on the hash we verified, so a concurrent change cannot be silently overwritten.
    const updated = await tx
      .update(staff)
      .set({ pinHash: newHash, pinIsStarter: false, updatedAt: now })
      .where(and(eq(staff.id, input.staffId), eq(staff.pinHash, row.pinHash)))
      .returning({ id: staff.id });
    if (updated.length === 0) throw new ConflictError('Your PIN was just changed elsewhere. Sign in again.');
    await revokeAllSessions(tx, input.staffId, input.sessionId);
    const removed = await tx.delete(passkeys).where(eq(passkeys.staffId, input.staffId)).returning({ id: passkeys.id });
    await recordAudit(tx, {
      actorStaffId: input.staffId, action: 'auth.pin_changed', entityType: 'staff', entityId: input.staffId, ip: input.ip,
      after: { passkeysRemoved: removed.length },
    });
  });
}
