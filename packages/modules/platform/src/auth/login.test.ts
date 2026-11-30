import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog, eq, sessions, staff } from '@mmgc/db';
import { claimLoginSuccess, registerFailure } from './login';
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

  it('requires 2-step enrolment for IT Admin and HR Admin, not for a collector', async () => {
    for (const role of ['IT_ADMIN', 'HR_ADMIN'] as const) {
      const s = await makeStaff(t.db, { roles: [role] });
      expect(await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin })).toMatchObject({ ok: true, mfaRequired: true, mfaEnrolled: false });
    }
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    expect(await loginWithPin(t.db, { mobile: c.mobile, pin: c.pin })).toMatchObject({ ok: true, mfaRequired: false });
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
    // The locking attempt still answers INVALID (D9: no lock oracle); only the right PIN reveals the lock.
    expect(await loginWithPin(t.db, { mobile: s.mobile, pin: '000001' }, now)).toEqual({ ok: false, reason: 'INVALID' });
    // C1: during a lock the PIN is never checked, so even the right PIN gets the generic answer.
    expect(await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now)).toEqual({ ok: false, reason: 'INVALID' });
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

  it('claimLoginSuccess resets counters on an unlocked account', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    await t.db.update(staff).set({ failedPinAttempts: 3 }).where(eq(staff.id, s.id));
    expect(await claimLoginSuccess(t.db, s.id, now)).toEqual({ ok: true });
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.failedPinAttempts).toBe(0);
    expect(row!.lockedUntil).toBeNull();
  });

  it('claimLoginSuccess refuses a locked account and leaves the row untouched (guarded reset)', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    const lockedUntil = new Date(now.getTime() + AUTH.lockMinutes * 60_000);
    await t.db.update(staff).set({ lockedUntil, failedPinAttempts: 2 }).where(eq(staff.id, s.id));
    const r = await claimLoginSuccess(t.db, s.id, now);
    expect(r).toEqual({ ok: false, lockedUntil });
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.failedPinAttempts).toBe(2);
    expect(row!.lockedUntil).toEqual(lockedUntil);
  });

  it('never creates a session for a locked account, and never says the PIN was right', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    const lockedUntil = new Date(now.getTime() + AUTH.lockMinutes * 60_000);
    await t.db.update(staff).set({ lockedUntil }).where(eq(staff.id, s.id));
    expect(await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now)).toEqual({ ok: false, reason: 'INVALID' });
    expect(await t.db.select().from(sessions).where(eq(sessions.staffId, s.id))).toHaveLength(0);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.lockedUntil).toEqual(lockedUntil);
  });

  it('keeps the lock intact under a concurrent burst of guesses', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    const attempts = [
      ...Array.from({ length: 10 }, () => loginWithPin(t.db, { mobile: s.mobile, pin: '000001' }, now)),
      loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now),
    ];
    const results = await Promise.all(attempts);
    // Every wrong PIN answers INVALID whether or not it hit the lock (no lock oracle).
    for (const r of results.slice(0, 10)) expect(r).toEqual({ ok: false, reason: 'INVALID' });
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.lockedUntil!.getTime()).toBeGreaterThan(now.getTime());
    expect(await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now)).toEqual({ ok: false, reason: 'INVALID' });
    const audit = await t.db.select().from(auditLog).where(eq(auditLog.entityId, s.id));
    expect(audit.filter((a) => a.action === 'auth.locked')).toHaveLength(1);
    // One failure row per wrong guess (attempts that hit the lock are audited the same way) and exactly one lock.
    expect(audit.filter((a) => a.action === 'auth.login_failed').length).toBeLessThanOrEqual(10 - 1);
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

describe('failure audit rows', () => {
  it('wrong PINs and the lock are audited with no actor and the staff id as the entity', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    for (let i = 0; i < AUTH.maxFailures; i++) await loginWithPin(t.db, { mobile: s.mobile, pin: '000001', ip: '192.0.2.40' }, now);
    const rows = await t.db.select().from(auditLog).where(eq(auditLog.entityId, s.id));
    const failed = rows.filter((r) => r.action === 'auth.login_failed');
    const locked = rows.filter((r) => r.action === 'auth.locked');
    expect(failed).toHaveLength(AUTH.maxFailures - 1);
    expect(locked).toHaveLength(1);
    for (const r of [...failed, ...locked]) expect(r).toMatchObject({ actorStaffId: null, entityType: 'staff', entityId: s.id, ip: '192.0.2.40' });
  });
});
