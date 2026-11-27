import { and, eq, isNull, lt, or, staff, type Db } from '@mmgc/db';
import { recordAudit } from '../audit';
import { decryptSecret, encryptSecret } from '../crypto';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { registerFailure } from './login';
import { hashPin, validateNewPin, verifyPin } from './pin';
import { markSessionMfaVerified, revokeAllSessions } from './sessions';
import { matchTotpStep, newTotpSecret, totpUri } from './totp';

async function loadStaff(db: Db, staffId: string) {
  const [row] = await db.select().from(staff).where(eq(staff.id, staffId)).limit(1);
  if (!row || !row.active) throw new NotFoundError();
  return row;
}

export async function beginTotpEnrollment(db: Db, staffId: string): Promise<{ secret: string; uri: string }> {
  const row = await loadStaff(db, staffId);
  if (row.totpEnabledAt) throw new ConflictError('2-step verification is already set up for this account.');
  const secret = newTotpSecret();
  await db.update(staff).set({ totpSecretEnc: encryptSecret(secret) }).where(eq(staff.id, staffId));
  return { secret, uri: totpUri(secret, `${row.name} (${row.mobile})`) };
}

export async function confirmTotpEnrollment(
  db: Db,
  input: { staffId: string; sessionId: string; code: string; now?: Date },
): Promise<void> {
  const row = await loadStaff(db, input.staffId);
  if (row.totpEnabledAt) throw new ConflictError('2-step verification is already set up for this account.');
  if (!row.totpSecretEnc) throw new ValidationError('Start the 2-step verification setup first.');
  const now = input.now ?? new Date();
  const step = matchTotpStep(decryptSecret(row.totpSecretEnc), input.code.trim(), now.getTime());
  if (step === null) {
    throw new ValidationError('That code is not right. Check the time on your phone and try the newest code.', {
      code: 'That code is not right',
    });
  }
  const updated = await db
    .update(staff)
    .set({ totpEnabledAt: now, totpLastStep: step })
    .where(and(eq(staff.id, input.staffId), isNull(staff.totpEnabledAt)))
    .returning({ id: staff.id });
  if (updated.length === 0) throw new ConflictError('2-step verification is already set up for this account.');
  await markSessionMfaVerified(db, input.sessionId);
  await recordAudit(db, { actorStaffId: input.staffId, action: 'auth.totp_enabled', entityType: 'staff', entityId: input.staffId });
}

export async function verifySessionMfa(
  db: Db,
  input: { staffId: string; sessionId: string; code: string; ip?: string | null; now?: Date },
): Promise<'OK' | 'INVALID' | 'LOCKED'> {
  const now = input.now ?? new Date();
  const row = await loadStaff(db, input.staffId);
  if (row.lockedUntil && row.lockedUntil > now) return 'LOCKED';
  if (!row.totpSecretEnc || !row.totpEnabledAt) return 'INVALID';
  const step = matchTotpStep(decryptSecret(row.totpSecretEnc), input.code.trim(), now.getTime());
  // Atomic replay guard: only the request that advances totp_last_step wins.
  const claimed =
    step === null
      ? []
      : await db
          .update(staff)
          .set({ totpLastStep: step, failedPinAttempts: 0 })
          .where(and(eq(staff.id, input.staffId), or(isNull(staff.totpLastStep), lt(staff.totpLastStep, step))))
          .returning({ id: staff.id });
  if (claimed.length === 0) {
    const r = await registerFailure(db, input.staffId, now, input.ip ?? null);
    return r.reason === 'LOCKED' ? 'LOCKED' : 'INVALID';
  }
  await markSessionMfaVerified(db, input.sessionId);
  await recordAudit(db, { actorStaffId: input.staffId, action: 'auth.mfa_verified', entityType: 'staff', entityId: input.staffId, ip: input.ip });
  return 'OK';
}

export async function changePin(
  db: Db,
  input: { staffId: string; sessionId: string; oldPin: string; newPin: string },
): Promise<void> {
  const row = await loadStaff(db, input.staffId);
  if (!(await verifyPin(row.pinHash, input.oldPin))) {
    throw new ValidationError('Your current PIN is not right.', { oldPin: 'Your current PIN is not right' });
  }
  const problem = validateNewPin(input.newPin);
  if (problem) throw new ValidationError(problem, { newPin: problem });
  if (input.newPin === input.oldPin) {
    throw new ValidationError('Choose a PIN different from the current one.', { newPin: 'Choose a different PIN' });
  }
  await db
    .update(staff)
    .set({ pinHash: await hashPin(input.newPin), pinIsStarter: false, updatedAt: new Date() })
    .where(eq(staff.id, input.staffId));
  await revokeAllSessions(db, input.staffId, input.sessionId);
  await recordAudit(db, { actorStaffId: input.staffId, action: 'auth.pin_changed', entityType: 'staff', entityId: input.staffId });
}
