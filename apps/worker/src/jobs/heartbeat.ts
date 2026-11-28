import { workerHeartbeats, type Db } from '@mmgc/db';

export async function beat(db: Db, name = 'worker'): Promise<void> {
  const now = new Date();
  await db
    .insert(workerHeartbeats)
    .values({ name, beatAt: now, info: { pid: process.pid } })
    .onConflictDoUpdate({ target: workerHeartbeats.name, set: { beatAt: now, info: { pid: process.pid } } });
}
