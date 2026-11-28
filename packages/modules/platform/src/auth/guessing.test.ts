import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { actionItems, and, authAttempts, authChallenges, eq, ilike, isNull, staff } from '@mmgc/db';
import { makeStaff } from '../testing/fixtures';
import {
  AUTH, RateLimitError, THROTTLE, finishPasskeyLogin, ipThrottledUntil, loginWithPin, recordAuthAttempt, registerFailure,
  startPasskeyLogin,
} from '../index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

const T0 = new Date('2026-11-27T05:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const cfg = { rpId: 'localhost', rpName: 'MMGC-360', origin: 'http://localhost:3200' };
let ipSeq = 0;
/** A fresh documentation-range IP per test so windows never overlap between tests. */
const freshIp = () => `198.51.100.${++ipSeq}`;

async function staffRow(id: string) {
  const [row] = await t.db.select().from(staff).where(eq(staff.id, id));
  return row!;
}

async function lockOnce(mobile: string, now: Date, ip: string | null = null) {
  for (let i = 0; i < AUTH.maxFailures; i++) await loginWithPin(t.db, { mobile, pin: '000001', ip }, now);
}

describe('escalating lock (D9)', () => {
  it('locks for 15 minutes, then 1 hour, then 24 hours', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await lockOnce(s.mobile, at(0));
    let row = await staffRow(s.id);
    expect(row.lockedUntil).toEqual(at(15));
    expect(row.lockCount).toBe(1);
    expect(row.lastLockedAt).toEqual(at(0));

    await lockOnce(s.mobile, at(16));
    row = await staffRow(s.id);
    expect(row.lockedUntil).toEqual(at(16 + 60));
    expect(row.lockCount).toBe(2);

    await lockOnce(s.mobile, at(80));
    row = await staffRow(s.id);
    expect(row.lockedUntil).toEqual(at(80 + 24 * 60));
    expect(row.lockCount).toBe(3);

    await lockOnce(s.mobile, at(80 + 24 * 60 + 1));
    row = await staffRow(s.id);
    expect(row.lockedUntil).toEqual(at(80 + 24 * 60 + 1 + 24 * 60));
  });

  it('a clean sign-in soon after a lock keeps the level; one after a quiet day resets it', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await lockOnce(s.mobile, at(0));
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, at(16))).ok).toBe(true);
    expect((await staffRow(s.id)).lockCount).toBe(1); // not quiet yet: next lock is 1 hour
    const quiet = at(AUTH.lockQuietHours * 60 + 1);
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, quiet)).ok).toBe(true);
    expect((await staffRow(s.id)).lockCount).toBe(0);
    await lockOnce(s.mobile, quiet);
    expect((await staffRow(s.id)).lockedUntil).toEqual(new Date(quiet.getTime() + 15 * 60_000));
  });

  it('a PIN alone is not a clean sign-in for a 2-step account', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: 'JBSWY3DPEHPK3PXP' });
    await lockOnce(md.mobile, at(0));
    const quiet = at(AUTH.lockQuietHours * 60 + 1);
    expect((await loginWithPin(t.db, { mobile: md.mobile, pin: md.pin }, quiet)).ok).toBe(true);
    expect((await staffRow(md.id)).lockCount).toBe(1);
  });

  it('wrong 2-step codes escalate the same lock', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: 'JBSWY3DPEHPK3PXP' });
    for (let i = 0; i < AUTH.maxFailures; i++) await registerFailure(t.db, md.id, at(0), null, 'TOTP');
    for (let i = 0; i < AUTH.maxFailures; i++) await registerFailure(t.db, md.id, at(16), null, 'TOTP');
    const row = await staffRow(md.id);
    expect(row.lockCount).toBe(2);
    expect(row.lockedUntil).toEqual(at(16 + 60));
  });
});

describe('no account enumeration through the lock', () => {
  it('a wrong PIN always answers INVALID, even the one that locks and those during the lock', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    for (let i = 0; i < AUTH.maxFailures + 3; i++) {
      expect(await loginWithPin(t.db, { mobile: s.mobile, pin: '000001' }, at(0))).toEqual({ ok: false, reason: 'INVALID' });
    }
    // Only someone who knows the PIN learns about the lock.
    expect(await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, at(1))).toEqual({ ok: false, reason: 'LOCKED', lockedUntil: at(15) });
  });
});

