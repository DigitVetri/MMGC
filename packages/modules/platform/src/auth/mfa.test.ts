import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authenticator } from 'otplib';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { eq, sessions, staff } from '@mmgc/db';
import { makeStaff } from '../testing/fixtures';
import { markSessionMfaVerified } from './sessions';
import {
  AUTH, ConflictError, ValidationError, beginTotpEnrollment, changePin, confirmTotpEnrollment, getSessionContext, loginWithPin,
  verifySessionMfa,
} from '../index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

const codeAt = (secret: string, ms: number) => authenticator.clone({ epoch: ms }).generate(secret);

async function signIn(mobile: string, pin: string) {
  const r = await loginWithPin(t.db, { mobile, pin });
  if (!r.ok) throw new Error('login failed');
  const ctx = (await getSessionContext(t.db, r.token))!;
  return { token: r.token, sessionId: ctx.sessionId };
}

describe('TOTP enrollment', () => {
  it('enrolls with a correct code and marks the session verified', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    const { token, sessionId } = await signIn(md.mobile, md.pin);
    const { secret, uri } = await beginTotpEnrollment(t.db, md.id);
    expect(uri).toContain('otpauth://totp/');
    expect(uri).toContain('MMGC-360');
    const now = Date.now();
    const { token: fresh } = await confirmTotpEnrollment(t.db, { staffId: md.id, sessionId, code: codeAt(secret, now), now: new Date(now) });
    // D10: the token is rotated after the 2-step step; the old one is dead.
    expect(fresh).not.toBe(token);
    expect(await getSessionContext(t.db, token)).toBeNull();
    const ctx = await getSessionContext(t.db, fresh);
    expect(ctx?.mfaVerified).toBe(true);
    expect(ctx?.staff.totpEnabled).toBe(true);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, md.id));
    expect(row!.totpSecretEnc).not.toContain(secret);
  });

  it('rejects a wrong code during enrollment', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    const { sessionId } = await signIn(md.mobile, md.pin);
    await beginTotpEnrollment(t.db, md.id);
    await expect(confirmTotpEnrollment(t.db, { staffId: md.id, sessionId, code: '000000' })).rejects.toThrow(ValidationError);
  });
});

describe('TOTP enrollment races and guards', () => {
  it('rejects confirm and begin when already enrolled', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    const { sessionId } = await signIn(md.mobile, md.pin);
    const { secret } = await beginTotpEnrollment(t.db, md.id);
    const now = Date.now();
    await confirmTotpEnrollment(t.db, { staffId: md.id, sessionId, code: codeAt(secret, now), now: new Date(now) });
    await expect(
      confirmTotpEnrollment(t.db, { staffId: md.id, sessionId, code: codeAt(secret, now + 30_000), now: new Date(now + 30_000) }),
    ).rejects.toThrow(ConflictError);
    await expect(beginTotpEnrollment(t.db, md.id)).rejects.toThrow(ConflictError);
  });

  it('does not let the enrollment code be replayed into verifySessionMfa', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    const a = await signIn(md.mobile, md.pin);
    const { secret } = await beginTotpEnrollment(t.db, md.id);
    const now = Date.now();
    const code = codeAt(secret, now);
    await confirmTotpEnrollment(t.db, { staffId: md.id, sessionId: a.sessionId, code, now: new Date(now) });
    const b = await signIn(md.mobile, md.pin);
    expect(await verifySessionMfa(t.db, { staffId: md.id, sessionId: b.sessionId, code, now: new Date(now) })).toEqual({ status: 'INVALID' });
  });

  it('fails enrollment when the pending secret was replaced before confirming (code no longer matches)', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    const { sessionId } = await signIn(md.mobile, md.pin);
    const { secret } = await beginTotpEnrollment(t.db, md.id);
    const now = Date.now();
    const code = codeAt(secret, now);
    // Simulate a concurrent restart of setup swapping the secret between check and enable.
    const { encryptSecret } = await import('../crypto');
    const spy = encryptSecret('JBSWY3DPEHPK3PXP');
    await t.db.update(staff).set({ totpSecretEnc: spy }).where(eq(staff.id, md.id));
    await expect(confirmTotpEnrollment(t.db, { staffId: md.id, sessionId, code, now: new Date(now) })).rejects.toThrow(ValidationError);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, md.id));
    expect(row!.totpEnabledAt).toBeNull();
  });

  it('refuses to mark a session of another staff member verified', async () => {
    const a = await makeStaff(t.db, { roles: ['MD'] });
    const b = await makeStaff(t.db, { roles: ['MD'] });
    const sa = await signIn(a.mobile, a.pin);
    expect(await markSessionMfaVerified(t.db, sa.sessionId, b.id)).toBe(false);
    const [s] = await t.db.select().from(sessions).where(eq(sessions.id, sa.sessionId));
    expect(s!.mfaVerified).toBe(false);
    expect(await markSessionMfaVerified(t.db, sa.sessionId, a.id)).toBe(true);
  });

  it('fails verification for a session that belongs to someone else', async () => {
    const a = await makeStaff(t.db, { roles: ['MD'], totpSecret: 'JBSWY3DPEHPK3PXP' });
    const b = await makeStaff(t.db, { roles: ['MD'] });
    const sb = await signIn(b.mobile, b.pin);
    const now = Date.now();
    expect(
      await verifySessionMfa(t.db, { staffId: a.id, sessionId: sb.sessionId, code: codeAt('JBSWY3DPEHPK3PXP', now), now: new Date(now) }),
    ).toEqual({ status: 'INVALID' });
  });
});

