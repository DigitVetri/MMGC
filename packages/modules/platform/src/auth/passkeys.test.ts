import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog, authAttempts, authChallenges, eq, passkeys, sessions, staff, and, isNull } from '@mmgc/db';

vi.mock('@simplewebauthn/server', async (orig) => ({
  ...(await orig<typeof import('@simplewebauthn/server')>()),
  verifyRegistrationResponse: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));
import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';

import { makeStaff } from '../testing/fixtures';
import { createSession } from './sessions';
import { sha256Hex } from '../crypto';
import {
  THROTTLE, ValidationError, changePin, finishPasskeyLogin, loginWithPin, recordAuthAttempt, finishPasskeyRegistration, getSessionContext, listPasskeys, removePasskey,
  startPasskeyLogin, startPasskeyRegistration,
} from '../index';

const cfg = { rpId: 'localhost', rpName: 'MMGC-360', origin: 'http://localhost:3200' };
let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });
beforeEach(() => {
  vi.mocked(verifyRegistrationResponse).mockReset();
  vi.mocked(verifyAuthenticationResponse).mockReset();
});

const fakeRegistration = (id: string) =>
  ({ verified: true, registrationInfo: { credential: { id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ['internal'] } } }) as never;

async function register(staffId: string, credId: string) {
  await startPasskeyRegistration(t.db, cfg, staffId, { pin: '482915' });
  vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce(fakeRegistration(credId));
  await finishPasskeyRegistration(t.db, cfg, { staffId, response: { id: credId } as never, deviceName: 'Test phone' });
}

describe('passkey registration', () => {
  it('stores a verified credential and consumes the challenge', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const options = await startPasskeyRegistration(t.db, cfg, s.id, { pin: '482915' });
    expect(options.rp.id).toBe('localhost');
    expect(options.authenticatorSelection?.userVerification).toBe('required');
    vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce(fakeRegistration('cred-1'));
    await finishPasskeyRegistration(t.db, cfg, { staffId: s.id, response: { id: 'cred-1' } as never, deviceName: "Dheepak's phone" });
    expect((await listPasskeys(t.db, s.id)).map((p) => p.deviceName)).toEqual(["Dheepak's phone"]);
    expect(await t.db.select().from(authChallenges).where(eq(authChallenges.staffId, s.id))).toHaveLength(0);
  });

  it('rejects when there is no live challenge or verification fails', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await expect(finishPasskeyRegistration(t.db, cfg, { staffId: s.id, response: {} as never, deviceName: 'x' })).rejects.toThrow(ValidationError);
    await startPasskeyRegistration(t.db, cfg, s.id, { pin: '482915' });
    vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce({ verified: false } as never);
    await expect(finishPasskeyRegistration(t.db, cfg, { staffId: s.id, response: {} as never, deviceName: 'x' })).rejects.toThrow(ValidationError);
  });

  it('removes only your own passkey', async () => {
    const a = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const b = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await register(a.id, 'cred-a');
    await removePasskey(t.db, b.id, 'cred-a');
    expect(await listPasskeys(t.db, a.id)).toHaveLength(1);
    await removePasskey(t.db, a.id, 'cred-a');
    expect(await listPasskeys(t.db, a.id)).toHaveLength(0);
  });
});

