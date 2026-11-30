import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { actionItems, and, auditLog, authAttempts, eq, isNull, staff } from '@mmgc/db';
import { makeStaff } from '../testing/fixtures';
import {
  AUTH, RateLimitError, THROTTLE, finishPasskeyLogin, ipKey, ipThrottledUntil, lockMinutesFor, loginWithPin, recordAuthAttempt,
  registerFailure, startPasskeyLogin, unknownIpAlertGate,
} from '../index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

const T0 = new Date('2026-11-27T05:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const cfg = { rpId: 'localhost', rpName: 'MMGC-360', origin: 'http://localhost:3200' };
let ipSeq = 0;
/** A fresh IP per use so throttle windows never overlap between tests. */
const freshIp = () => { ipSeq++; return `10.${Math.floor(ipSeq / 250)}.${ipSeq % 250}.7`; };

async function staffRow(id: string) {
  const [row] = await t.db.select().from(staff).where(eq(staff.id, id));
  return row!;
}

async function lockOnce(mobile: string, now: Date, ip: string | null = freshIp()) {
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

describe('the lock stops guessing and leaks nothing (C1)', () => {
  it('during a lock every PIN, right or wrong, answers INVALID; the right PIN works once the lock ends', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const ip = freshIp();
    for (let i = 0; i < AUTH.maxFailures + 3; i++) {
      expect(await loginWithPin(t.db, { mobile: s.mobile, pin: '000001', ip }, at(0))).toEqual({ ok: false, reason: 'INVALID' });
    }
    expect(await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, ip }, at(1))).toEqual({ ok: false, reason: 'INVALID' });
    // Guesses during the lock are not checked, so they neither extend the lock nor count towards the next one.
    const row = await staffRow(s.id);
    expect(row.lockedUntil).toEqual(at(15));
    expect(row.failedPinAttempts).toBe(0);
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, ip }, at(16))).ok).toBe(true);
  });

  it('an attempt during a lock leaves the same audit row as any other failed sign-in', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await t.db.update(staff).set({ lockedUntil: at(30) }).where(eq(staff.id, s.id));
    await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, ip: '192.0.2.77' }, at(0));
    const rows = await t.db.select().from(auditLog).where(eq(auditLog.entityId, s.id));
    expect(rows.map((r) => [r.action, r.actorStaffId, r.ip])).toEqual([['auth.login_failed', null, '192.0.2.77']]);
  });
});

describe('unknown-IP alert gate', () => {
  it('raises the IT Admin item at most once a minute per process', () => {
    const gate = unknownIpAlertGate(60_000);
    expect([gate(0), gate(1_000), gate(59_999), gate(60_000), gate(60_500)]).toEqual([true, false, false, true, false]);
  });
});

describe('escalation levels come from AUTH.lockMinutesByLevel', () => {
  it('lockMinutesFor follows the table and stays at the last level', () => {
    const levels = AUTH.lockMinutesByLevel;
    levels.forEach((m, i) => expect(lockMinutesFor(i)).toBe(m));
    expect(lockMinutesFor(levels.length + 5)).toBe(levels.at(-1));
    expect(lockMinutesFor(-1)).toBe(levels[0]);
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
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, ip: freshIp() }, quiet)).ok).toBe(true);
    const after = await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, s.id), isNull(actionItems.doneAt)));
    expect(after).toHaveLength(0);
  });
});

