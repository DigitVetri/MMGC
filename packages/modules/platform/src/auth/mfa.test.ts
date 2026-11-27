import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authenticator } from 'otplib';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { eq, sessions, staff } from '@mmgc/db';
import { makeStaff } from '../testing/fixtures';
import {
  AUTH, ValidationError, beginTotpEnrollment, changePin, confirmTotpEnrollment, getSessionContext, loginWithPin,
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
    await confirmTotpEnrollment(t.db, { staffId: md.id, sessionId, code: codeAt(secret, now), now: new Date(now) });
    const ctx = await getSessionContext(t.db, token);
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

describe('verifySessionMfa', () => {
  const secret = 'JBSWY3DPEHPK3PXP';

  it('accepts a valid code once and rejects a replay', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const { sessionId } = await signIn(md.mobile, md.pin);
    const now = Date.now();
    const code = codeAt(secret, now);
    expect(await verifySessionMfa(t.db, { staffId: md.id, sessionId, code, now: new Date(now) })).toBe('OK');
    const [s] = await t.db.select().from(sessions).where(eq(sessions.id, sessionId));
    expect(s!.mfaVerified).toBe(true);
    const second = await signIn(md.mobile, md.pin);
    expect(await verifySessionMfa(t.db, { staffId: md.id, sessionId: second.sessionId, code, now: new Date(now) })).toBe('INVALID');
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
    expect(results.filter((r) => r === 'OK')).toHaveLength(1);
  });

  it('locks after repeated wrong codes', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const { sessionId } = await signIn(md.mobile, md.pin);
    let last = '';
    for (let i = 0; i < AUTH.maxFailures; i++) last = await verifySessionMfa(t.db, { staffId: md.id, sessionId, code: '000000' });
    expect(last).toBe('LOCKED');
  });
});

describe('changePin', () => {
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
