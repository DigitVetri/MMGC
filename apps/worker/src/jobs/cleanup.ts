import { authChallenges, idempotencyKeys, lt, or, sessions, type Db } from '@mmgc/db';

/** Sessions and idempotency keys (D3) are not audit records; keep a week of history, then delete. */
export async function cleanupAuth(db: Db, now = new Date()): Promise<{ sessions: number; challenges: number; idempotencyKeys: number }> {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
  const s = await db
    .delete(sessions)
    .where(or(lt(sessions.expiresAt, weekAgo), lt(sessions.revokedAt, weekAgo)))
    .returning({ id: sessions.id });
  const c = await db.delete(authChallenges).where(lt(authChallenges.expiresAt, now)).returning({ id: authChallenges.id });
  const k = await db.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, weekAgo)).returning({ key: idempotencyKeys.key });
  return { sessions: s.length, challenges: c.length, idempotencyKeys: k.length };
}