describe('ipKey', () => {
  it('keeps IPv4, groups IPv6 by /64, unwraps IPv4-mapped addresses and bounds junk', () => {
    expect(ipKey('192.0.2.10')).toBe('192.0.2.10');
    expect(ipKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:db8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:DB8:0001:0002::1')).toBe('2001:db8:1:2::/64');
    expect(ipKey('::ffff:192.0.2.10')).toBe('192.0.2.10');
    expect(ipKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(ipKey('')).toBeNull();
    expect(ipKey(null)).toBeNull();
    expect(ipKey('x'.repeat(200))!.length).toBeLessThanOrEqual(64);
  });
});

describe('per-IP sign-in throttle (D9)', () => {
  it('stops every sign-in from an IP that tried too many different accounts, with one answer for real and unknown mobiles', async () => {
    const ip = freshIp();
    const victim = await makeStaff(t.db, { roles: ['COLLECTION'] });
    for (let i = 0; i < THROTTLE.maxTargetsPerIp; i++) {
      const r = await loginWithPin(t.db, { mobile: `98765${String(i).padStart(5, '0')}`, pin: '000001', ip }, at(i % 10));
      expect(r).toEqual({ ok: false, reason: 'INVALID' });
    }
    const unknown = await loginWithPin(t.db, { mobile: '9876599999', pin: '000001', ip }, at(10));
    const real = await loginWithPin(t.db, { mobile: victim.mobile, pin: victim.pin, ip }, at(10));
    expect(unknown).toMatchObject({ ok: false, reason: 'THROTTLED' });
    expect(real).toEqual(unknown);
    expect((await loginWithPin(t.db, { mobile: victim.mobile, pin: victim.pin, ip: freshIp() }, at(10))).ok).toBe(true);
    const retryAt = (unknown as { retryAt: Date }).retryAt;
    expect(retryAt).toEqual(at(9 + THROTTLE.windowMinutes)); // the newest failure leaves the window
    expect((await loginWithPin(t.db, { mobile: victim.mobile, pin: victim.pin, ip }, retryAt)).ok).toBe(true);
  });

  it('a shared office network survives typos: one account mistyped many times is one target', async () => {
    const ip = freshIp();
    const staffers = await Promise.all(Array.from({ length: 3 }, () => makeStaff(t.db, { roles: ['COLLECTION'] })));
    for (const s of staffers) for (let i = 0; i < AUTH.maxFailures - 1; i++) await loginWithPin(t.db, { mobile: s.mobile, pin: '000001', ip }, at(0));
    expect(await ipThrottledUntil(t.db, ip, 'SIGN_IN', at(1))).toBeNull();
    for (const s of staffers) expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, ip }, at(1))).ok).toBe(true);
  });

  it('still has a raw-failure ceiling for one IP', async () => {
    const ip = freshIp();
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    for (let i = 0; i < THROTTLE.maxFailuresPerIp; i++) await recordAuthAttempt(t.db, { kind: 'TOTP', ip, staffId: s.id, ok: false, at: at(0) });
    expect(await ipThrottledUntil(t.db, ip, 'SIGN_IN', at(1))).toEqual(at(THROTTLE.windowMinutes));
  });

  it('25 parallel guesses from one IP cannot get past the limit (claim before checking)', async () => {
    const ip = freshIp();
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) => loginWithPin(t.db, { mobile: `97654${String(i).padStart(5, '0')}`, pin: '000001', ip }, at(0))),
    );
    expect(results.filter((r) => !r.ok && r.reason === 'INVALID')).toHaveLength(THROTTLE.maxTargetsPerIp);
    expect(results.filter((r) => !r.ok && r.reason === 'THROTTLED')).toHaveLength(25 - THROTTLE.maxTargetsPerIp);
  });

  it('throttled requests do not touch the account (no failure counted, no lock)', async () => {
    const ip = freshIp();
    for (let i = 0; i < THROTTLE.maxTargetsPerIp; i++) await recordAuthAttempt(t.db, { kind: 'PIN', ip, ok: false, at: at(0) });
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    for (let i = 0; i < AUTH.maxFailures; i++) await loginWithPin(t.db, { mobile: s.mobile, pin: '000001', ip }, at(1));
    const row = await staffRow(s.id);
    expect(row.failedPinAttempts).toBe(0);
    expect(row.lockedUntil).toBeNull();
  });

  it('records every attempt with kind, IP, staff and outcome (written before the PIN check, settled after)', async () => {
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
    for (let i = 0; i < THROTTLE.maxTargetsPerIp; i++) await recordAuthAttempt(t.db, { kind: 'PIN', ip, ok: true, at: at(0) });
    expect(await ipThrottledUntil(t.db, ip, 'SIGN_IN', at(1))).toBeNull();
    for (let i = 0; i < THROTTLE.maxTargetsPerIp; i++) await recordAuthAttempt(t.db, { kind: 'TOTP', ip, ok: false, at: at(0) });
    expect(await ipThrottledUntil(t.db, ip, 'SIGN_IN', at(1))).toEqual(at(THROTTLE.windowMinutes));
    expect(await ipThrottledUntil(t.db, ip, 'SIGN_IN', at(THROTTLE.windowMinutes + 1))).toBeNull();
  });
});

