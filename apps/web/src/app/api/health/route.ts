import { NextResponse } from 'next/server';
import { eq, sql, workerHeartbeats } from '@mmgc/db';
import { getDb } from '@/server/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  const db = getDb();
  try {
    await db.execute(sql`SELECT 1`);
  } catch {
    return NextResponse.json({ ok: false, db: 'down' }, { status: 503 });
  }
  const [hb] = await db.select().from(workerHeartbeats).where(eq(workerHeartbeats.name, 'worker'));
  const ageMs = hb ? Date.now() - hb.beatAt.getTime() : null;
  const worker = { status: ageMs === null ? 'unknown' : ageMs < 180_000 ? 'ok' : 'stale', lastBeatAt: hb?.beatAt ?? null };
  return NextResponse.json({ ok: true, db: 'up', worker });
}
