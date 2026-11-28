import { authChallenges, lt, or, sessions, type Db } from '@mmgc/db';

/** Sessions are not audit records; keep a week of history, then delete. */
export async function cleanupAuth(db: Db, now = new Date()): Promise<{ sessions: number; challenges: number }> {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
  const s = await db
    .delete(sessions)
    .where(or(lt(sessions.expiresAt, weekAgo), lt(sessions.revokedAt, weekAgo)))
    .returning({ id: sessions.id });
  const c = await db.delete(authChallenges).where(lt(authChallenges.expiresAt, now)).returning({ id: authChallenges.id });
  return { sessions: s.length, challenges: c.length };
}
