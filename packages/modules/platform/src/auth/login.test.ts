import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog, eq, sessions, staff } from '@mmgc/db';
import { registerFailure } from './login';
import { generateStarterPin, validateNewPin } from './pin';
import { makeStaff } from '../testing/fixtures';
import { AUTH, getSessionContext, loginWithPin, revokeSession, sha256Hex } from '../index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('loginWithPin', () => {
  it('signs in with the right PIN and creates a hashed session', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const r = await loginWithPin(t.db, { mobile: `+91 ${s.mobile}`, pin: s.pin });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.mfaRequired).toBe(false);
    expect(r.mustChangePin).toBe(false);
    const [row] = await t.db.select().from(sessions).where(eq(sessions.id, sha256Hex(r.token)));
    expect(row).toBeDefined();
    const ctx = await getSessionContext(t.db, r.token);
    expect(ctx?.staff.id).toBe(s.id);
    expect(ctx?.roles).toEqual(['COLLECTION']);
  });

  it('flags 2FA for an MD and a starter PIN', async () => {
    const s = await makeStaff(t.db, { roles: ['MD'], starter: true });
    const r = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin });
    expect(r).toMatchObject({ ok: true, mfaRequired: true, mfaEnrolled: false, mustChangePin: true });
  });

  it('rejects unknown, inactive and malformed logins with the same answer', async () => {
    const inactive = await makeStaff(t.db, { roles: ['COLLECTION'], active: false });
    expect(await loginWithPin(t.db, { mobile: '9999999999', pin: '482915' })).toEqual({ ok: false, reason: 'INVALID' });
    expect(await loginWithPin(t.db, { mobile: inactive.mobile, pin: inactive.pin })).toEqual({ ok: false, reason: 'INVALID' });
    expect(await loginWithPin(t.db, { mobile: inactive.mobile, pin: 'abc' })).toEqual({ ok: false, reason: 'INVALID' });
  });

  it('locks after 5 wrong PINs for 15 minutes, then unlocks', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    for (let i = 0; i < AUTH.maxFailures - 1; i++) {
      expect(await loginWithPin(t.db, { mobile: s.mobile, pin: '000001' }, now)).toEqual({ ok: false, reason: 'INVALID' });
    }
    const locked = await loginWithPin(t.db, { mobile: s.mobile, pin: '000001' }, now);
    expect(locked).toMatchObject({ ok: false, reason: 'LOCKED' });
    expect(await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now)).toMatchObject({ ok: false, reason: 'LOCKED' });
    const later = new Date(now.getTime() + (AUTH.lockMinutes + 1) * 60_000);
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, later)).ok).toBe(true);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.failedPinAttempts).toBe(0);
  });

  it('resets the counter and lock after 3 failures then a success', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    for (let i = 0; i < 3; i++) await loginWithPin(t.db, { mobile: s.mobile, pin: '000001' }, now);
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now)).ok).toBe(true);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.failedPinAttempts).toBe(0);
    expect(row!.lockedUntil).toBeNull();
  });

  it('does not create a session when the account got locked meanwhile (guarded reset)', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    // Simulate sibling requests locking the account after our pre-verify read: the lock is set
    // between the read and the success path, which we model by locking right after the row is read.
    const lockedUntil = new Date(now.getTime() + AUTH.lockMinutes * 60_000);
    const p = loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now);
    await t.db.update(staff).set({ lockedUntil, failedPinAttempts: 0 }).where(eq(staff.id, s.id));
    const r = await p;
    // Either the lock landed before our read (LOCKED up front) or after (guarded reset must refuse).
    expect(r).toMatchObject({ ok: false, reason: 'LOCKED' });
    const n = await t.db.select().from(sessions).where(eq(sessions.staffId, s.id));
    expect(n).toHaveLength(0);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.lockedUntil).not.toBeNull();
  });

  it('keeps the lock intact under a concurrent burst of guesses', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    const attempts = [
      ...Array.from({ length: 10 }, () => loginWithPin(t.db, { mobile: s.mobile, pin: '000001' }, now)),
      loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now),
    ];
    const results = await Promise.all(attempts);
    const invalid = results.filter((r) => !r.ok && r.reason === 'INVALID').length;
    expect(invalid).toBeLessThanOrEqual(2 * (AUTH.maxFailures - 1));
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.lockedUntil!.getTime()).toBeGreaterThan(now.getTime());
    expect(await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now)).toMatchObject({ ok: false, reason: 'LOCKED' });
    const audit = await t.db.select().from(auditLog).where(eq(auditLog.entityId, s.id));
    expect(audit.filter((a) => a.action === 'auth.locked')).toHaveLength(1);
    expect(audit.filter((a) => a.action === 'auth.login_failed').length).toBeLessThanOrEqual(2 * (AUTH.maxFailures - 1));
  });

  it('registerFailure on an already-locked account reports LOCKED without extending the lock', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    for (let i = 0; i < AUTH.maxFailures; i++) await registerFailure(t.db, s.id, now, null);
    const [before] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    const later = new Date(now.getTime() + 60_000);
    const r = await registerFailure(t.db, s.id, later, null);
    expect(r).toMatchObject({ ok: false, reason: 'LOCKED' });
    const [after] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(after!.lockedUntil).toEqual(before!.lockedUntil);
    expect(after!.failedPinAttempts).toBe(0);
  });

  it('never writes the PIN into the audit log', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'], pin: '739164' });
    await loginWithPin(t.db, { mobile: s.mobile, pin: '739164' });
    await loginWithPin(t.db, { mobile: s.mobile, pin: '111112' });
    const rows = await t.db.select().from(auditLog);
    const dump = JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    const ok = await loginWithPin(t.db, { mobile: s.mobile, pin: '739164' });
    if (!ok.ok) throw new Error('login failed');
    const dump2 = JSON.stringify(await t.db.select().from(auditLog), (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    expect(dump2).not.toContain(ok.token);
    expect(dump2).not.toContain(sha256Hex(ok.token));
    expect(dump).not.toContain('739164');
    expect(dump).not.toContain('111112');
  });
});