describe('passkey login', () => {
  it('signs in, marks the session 2-step verified, updates the counter, single-use challenge', async () => {
    const s = await makeStaff(t.db, { roles: ['MD'], totpSecret: 'JBSWY3DPEHPK3PXP' });
    await register(s.id, 'cred-md');
    const { challengeId } = await startPasskeyLogin(t.db, cfg);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce({ verified: true, authenticationInfo: { newCounter: 7 } } as never);
    const r = await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-md' } as never });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ctx = await getSessionContext(t.db, r.token);
    expect(ctx?.mfaVerified).toBe(true);
    const [pk] = await t.db.select().from(passkeys).where(eq(passkeys.id, 'cred-md'));
    expect(pk!.counter).toBe(7);
    expect(pk!.lastUsedAt).not.toBeNull();
    const again = await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-md' } as never });
    expect(again).toEqual({ ok: false, reason: 'INVALID' });
  });

  it('refuses an unknown credential, a failed check and an inactive person', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await register(s.id, 'cred-x');
    let { challengeId } = await startPasskeyLogin(t.db, cfg);
    expect(await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'nope' } as never })).toEqual({ ok: false, reason: 'INVALID' });
    ({ challengeId } = await startPasskeyLogin(t.db, cfg));
    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce({ verified: false, authenticationInfo: { newCounter: 0 } } as never);
    expect(await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-x' } as never })).toEqual({ ok: false, reason: 'INVALID' });
    await t.db.update(staff).set({ active: false }).where(eq(staff.id, s.id));
    ({ challengeId } = await startPasskeyLogin(t.db, cfg));
    expect(await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-x' } as never })).toEqual({ ok: false, reason: 'INVALID' });
  });
});

describe('fix round 1: passkey hardening', () => {
  it('removePasskey revokes the other sessions but keeps the current one', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await register(s.id, 'cred-keep');
    const keepTok = await createSession(t.db, s.id, { mfaVerified: true });
    const otherTok = await createSession(t.db, s.id, { mfaVerified: true });
    await removePasskey(t.db, s.id, 'cred-keep', sha256Hex(keepTok));
    const live = await t.db.select().from(sessions).where(and(eq(sessions.staffId, s.id), isNull(sessions.revokedAt)));
    expect(live.map((r) => r.id)).toEqual([sha256Hex(keepTok)]);
    expect(live.some((r) => r.id === sha256Hex(otherTok))).toBe(false);
  });

  it('a failed assertion says nothing about a lock; a valid passkey signs in even while PIN guessing locked the account', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await register(s.id, 'cred-lock');
    await t.db.update(staff).set({ lockedUntil: new Date(Date.now() + 3_600_000) }).where(eq(staff.id, s.id));
    let { challengeId } = await startPasskeyLogin(t.db, cfg);
    vi.mocked(verifyAuthenticationResponse).mockRejectedValueOnce(new Error('bad signature'));
    expect(await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-lock' } as never })).toEqual({ ok: false, reason: 'INVALID' });
    ({ challengeId } = await startPasskeyLogin(t.db, cfg));
    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce({ verified: true, authenticationInfo: { newCounter: 1 } } as never);
    const r = await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-lock' } as never });
    // A passkey cannot be guessed (device + fingerprint / face), so a lock from PIN guesses does not stop it.
    expect(r).toMatchObject({ ok: true, mfaRequired: false });
    // The lock stays for the PIN path.
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
  });

  it('audits failed passkey sign-ins without secrets', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await register(s.id, 'cred-fail');
    let { challengeId } = await startPasskeyLogin(t.db, cfg);
    vi.mocked(verifyAuthenticationResponse).mockRejectedValueOnce(new Error('Response counter value 1 was lower than expected 5'));
    await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-fail' } as never });
    ({ challengeId } = await startPasskeyLogin(t.db, cfg));
    vi.mocked(verifyAuthenticationResponse).mockRejectedValueOnce(new Error('bad signature'));
    await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-fail' } as never });
    const rows = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'auth.passkey_login_failed'), eq(auditLog.entityId, s.id)));
    expect(rows.map((r) => r.reason).sort()).toEqual(['counter_regression', 'verification_failed']);
    expect(JSON.stringify(rows.map((r) => [r.before, r.after, r.reason]))).not.toContain('cred-fail');
  });

  it('uses the supplied default device name when the field is empty', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await startPasskeyRegistration(t.db, cfg, s.id, { pin: '482915' });
    vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce(fakeRegistration('cred-def'));
    await finishPasskeyRegistration(t.db, cfg, { staffId: s.id, response: { id: 'cred-def' } as never, deviceName: '  ', defaultDeviceName: 'Mera phone' });
    expect((await listPasskeys(t.db, s.id)).map((p) => p.deviceName)).toEqual(['Mera phone']);
  });
});

