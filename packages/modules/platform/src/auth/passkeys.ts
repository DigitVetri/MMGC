import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransportFuture, type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { and, authChallenges, desc, eq, gt, passkeys, staff, type DbOrTx } from '@mmgc/db';
import { isUuid } from '@mmgc/domain';
import { recordAudit } from '../audit';
import { NotFoundError, ValidationError } from '../errors';
import { requiresMfa } from '../permissions';
import { lockedMessage, noteCleanSignIn, registerFailure, type LoginResult } from './login';
import { verifyPin } from './pin';
import { createSession, revokeAllSessions, rolesOf } from './sessions';
import { claimAuthAttempt, claimPasskeyStart, ipKey, recordAuthAttempt, settleAuthAttempt } from './throttle';

export interface WebAuthnConfig {
  rpId: string;
  rpName: string;
  origin: string;
}

const CHALLENGE_MS = 5 * 60_000;
const REGISTER = 'passkey-register';
const LOGIN = 'passkey-login';

export async function listPasskeys(db: DbOrTx, staffId: string) {
  return db
    .select({ id: passkeys.id, deviceName: passkeys.deviceName, createdAt: passkeys.createdAt, lastUsedAt: passkeys.lastUsedAt })
    .from(passkeys)
    .where(eq(passkeys.staffId, staffId))
    .orderBy(desc(passkeys.createdAt));
}

/** Removes one of the person's own devices and signs out their other sessions (keeping `keepSessionId`). */
export async function removePasskey(db: DbOrTx, staffId: string, passkeyId: string, keepSessionId?: string, ip?: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    const removed = await tx
      .delete(passkeys)
      .where(and(eq(passkeys.id, passkeyId), eq(passkeys.staffId, staffId)))
      .returning({ id: passkeys.id });
    if (!removed.length) return;
    await revokeAllSessions(tx, staffId, keepSessionId);
    await recordAudit(tx, { actorStaffId: staffId, action: 'auth.passkey_removed', entityType: 'staff', entityId: staffId, ip });
  });
}

/**
 * Starts adding a device. D12: the person types their PIN again first (a wrong PIN counts towards the lock), so an
 * unattended signed-in browser cannot be given a new way in.
 */
export async function startPasskeyRegistration(
  db: DbOrTx,
  cfg: WebAuthnConfig,
  staffId: string,
  opts: { pin: string; ip?: string | null; now?: Date },
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const now = opts.now ?? new Date();
  const [s] = await db.select().from(staff).where(eq(staff.id, staffId));
  if (!s || !s.active) throw new NotFoundError();
  if (s.lockedUntil && s.lockedUntil > now) throw new ValidationError(lockedMessage(s.lockedUntil, now));
  if (!(await verifyPin(s.pinHash, opts.pin))) {
    await recordAuthAttempt(db, { kind: 'PIN', ip: opts.ip, staffId, ok: false, at: now });
    const r = await registerFailure(db, staffId, now, opts.ip ?? null, 'PIN');
    if (r.reason === 'LOCKED') {
      await revokeAllSessions(db, staffId);
      throw new ValidationError(lockedMessage(r.lockedUntil, now));
    }
    throw new ValidationError('Your PIN is not right.', { pin: 'Your PIN is not right' });
  }
  const existing = await db.select({ id: passkeys.id, transports: passkeys.transports }).from(passkeys).where(eq(passkeys.staffId, staffId));
  const options = await generateRegistrationOptions({
    rpName: cfg.rpName,
    rpID: cfg.rpId,
    userName: s.mobile,
    userDisplayName: s.name,
    userID: new TextEncoder().encode(s.id),
    attestationType: 'none',
    excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports as AuthenticatorTransportFuture[] })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  await db.delete(authChallenges).where(and(eq(authChallenges.staffId, staffId), eq(authChallenges.purpose, REGISTER)));
  await db.insert(authChallenges).values({
    purpose: REGISTER, challenge: options.challenge, staffId, expiresAt: new Date(Date.now() + CHALLENGE_MS),
  });
  return options;
}

export async function finishPasskeyRegistration(
  db: DbOrTx,
  cfg: WebAuthnConfig,
  input: { staffId: string; response: RegistrationResponseJSON; deviceName: string; defaultDeviceName?: string; ip?: string | null },
): Promise<void> {
  const [ch] = await db
    .delete(authChallenges)
    .where(and(eq(authChallenges.staffId, input.staffId), eq(authChallenges.purpose, REGISTER), gt(authChallenges.expiresAt, new Date())))
    .returning();
  if (!ch) throw new ValidationError('That took too long. Please try adding this device again.');
  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: ch.challenge,
      expectedOrigin: cfg.origin,
      expectedRPID: cfg.rpId,
      requireUserVerification: true,
    });
  } catch {
    throw new ValidationError('This device could not be added. Please try again.');
  }
  if (!verification.verified || !verification.registrationInfo) {
    throw new ValidationError('This device could not be added. Please try again.');
  }
  const { credential } = verification.registrationInfo;
  await db.insert(passkeys).values({
    id: credential.id,
    staffId: input.staffId,
    publicKey: Buffer.from(credential.publicKey).toString('base64url'),
    counter: credential.counter,
    transports: credential.transports ?? [],
    deviceName: input.deviceName.trim().slice(0, 60) || (input.defaultDeviceName ?? 'Device').slice(0, 60),
  });
  await recordAudit(db, { actorStaffId: input.staffId, action: 'auth.passkey_added', entityType: 'staff', entityId: input.staffId, ip: input.ip });
}