describe('unknown client IP (TRUSTED_PROXY_HOPS=0) still has a throttle (I2)', () => {
  // Far from the other tests' times, so this bucket is empty here.
  const U = (min: number) => new Date(T0.getTime() + 400 * 86_400_000 + min * 60_000);

  it('uses one shared bucket with higher limits and alerts IT Admin once', async () => {
    for (let i = 0; i < THROTTLE.maxTargetsUnknownIp; i++) await recordAuthAttempt(t.db, { kind: 'PIN', ip: null, ok: false, at: U(0) });
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    expect(await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, ip: null }, U(1))).toMatchObject({ ok: false, reason: 'THROTTLED' });
    expect(await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, ip: null }, U(2))).toMatchObject({ ok: false, reason: 'THROTTLED' });
    const items = await t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'security.unknownIpThrottled'), isNull(actionItems.doneAt)));
    expect(items.map((i) => i.assigneeRole)).toEqual(['IT_ADMIN']);
    // A known IP is not in that bucket.
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, ip: freshIp() }, U(2))).ok).toBe(true);
    expect(THROTTLE.maxTargetsUnknownIp).toBeGreaterThan(THROTTLE.maxTargetsPerIp);
  });
});

describe('passkey sign-in throttle (D9)', () => {
  it('limits passkey starts per IP, also under parallel requests', async () => {
    const ip = freshIp();
    const now = new Date();
    const results = await Promise.allSettled(
      Array.from({ length: THROTTLE.maxPasskeyStartsPerIp + 5 }, () => startPasskeyLogin(t.db, cfg, { ip, now })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(THROTTLE.maxPasskeyStartsPerIp);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(RateLimitError);
    await expect(startPasskeyLogin(t.db, cfg, { ip: freshIp(), now })).resolves.toMatchObject({ challengeId: expect.any(String) });
    const later = new Date(now.getTime() + (THROTTLE.windowMinutes + 1) * 60_000);
    expect(await startPasskeyLogin(t.db, cfg, { ip, now: later })).toMatchObject({ challengeId: expect.any(String) });
  });

  it('refuses a start from an IP that is already throttled for failed sign-ins', async () => {
    const ip = freshIp();
    for (let i = 0; i < THROTTLE.maxTargetsPerIp; i++) await recordAuthAttempt(t.db, { kind: 'PASSKEY', ip, ok: false, at: at(0) });
    await expect(startPasskeyLogin(t.db, cfg, { ip, now: at(1) })).rejects.toThrow(RateLimitError);
  });

  it('caps starts without a known IP in their own bucket, not globally', async () => {
    const U = new Date(T0.getTime() + 500 * 86_400_000);
    for (let i = 0; i < THROTTLE.maxPasskeyStartsUnknownIp; i++) await recordAuthAttempt(t.db, { kind: 'PASSKEY_START', ip: null, ok: true, at: U });
    await expect(startPasskeyLogin(t.db, cfg, { ip: null, now: U })).rejects.toThrow(RateLimitError);
    await expect(startPasskeyLogin(t.db, cfg, { ip: freshIp(), now: U })).resolves.toMatchObject({ challengeId: expect.any(String) });
  });

  it('a throttled IP cannot finish a passkey sign-in either', async () => {
    const ip = freshIp();
    const { challengeId } = await startPasskeyLogin(t.db, cfg, { ip, now: new Date() });
    for (let i = 0; i < THROTTLE.maxTargetsPerIp; i++) await recordAuthAttempt(t.db, { kind: 'PIN', ip, ok: false });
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