describe('repeated-lock alert (D9)', () => {
  const itemsFor = (staffId: string) =>
    t.db.select().from(actionItems).where(and(eq(actionItems.entityId, staffId), eq(actionItems.kind, 'security.repeatedLocks')));

  it('raises one My-actions item each for IT Admin and MD on the second lock, then closes them after a clean quiet sign-in', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'], name: 'Ravi Locked' });
    await lockOnce(s.mobile, at(0));
    expect(await itemsFor(s.id)).toHaveLength(0);
    await lockOnce(s.mobile, at(16));
    await lockOnce(s.mobile, at(80));
    const items = await itemsFor(s.id);
    expect(items.map((i) => i.assigneeRole).sort()).toEqual(['IT_ADMIN', 'MD']);
    for (const i of items) {
      expect(i).toMatchObject({ entityType: 'staff', href: `/admin/staff?open=${s.id}`, doneAt: null });
      expect(i.params).toEqual({ name: 'Ravi Locked' });
    }
    const quiet = at(80 + 24 * 60 + AUTH.lockQuietHours * 60 + 1);
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, quiet)).ok).toBe(true);
    const after = await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, s.id), isNull(actionItems.doneAt)));
    expect(after).toHaveLength(0);
  });
});

describe('per-IP sign-in throttle (D9)', () => {
  it('stops every sign-in from an IP after too many failures, with one answer for real and unknown mobiles', async () => {
    const ip = freshIp();
    const victim = await makeStaff(t.db, { roles: ['COLLECTION'] });
    for (let i = 0; i < THROTTLE.maxFailedSignInsPerIp; i++) {
      // Spread over unknown numbers so no single account locks.
      const r = await loginWithPin(t.db, { mobile: `98765${String(i).padStart(5, '0')}`, pin: '000001', ip }, at(i % 10));
      expect(r).toEqual({ ok: false, reason: 'INVALID' });
    }
    const unknown = await loginWithPin(t.db, { mobile: '9876599999', pin: '000001', ip }, at(10));
    const real = await loginWithPin(t.db, { mobile: victim.mobile, pin: victim.pin, ip }, at(10));
    expect(unknown).toMatchObject({ ok: false, reason: 'THROTTLED' });
    expect(real).toEqual(unknown);
    // Another IP and unknown IPs are not affected.
    expect((await loginWithPin(t.db, { mobile: victim.mobile, pin: victim.pin, ip: freshIp() }, at(10))).ok).toBe(true);
    expect((await loginWithPin(t.db, { mobile: victim.mobile, pin: victim.pin, ip: null }, at(10))).ok).toBe(true);
    // The window slides: once the old failures age out the IP may try again.
    const retryAt = (unknown as { retryAt: Date }).retryAt;
    expect(retryAt.getTime()).toBeGreaterThan(at(10).getTime());
    expect((await loginWithPin(t.db, { mobile: victim.mobile, pin: victim.pin, ip }, retryAt)).ok).toBe(true);
  });

  it('throttled requests do not touch the account (no failure counted, no lock)', async () => {
    const ip = freshIp();
    for (let i = 0; i < THROTTLE.maxFailedSignInsPerIp; i++) {
      await recordAuthAttempt(t.db, { kind: 'PIN', ip, ok: false, at: at(0) });
    }
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    for (let i = 0; i < AUTH.maxFailures; i++) await loginWithPin(t.db, { mobile: s.mobile, pin: '000001', ip }, at(1));
    const row = await staffRow(s.id);
    expect(row.failedPinAttempts).toBe(0);
    expect(row.lockedUntil).toBeNull();
  });

  it('records every attempt with kind, IP, staff and outcome', async () => {
    const ip = freshIp();
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await loginWithPin(t.db, { mobile: s.mobile, pin: '000001', ip }, at(0));
    await loginWithPin(t.db, { mobile: '9876500000', pin: '000001', ip }, at(0));
    await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, ip }, at(0));
    const rows = await t.db.select().from(authAttempts).where(eq(authAttempts.ip, ip));
    expect(rows.map((r) => [r.kind, r.staffId, r.ok]).sort()).toEqual(
      [['PIN', null, false], ['PIN', s.id, false], ['PIN', s.id, true]].sort(),
    );
  });

  it('ipThrottledUntil ignores successes and old failures', async () => {
    const ip = freshIp();
    for (let i = 0; i < THROTTLE.maxFailedSignInsPerIp; i++) await recordAuthAttempt(t.db, { kind: 'PIN', ip, ok: true, at: at(0) });
    expect(await ipThrottledUntil(t.db, ip, 'SIGN_IN', at(1))).toBeNull();
    for (let i = 0; i < THROTTLE.maxFailedSignInsPerIp; i++) await recordAuthAttempt(t.db, { kind: 'TOTP', ip, ok: false, at: at(0) });
    expect(await ipThrottledUntil(t.db, ip, 'SIGN_IN', at(1))).toEqual(at(THROTTLE.windowMinutes));
    expect(await ipThrottledUntil(t.db, ip, 'SIGN_IN', at(THROTTLE.windowMinutes + 1))).toBeNull();
    expect(await ipThrottledUntil(t.db, null, 'SIGN_IN', at(1))).toBeNull();
  });
});