/**
 * Starts a passkey sign-in. Unauthenticated and it writes a challenge row, so it is throttled per IP and capped
 * overall (D9); throws RateLimitError when refused.
 */
export async function startPasskeyLogin(
  db: DbOrTx,
  cfg: WebAuthnConfig,
  opts: { ip?: string | null; now?: Date } = {},
): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
  const now = opts.now ?? new Date();
  await claimPasskeyStart(db, opts.ip, now); // counted before the challenge row is written (I1)
  const options = await generateAuthenticationOptions({ rpID: cfg.rpId, userVerification: 'required', allowCredentials: [] });
  const [row] = await db
    .insert(authChallenges)
    .values({ purpose: LOGIN, challenge: options.challenge, expiresAt: new Date(now.getTime() + CHALLENGE_MS) })
    .returning({ id: authChallenges.id });
  return { challengeId: row!.id, options };
}

export async function finishPasskeyLogin(
  db: DbOrTx,
  cfg: WebAuthnConfig,
  input: { challengeId: string; response: AuthenticationResponseJSON; ip?: string | null; userAgent?: string | null; deviceId?: string | null },
  now = new Date(),
): Promise<LoginResult> {
  const invalid = { ok: false as const, reason: 'INVALID' as const };
  const ip = input.ip ?? null;
  const claim = await claimAuthAttempt(db, { kind: 'PASSKEY', ip, now });
  // A known IP that is throttled stops here. Without a client IP the bucket is shared by the whole company, so a
  // *verified* passkey (cannot be guessed) still gets through; its outcome is recorded below either way.
  if (!claim.ok && ipKey(ip) !== null) return { ok: false, reason: 'THROTTLED', retryAt: claim.retryAt };
  const attemptId = claim.ok ? claim.id : null;
  // The claimed row already counts as a failure; name the account once it is known.
  const fail = async (staffId: string | null = null) => {
    if (attemptId) {
      if (staffId) await settleAuthAttempt(db, attemptId, { staffId });
    } else {
      await recordAuthAttempt(db, { kind: 'PASSKEY', ip, staffId, ok: false, at: now });
    }
    return invalid;
  };
  if (!isUuid(input.challengeId)) return fail();
  // Single use: delete the challenge whatever happens next.
  const [ch] = await db
    .delete(authChallenges)
    .where(and(eq(authChallenges.id, input.challengeId), eq(authChallenges.purpose, LOGIN), gt(authChallenges.expiresAt, now)))
    .returning();
  if (!ch) return fail();
  const [pk] = await db.select().from(passkeys).where(eq(passkeys.id, String(input.response?.id ?? ''))).limit(1);
  if (!pk) return fail();
  const [s] = await db.select().from(staff).where(eq(staff.id, pk.staffId)).limit(1);
  if (!s || !s.active) return fail(s?.id ?? null);
  let verified = false;
  let failure = 'verification_failed';
  let newCounter = pk.counter;
  try {
    const v = await verifyAuthenticationResponse({
      response: input.response,
      expectedChallenge: ch.challenge,
      expectedOrigin: cfg.origin,
      expectedRPID: cfg.rpId,
      credential: {
        id: pk.id,
        publicKey: new Uint8Array(Buffer.from(pk.publicKey, 'base64url')),
        counter: pk.counter,
        transports: pk.transports as AuthenticatorTransportFuture[],
      },
      requireUserVerification: true,
    });
    verified = v.verified;
    newCounter = v.authenticationInfo.newCounter;
  } catch (e) {
    verified = false;
    if (e instanceof Error && /counter/i.test(e.message)) failure = 'counter_regression';
  }
  if (!verified) {
    await recordAudit(db, { actorStaffId: null, action: 'auth.passkey_login_failed', entityType: 'staff', entityId: s.id, reason: failure, ip: input.ip });
    return fail(s.id);
  }
  // A verified passkey (this device + fingerprint / face) cannot be guessed, so a lock from PIN or code guesses does not
  // stop it; the lock stays in place for the PIN path.
  if (attemptId) await settleAuthAttempt(db, attemptId, { ok: true, staffId: s.id });
  else await recordAuthAttempt(db, { kind: 'PASSKEY', ip, staffId: s.id, ok: true, at: now });
  await noteCleanSignIn(db, s.id, now);
  await db.update(passkeys).set({ counter: newCounter, lastUsedAt: now }).where(eq(passkeys.id, pk.id));
  const roles = await rolesOf(db, s.id);
  const token = await createSession(db, s.id, { mfaVerified: true, ip: input.ip, userAgent: input.userAgent, deviceId: input.deviceId }, now);
  await recordAudit(db, { actorStaffId: s.id, action: 'auth.login_passkey', entityType: 'staff', entityId: s.id, ip: input.ip });
  return {
    ok: true, token, staffId: s.id, mfaRequired: requiresMfa(roles), mfaEnrolled: s.totpEnabledAt !== null, mustChangePin: s.pinIsStarter,
  };
}
