// Stage 4 contracts: the server-made device id (cookie mmgc_device) is copied to the session at sign-in, kept through
// the 2-step token rotation, and exposed as actor.deviceId — the only source of "another device" for custody rules.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { eq, sessions } from '@mmgc/db';
import { makeStaff } from '../testing/fixtures';
import {
  DEVICE_ID_PATTERN, actorFromSession, getSessionContext, isDeviceId, loginWithPin, newDeviceId, rotateSessionAfterMfa, sha256Hex,
} from '../index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('device id', () => {
  it('newDeviceId makes 32 URL-safe characters, different each time; only well-formed ids are accepted', () => {
    const a = newDeviceId();
    expect(a).toMatch(DEVICE_ID_PATTERN);
    expect(a).toHaveLength(32);
    expect(newDeviceId()).not.toBe(a);
    expect(isDeviceId('short')).toBe(false);
    expect(isDeviceId('has space in it 0123456789')).toBe(false);
    expect(isDeviceId(null)).toBe(false);
  });
  it('sign-in stores it with the session; the session context and the actor carry it; 2-step rotation keeps it', async () => {
    const s = await makeStaff(t.db, { roles: ['LOCKER'] });
    const deviceId = newDeviceId();
    const r = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, deviceId });
    if (!r.ok) throw new Error('login failed');
    const ctx = await getSessionContext(t.db, r.token);
    expect(ctx?.deviceId).toBe(deviceId);
    expect(actorFromSession(ctx!, '10.0.0.1').deviceId).toBe(deviceId);
    const rotated = await rotateSessionAfterMfa(t.db, ctx!.sessionId, s.id);
    expect((await getSessionContext(t.db, rotated!))?.deviceId).toBe(deviceId);
  });
  it('a malformed id is not stored (the session has none; custody steps then ask to sign in again)', async () => {
    const s = await makeStaff(t.db, { roles: ['LOCKER'] });
    const r = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin, deviceId: '<script>' });
    if (!r.ok) throw new Error('login failed');
    const [row] = await t.db.select().from(sessions).where(eq(sessions.id, sha256Hex(r.token)));
    expect(row!.deviceId).toBeNull();
    expect(actorFromSession((await getSessionContext(t.db, r.token))!).deviceId).toBeNull();
  });
});
