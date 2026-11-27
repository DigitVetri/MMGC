import { NextResponse } from 'next/server';
import { auditLog, desc, eq, sql, workerHeartbeats } from '@mmgc/db';
import { getDb } from '@/server/db';

export const dynamic = 'force-dynamic';

const WORKER_STALE_MS = 180_000;
const BACKUP_STALE_MS = 26 * 3_600_000;

export async function GET() {
  const db = getDb();
  try {
    await db.execute(sql`SELECT 1`);
  } catch {
    return NextResponse.json({ ok: false, db: 'down' }, { status: 503 });
  }

  // The database is up; a failure below must not turn into a 500, it reports 'unknown'.
  let worker: { status: 'ok' | 'stale' | 'unknown'; lastBeatAt: Date | null } = { status: 'unknown', lastBeatAt: null };
  try {
    const [hb] = await db.select().from(workerHeartbeats).where(eq(workerHeartbeats.name, 'worker'));
    if (hb) worker = { status: Date.now() - hb.beatAt.getTime() < WORKER_STALE_MS ? 'ok' : 'stale', lastBeatAt: hb.beatAt };
  } catch {
    /* keep unknown */
  }

  let lastBackupAt: Date | null = null;
  let backup: 'ok' | 'stale' | 'unknown' = 'unknown';
  try {
    const [row] = await db.select({ at: auditLog.at }).from(auditLog).where(eq(auditLog.action, 'system.backup')).orderBy(desc(auditLog.at)).limit(1);
    if (row) {
      lastBackupAt = row.at;
      backup = Date.now() - row.at.getTime() < BACKUP_STALE_MS ? 'ok' : 'stale';
    }
  } catch {
    /* keep unknown */
  }

  return NextResponse.json({ ok: true, db: 'up', worker, lastBackupAt, backup });
}