describe('passkey sign-in throttle (D9)', () => {
  it('limits passkey starts per IP', async () => {
    const ip = freshIp();
    for (let i = 0; i < THROTTLE.maxPasskeyStartsPerIp; i++) await startPasskeyLogin(t.db, cfg, { ip, now: at(0) });
    await expect(startPasskeyLogin(t.db, cfg, { ip, now: at(1) })).rejects.toThrow(RateLimitError);
    await expect(startPasskeyLogin(t.db, cfg, { ip: freshIp(), now: at(1) })).resolves.toMatchObject({ challengeId: expect.any(String) });
    expect(await startPasskeyLogin(t.db, cfg, { ip, now: at(THROTTLE.windowMinutes + 1) })).toMatchObject({ challengeId: expect.any(String) });
  });

  it('refuses a start from an IP that is already throttled for failed sign-ins', async () => {
    const ip = freshIp();
    for (let i = 0; i < THROTTLE.maxFailedSignInsPerIp; i++) await recordAuthAttempt(t.db, { kind: 'PASSKEY', ip, ok: false, at: at(0) });
    await expect(startPasskeyLogin(t.db, cfg, { ip, now: at(1) })).rejects.toThrow(RateLimitError);
  });

  it('caps open sign-in challenges overall (unknown IPs cannot fill the table)', async () => {
    const now = new Date();
    const n = THROTTLE.maxOpenPasskeyChallenges;
    await t.db.insert(authChallenges).values(
      Array.from({ length: n }, (_, i) => ({ purpose: 'passkey-login', challenge: `cap-${i}`, expiresAt: new Date(now.getTime() + 60_000) })),
    );
    await expect(startPasskeyLogin(t.db, cfg, { ip: null, now })).rejects.toThrow(RateLimitError);
    await t.db.delete(authChallenges).where(ilike(authChallenges.challenge, 'cap-%'));
  });

  it('a throttled IP cannot finish a passkey sign-in either', async () => {
    const ip = freshIp();
    const { challengeId } = await startPasskeyLogin(t.db, cfg, { ip, now: new Date() });
    for (let i = 0; i < THROTTLE.maxFailedSignInsPerIp; i++) await recordAuthAttempt(t.db, { kind: 'PIN', ip, ok: false });
    const r = await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'nope' } as never, ip });
    expect(r).toMatchObject({ ok: false, reason: 'THROTTLED' });
  });

  it('a failed passkey finish is recorded against the IP', async () => {
    const ip = freshIp();
    const { challengeId } = await startPasskeyLogin(t.db, cfg, { ip, now: new Date() });
    await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'nope' } as never, ip });
    const rows = await t.db.select().from(authAttempts).where(eq(authAttempts.ip, ip));
    expect(rows.map((r) => [r.kind, r.ok]).sort()).toEqual([['PASSKEY', false], ['PASSKEY_START', true]]);
  });
});
