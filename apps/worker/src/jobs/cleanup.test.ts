import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { authAttempts, authChallenges, idempotencyKeys, sessions } from '@mmgc/db';
import { makeStaff } from '@mmgc/platform/testing';
import { cleanupAuth } from './cleanup';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

it('removes sessions expired or revoked over 7 days ago and expired challenges only', async () => {
  const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
  const now = new Date('2026-11-27T00:00:00Z');
  const day = 86_400_000;
  await t.db.insert(sessions).values([
    { id: 'old-expired', staffId: s.id, expiresAt: new Date(now.getTime() - 8 * day) },
    { id: 'old-revoked', staffId: s.id, expiresAt: new Date(now.getTime() + day), revokedAt: new Date(now.getTime() - 9 * day) },
    { id: 'recent-expired', staffId: s.id, expiresAt: new Date(now.getTime() - 2 * day) },
    { id: 'live', staffId: s.id, expiresAt: new Date(now.getTime() + day) },
  ]);
  await t.db.insert(authChallenges).values([
    { purpose: 'passkey-login', challenge: 'a', expiresAt: new Date(now.getTime() - 60_000) },
    { purpose: 'passkey-login', challenge: 'b', expiresAt: new Date(now.getTime() + 60_000) },
  ]);
  await t.db.insert(idempotencyKeys).values([
    { staffId: s.id, key: 'old-key-0123456789', action: 'x.y', createdAt: new Date(now.getTime() - 8 * day) },
    { staffId: s.id, key: 'new-key-0123456789', action: 'x.y', createdAt: new Date(now.getTime() - day) },
  ]);
  await t.db.insert(authAttempts).values([
    { kind: 'PIN', ip: '192.0.2.1', ok: false, at: new Date(now.getTime() - 31 * day) },
    { kind: 'PIN', ip: '192.0.2.1', ok: false, at: new Date(now.getTime() - 2 * day) },
  ]);
  expect(await cleanupAuth(t.db, now)).toEqual({ sessions: 2, challenges: 1, idempotencyKeys: 1, authAttempts: 1 });
  expect((await t.db.select({ id: sessions.id }).from(sessions)).map((r) => r.id).sort()).toEqual(['live', 'recent-expired']);
});