describe('sessions', () => {
  it('expires after the idle limit and when revoked', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    const r = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now);
    if (!r.ok) throw new Error('login failed');
    expect(await getSessionContext(t.db, r.token, new Date(now.getTime() + 60 * 60_000))).not.toBeNull();
    const idle = new Date(now.getTime() + 60 * 60_000 + (AUTH.sessionIdleMinutes + 1) * 60_000);
    expect(await getSessionContext(t.db, r.token, idle)).toBeNull();

    const r2 = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin });
    if (!r2.ok) throw new Error('login failed');
    await revokeSession(t.db, r2.token);
    expect(await getSessionContext(t.db, r2.token)).toBeNull();
  });

  it('dies at the absolute limit even if used every hour', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    const r = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now);
    if (!r.ok) throw new Error('login failed');
    for (let h = 1; h < AUTH.sessionAbsoluteHours; h++) {
      expect(await getSessionContext(t.db, r.token, new Date(now.getTime() + h * 3_600_000))).not.toBeNull();
    }
    const end = new Date(now.getTime() + AUTH.sessionAbsoluteHours * 3_600_000 + 1000);
    expect(await getSessionContext(t.db, r.token, end)).toBeNull();
  });

  it('returns null for a deactivated staff member', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const r = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin });
    if (!r.ok) throw new Error('login failed');
    await t.db.update(staff).set({ active: false }).where(eq(staff.id, s.id));
    expect(await getSessionContext(t.db, r.token)).toBeNull();
  });
});

describe('pin helpers', () => {
  it('validateNewPin rules', () => {
    expect(validateNewPin('12345')).not.toBeNull();
    expect(validateNewPin('1234567')).not.toBeNull();
    expect(validateNewPin('111111')).not.toBeNull();
    expect(validateNewPin('123456')).not.toBeNull();
    expect(validateNewPin('654321')).not.toBeNull();
    expect(validateNewPin('482915')).toBeNull();
  });
  it('generateStarterPin passes validateNewPin', () => {
    for (let i = 0; i < 200; i++) expect(validateNewPin(generateStarterPin())).toBeNull();
  });
});
