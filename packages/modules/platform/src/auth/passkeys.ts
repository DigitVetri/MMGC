import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransportFuture, type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { and, authChallenges, desc, eq, gt, passkeys, staff, type Db } from '@mmgc/db';
import { recordAudit } from '../audit';
import { NotFoundError, ValidationError } from '../errors';
import { requiresMfa } from '../permissions';
import type { LoginResult } from './login';
import { createSession, rolesOf } from './sessions';

export interface WebAuthnConfig {
  rpId: string;
  rpName: string;
  origin: string;
}

const CHALLENGE_MS = 5 * 60_000;
const REGISTER = 'passkey-register';
const LOGIN = 'passkey-login';

export async function listPasskeys(db: Db, staffId: string) {
  return db
    .select({ id: passkeys.id, deviceName: passkeys.deviceName, createdAt: passkeys.createdAt, lastUsedAt: passkeys.lastUsedAt })
    .from(passkeys)
    .where(eq(passkeys.staffId, staffId))
    .orderBy(desc(passkeys.createdAt));
}

export async function removePasskey(db: Db, staffId: string, passkeyId: string): Promise<void> {
  const removed = await db
    .delete(passkeys)
    .where(and(eq(passkeys.id, passkeyId), eq(passkeys.staffId, staffId)))
    .returning({ id: passkeys.id });
  if (removed.length) {
    await recordAudit(db, { actorStaffId: staffId, action: 'auth.passkey_removed', entityType: 'staff', entityId: staffId });
  }
}

export async function startPasskeyRegistration(db: Db, cfg: WebAuthnConfig, staffId: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const [s] = await db.select().from(staff).where(eq(staff.id, staffId));
  if (!s || !s.active) throw new NotFoundError();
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
  db: Db,
  cfg: WebAuthnConfig,
  input: { staffId: string; response: RegistrationResponseJSON; deviceName: string },
): Promise<void> {
  const [ch] = await db
    .select()
    .from(authChallenges)
    .where(and(eq(authChallenges.staffId, input.staffId), eq(authChallenges.purpose, REGISTER), gt(authChallenges.expiresAt, new Date())))
    .orderBy(desc(authChallenges.createdAt))
    .limit(1);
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
  } finally {
    await db.delete(authChallenges).where(eq(authChallenges.id, ch.id));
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
    deviceName: input.deviceName.trim().slice(0, 60) || 'Device',
  });
  await recordAudit(db, { actorStaffId: input.staffId, action: 'auth.passkey_added', entityType: 'staff', entityId: input.staffId });
}

export async function startPasskeyLogin(db: Db, cfg: WebAuthnConfig): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
  const options = await generateAuthenticationOptions({ rpID: cfg.rpId, userVerification: 'required', allowCredentials: [] });
  const [row] = await db
    .insert(authChallenges)
    .values({ purpose: LOGIN, challenge: options.challenge, expiresAt: new Date(Date.now() + CHALLENGE_MS) })
    .returning({ id: authChallenges.id });
  return { challengeId: row!.id, options };
}

export async function finishPasskeyLogin(
  db: Db,
  cfg: WebAuthnConfig,
  input: { challengeId: string; response: AuthenticationResponseJSON; ip?: string | null; userAgent?: string | null },
  now = new Date(),
): Promise<LoginResult> {
  const invalid = { ok: false as const, reason: 'INVALID' as const };
  if (!/^[0-9a-f-]{36}$/i.test(input.challengeId)) return invalid;
  // Single use: delete the challenge whatever happens next.
  const [ch] = await db
    .delete(authChallenges)
    .where(and(eq(authChallenges.id, input.challengeId), eq(authChallenges.purpose, LOGIN), gt(authChallenges.expiresAt, now)))
    .returning();
  if (!ch) return invalid;
  const [pk] = await db.select().from(passkeys).where(eq(passkeys.id, String(input.response?.id ?? ''))).limit(1);
  if (!pk) return invalid;
  const [s] = await db.select().from(staff).where(eq(staff.id, pk.staffId)).limit(1);
  if (!s || !s.active) return invalid;
  if (s.lockedUntil && s.lockedUntil > now) return { ok: false, reason: 'LOCKED', lockedUntil: s.lockedUntil };
  let verified = false;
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
  } catch {
    verified = false;
  }
  if (!verified) return invalid;
  await db.update(passkeys).set({ counter: newCounter, lastUsedAt: now }).where(eq(passkeys.id, pk.id));
  const roles = await rolesOf(db, s.id);
  const token = await createSession(db, s.id, { mfaVerified: true, ip: input.ip, userAgent: input.userAgent }, now);
  await recordAudit(db, { actorStaffId: s.id, action: 'auth.login_passkey', entityType: 'staff', entityId: s.id, ip: input.ip });
  return {
    ok: true, token, staffId: s.id, mfaRequired: requiresMfa(roles), mfaEnrolled: s.totpEnabledAt !== null, mustChangePin: s.pinIsStarter,
  };
}
