import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog, eq, sessions, staff } from '@mmgc/db';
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
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now)).ok).toBe(false);
    const later = new Date(now.getTime() + (AUTH.lockMinutes + 1) * 60_000);
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, later)).ok).toBe(true);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.failedPinAttempts).toBe(0);
  });

  it('never writes the PIN into the audit log', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'], pin: '739164' });
    await loginWithPin(t.db, { mobile: s.mobile, pin: '739164' });
    await loginWithPin(t.db, { mobile: s.mobile, pin: '111112' });
    const rows = await t.db.select().from(auditLog);
    const dump = JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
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

  it('returns null for a deactivated staff member', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const r = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin });
    if (!r.ok) throw new Error('login failed');
    await t.db.update(staff).set({ active: false }).where(eq(staff.id, s.id));
    expect(await getSessionContext(t.db, r.token)).toBeNull();
  });
});