describe('audit IP', () => {
  it('adding and removing a device records the IP', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await startPasskeyRegistration(t.db, cfg, s.id, { pin: '482915' });
    vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce(fakeRegistration('cred-ip'));
    await finishPasskeyRegistration(t.db, cfg, { staffId: s.id, response: { id: 'cred-ip' } as never, deviceName: 'IP phone', ip: '192.0.2.50' });
    await removePasskey(t.db, s.id, 'cred-ip', undefined, '192.0.2.51');
    const rows = await t.db.select({ action: auditLog.action, ip: auditLog.ip }).from(auditLog).where(eq(auditLog.entityId, s.id));
    expect(Object.fromEntries(rows.map((r) => [r.action, r.ip]))).toEqual({ 'auth.passkey_added': '192.0.2.50', 'auth.passkey_removed': '192.0.2.51' });
  });
});

describe('D12: PIN before adding a device, PIN change removes devices', () => {
  it('asks for the PIN again before a device can be added; a wrong PIN counts as a failure', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await expect(startPasskeyRegistration(t.db, cfg, s.id, { pin: '111112' })).rejects.toThrow(/PIN is not right/);
    expect(await t.db.select().from(authChallenges).where(eq(authChallenges.staffId, s.id))).toHaveLength(0);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.failedPinAttempts).toBe(1);
    await expect(startPasskeyRegistration(t.db, cfg, s.id, { pin: s.pin })).resolves.toMatchObject({ rp: { id: 'localhost' } });
  });

  it('refuses while the account is locked, and locks after repeated wrong PINs', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    let err: unknown;
    for (let i = 0; i < 5; i++) err = await startPasskeyRegistration(t.db, cfg, s.id, { pin: '111112' }).catch((e) => e);
    expect((err as Error).message).toMatch(/locked/);
    await expect(startPasskeyRegistration(t.db, cfg, s.id, { pin: s.pin })).rejects.toThrow(/locked/);
  });

  it('changing the PIN removes every passkey', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await register(s.id, 'cred-d12');
    const token = await createSession(t.db, s.id, { mfaVerified: false });
    await changePin(t.db, { staffId: s.id, sessionId: sha256Hex(token), oldPin: s.pin, newPin: '583926' });
    expect(await listPasskeys(t.db, s.id)).toHaveLength(0);
    const rows = await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, s.id), eq(auditLog.action, 'auth.pin_changed')));
    expect(rows[0]!.after).toEqual({ passkeysRemoved: 1 });
  });
});

describe('unknown-IP bucket full (TRUSTED_PROXY_HOPS=0): a verified passkey still signs in', () => {
  // Last in this file: it fills the shared unknown-IP bucket for "now".
  it('starts and verified finishes are not paused by the sign-in throttle; failures are still recorded', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await register(s.id, 'cred-unknown-ip');
    for (let i = 0; i < THROTTLE.maxTargetsUnknownIp; i++) await recordAuthAttempt(t.db, { kind: 'PIN', ip: null, ok: false });
    expect(await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, ip: null })).toMatchObject({ ok: false, reason: 'THROTTLED' });

    let { challengeId } = await startPasskeyLogin(t.db, cfg, { ip: null });
    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce({ verified: true, authenticationInfo: { newCounter: 1 } } as never);
    expect(await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-unknown-ip' } as never, ip: null })).toMatchObject({ ok: true });

    ({ challengeId } = await startPasskeyLogin(t.db, cfg, { ip: null }));
    vi.mocked(verifyAuthenticationResponse).mockRejectedValueOnce(new Error('bad signature'));
    expect(await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-unknown-ip' } as never, ip: null })).toEqual({
      ok: false, reason: 'INVALID',
    });
    const rows = await t.db.select().from(authAttempts).where(and(eq(authAttempts.kind, 'PASSKEY'), eq(authAttempts.staffId, s.id)));
    expect(rows.map((r) => r.ok).sort()).toEqual([false, true]);
  });
});
