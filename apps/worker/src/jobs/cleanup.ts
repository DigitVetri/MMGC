import { authAttempts, authChallenges, idempotencyKeys, lt, or, sessions, type Db } from '@mmgc/db';

/**
 * Sessions and idempotency keys (D3) are not audit records; keep a week of history, then delete. Sign-in attempts
 * (D9 throttle, 15-minute windows) are kept 30 days for investigations; failures are also in the audit log.
 */
export async function cleanupAuth(
  db: Db,
  now = new Date(),
): Promise<{ sessions: number; challenges: number; idempotencyKeys: number; authAttempts: number }> {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
  const s = await db
    .delete(sessions)
    .where(or(lt(sessions.expiresAt, weekAgo), lt(sessions.revokedAt, weekAgo)))
    .returning({ id: sessions.id });
  const c = await db.delete(authChallenges).where(lt(authChallenges.expiresAt, now)).returning({ id: authChallenges.id });
  const k = await db.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, weekAgo)).returning({ key: idempotencyKeys.key });
  const a = await db.delete(authAttempts).where(lt(authAttempts.at, new Date(now.getTime() - 30 * 86_400_000))).returning({ id: authAttempts.id });
  return { sessions: s.length, challenges: c.length, idempotencyKeys: k.length, authAttempts: a.length };
}