describe('verifySessionMfa', () => {
  const secret = 'JBSWY3DPEHPK3PXP';

  it('accepts a valid code once and rejects a replay', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const { sessionId } = await signIn(md.mobile, md.pin);
    const now = Date.now();
    const code = codeAt(secret, now);
    const ok = await verifySessionMfa(t.db, { staffId: md.id, sessionId, code, now: new Date(now) });
    expect(ok).toMatchObject({ status: 'OK', token: expect.any(String) });
    const ctx = await getSessionContext(t.db, (ok as { token: string }).token);
    expect(ctx?.mfaVerified).toBe(true);
    const second = await signIn(md.mobile, md.pin);
    expect(await verifySessionMfa(t.db, { staffId: md.id, sessionId: second.sessionId, code, now: new Date(now) })).toEqual({ status: 'INVALID' });
  });

  it('lets exactly one of two concurrent requests with the same code succeed', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const a = await signIn(md.mobile, md.pin);
    const b = await signIn(md.mobile, md.pin);
    const now = Date.now();
    const code = codeAt(secret, now);
    const results = await Promise.all([
      verifySessionMfa(t.db, { staffId: md.id, sessionId: a.sessionId, code, now: new Date(now) }),
      verifySessionMfa(t.db, { staffId: md.id, sessionId: b.sessionId, code, now: new Date(now) }),
    ]);
    expect(results.filter((r) => r.status === 'OK')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'INVALID')).toHaveLength(1);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, md.id));
    expect(row!.failedTotpAttempts).toBe(1);
  });

  it('locks after repeated wrong codes', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const { sessionId } = await signIn(md.mobile, md.pin);
    let last = '';
    for (let i = 0; i < AUTH.maxFailures; i++) last = (await verifySessionMfa(t.db, { staffId: md.id, sessionId, code: '000000' })).status;
    expect(last).toBe('LOCKED');
  });
});

describe('session rotation after 2-step (D10)', () => {
  const secret = 'JBSWY3DPEHPK3PXP';

  it('issues a new token, revokes the old one and keeps the absolute expiry', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const { token, sessionId } = await signIn(md.mobile, md.pin);
    const [before] = await t.db.select().from(sessions).where(eq(sessions.id, sessionId));
    const now = Date.now();
    const r = await verifySessionMfa(t.db, { staffId: md.id, sessionId, code: codeAt(secret, now), now: new Date(now), ip: '192.0.2.9' });
    if (r.status !== 'OK') throw new Error('2-step failed');
    expect(r.token).not.toBe(token);
    expect(await getSessionContext(t.db, token)).toBeNull();
    const fresh = (await getSessionContext(t.db, r.token))!;
    expect(fresh.mfaVerified).toBe(true);
    const [after] = await t.db.select().from(sessions).where(eq(sessions.id, fresh.sessionId));
    expect(after!.expiresAt).toEqual(before!.expiresAt);
    expect(after!.staffId).toBe(md.id);
  });

  it('a revoked session cannot be verified (no token comes back)', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const { sessionId } = await signIn(md.mobile, md.pin);
    await t.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sessionId));
    const now = Date.now();
    expect(await verifySessionMfa(t.db, { staffId: md.id, sessionId, code: codeAt(secret, now), now: new Date(now) })).toEqual({ status: 'INVALID' });
  });

  it('a successful code after a quiet period resets the lock escalation', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const long = new Date(Date.now() - (AUTH.lockQuietHours + 2) * 3_600_000);
    await t.db.update(staff).set({ lockCount: 2, lastLockedAt: long }).where(eq(staff.id, md.id));
    const { sessionId } = await signIn(md.mobile, md.pin);
    const now = Date.now();
    expect((await verifySessionMfa(t.db, { staffId: md.id, sessionId, code: codeAt(secret, now), now: new Date(now) })).status).toBe('OK');
    const [row] = await t.db.select().from(staff).where(eq(staff.id, md.id));
    expect(row!.lockCount).toBe(0);
  });
});

describe('2-step failure counter', () => {
  const secret = 'JBSWY3DPEHPK3PXP';

  it('is not reset by a correct PIN login, so alternating cannot brute-force', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    let last = '';
    for (let round = 0; round < 2; round++) {
      const { sessionId } = await signIn(md.mobile, md.pin).catch(() => ({ sessionId: '' }));
      for (let i = 0; i < 4; i++) {
        if (last === 'LOCKED') break;
        last = (await verifySessionMfa(t.db, { staffId: md.id, sessionId, code: '000000' })).status;
      }
    }
    expect(last).toBe('LOCKED');
    expect(await loginWithPin(t.db, { mobile: md.mobile, pin: md.pin })).toMatchObject({ ok: false, reason: 'LOCKED' });
  });

  it('returns LOCKED for a valid code on a locked account', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const { sessionId } = await signIn(md.mobile, md.pin);
    for (let i = 0; i < AUTH.maxFailures; i++) await verifySessionMfa(t.db, { staffId: md.id, sessionId, code: '000000' });
    const now = Date.now();
    expect(await verifySessionMfa(t.db, { staffId: md.id, sessionId, code: codeAt(secret, now), now: new Date(now) })).toMatchObject({
      status: 'LOCKED', lockedUntil: expect.any(Date),
    });
  });
});

describe('changePin', () => {
  it('locks the account and revokes all sessions after repeated wrong old PINs', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const a = await signIn(s.mobile, s.pin);
    let err: unknown;
    for (let i = 0; i < AUTH.maxFailures; i++) {
      err = await changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: '111112', newPin: '583926' }).catch((e) => e);
    }
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toMatch(/locked/);
    expect(await getSessionContext(t.db, a.token)).toBeNull();
    await expect(
      changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: s.pin, newPin: '583926' }),
    ).rejects.toThrow(/locked/);
  });

  it('changes a starter PIN and signs out other sessions', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'], starter: true });
    const a = await signIn(s.mobile, s.pin);
    const b = await signIn(s.mobile, s.pin);
    await changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: s.pin, newPin: '583926' });
    expect(await getSessionContext(t.db, a.token)).not.toBeNull();
    expect(await getSessionContext(t.db, b.token)).toBeNull();
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.pinIsStarter).toBe(false);
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: '583926' })).ok).toBe(true);
  });

  it('rejects a wrong current PIN, a weak PIN and the same PIN', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const a = await signIn(s.mobile, s.pin);
    await expect(changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: '111112', newPin: '583926' })).rejects.toThrow(/current PIN/);
    await expect(changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: s.pin, newPin: '123456' })).rejects.toThrow(/sequence/);
    await expect(changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: s.pin, newPin: s.pin })).rejects.toThrow(/different/);
  });
});

describe('changePin session requirements', () => {
  const secret = 'JBSWY3DPEHPK3PXP';
  const NEW = '583926';

  it('refuses from an unverified session of a 2-step account, then allows after verification', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const a = await signIn(md.mobile, md.pin);
    await expect(changePin(t.db, { staffId: md.id, sessionId: a.sessionId, oldPin: md.pin, newPin: NEW })).rejects.toThrow(
      'Finish 2-step verification before changing your PIN.',
    );
    expect((await loginWithPin(t.db, { mobile: md.mobile, pin: md.pin })).ok).toBe(true);
    expect((await loginWithPin(t.db, { mobile: md.mobile, pin: NEW })).ok).toBe(false);
    const now = Date.now();
    const ok = await verifySessionMfa(t.db, { staffId: md.id, sessionId: a.sessionId, code: codeAt(secret, now), now: new Date(now) });
    if (ok.status !== 'OK') throw new Error('2-step failed');
    const verified = (await getSessionContext(t.db, ok.token))!;
    await changePin(t.db, { staffId: md.id, sessionId: verified.sessionId, oldPin: md.pin, newPin: NEW });
    expect((await loginWithPin(t.db, { mobile: md.mobile, pin: NEW })).ok).toBe(true);
  });

  it('refuses with a revoked session', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const a = await signIn(s.mobile, s.pin);
    await t.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, a.sessionId));
    await expect(changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: s.pin, newPin: NEW })).rejects.toThrow(
      'Your session has ended. Please sign in again.',
    );
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin })).ok).toBe(true);
  });

  it('refuses with another staff member\'s session', async () => {
    const a = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const b = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const sb = await signIn(b.mobile, b.pin);
    await expect(changePin(t.db, { staffId: a.id, sessionId: sb.sessionId, oldPin: a.pin, newPin: NEW })).rejects.toThrow(
      'Your session has ended. Please sign in again.',
    );
  });

  it('refuses with an expired session (injected now)', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const a = await signIn(s.mobile, s.pin);
    const later = new Date(Date.now() + (AUTH.sessionAbsoluteHours + 1) * 3_600_000);
    await expect(changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: s.pin, newPin: NEW, now: later })).rejects.toThrow(
      'Your session has ended',
    );
  });
});
