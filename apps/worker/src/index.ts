import PgBoss from 'pg-boss';
import { createDb } from '@mmgc/db';
import { recordAudit } from '@mmgc/platform';
import { cleanupAuth } from './jobs/cleanup';
import { beat } from './jobs/heartbeat';
import { runBackup } from './jobs/backup';
import { s3BackupStore } from './s3-store';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const { db, pool } = createDb(url, { max: 5 });
const boss = new PgBoss({ connectionString: url, schema: 'pgboss' });
boss.on('error', (e) => console.error('[worker] pg-boss error', e));

const TZ = { tz: 'Asia/Kolkata' };
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const jobs: { name: string; cron: string; queue: Omit<PgBoss.Queue, 'name'>; run: () => Promise<unknown> }[] = [
  { name: 'heartbeat', cron: '* * * * *', queue: { retryLimit: 0, expireInSeconds: 60 }, run: () => beat(db) },
  { name: 'auth-cleanup', cron: '30 2 * * *', queue: { retryLimit: 1, retryDelay: 60, expireInMinutes: 15 }, run: () => cleanupAuth(db) },
  {
    name: 'nightly-backup',
    cron: '0 1 * * *',
    // One retry after 10 minutes; a hung dump is expired after 3 h (BACKUP_TIMEOUT_MINUTES, default 60, aborts it first).
    queue: { retryLimit: 1, retryDelay: 600, expireInHours: 3 },
    run: async () => {
      try {
        const r = await runBackup({ databaseUrl: url, store: await s3BackupStore() });
        await recordAudit(db, { actorStaffId: null, action: 'system.backup', entityType: 'backup', entityId: r.key, after: r });
        return r;
      } catch (e) {
        await recordAudit(db, {
          actorStaffId: null,
          action: 'system.backup_failed',
          entityType: 'backup',
          reason: errMsg(e).slice(0, 500),
        }).catch((ae) => console.error('[worker] could not write system.backup_failed audit row', ae));
        throw e;
      }
    },
  },
];

await boss.start();
for (const j of jobs) {
  await boss.createQueue(j.name, { name: j.name, ...j.queue });
  // createQueue is a no-op for an existing queue, so also apply the settings to queues created by earlier versions.
  await boss.updateQueue(j.name, { name: j.name, ...j.queue });
  await boss.schedule(j.name, j.cron, {}, TZ);
  await boss.work(j.name, async () => {
    const started = Date.now();
    try {
      const result = await j.run();
      console.log(`[worker] ${j.name} done in ${Date.now() - started} ms`, result ?? '');
    } catch (e) {
      console.error(`[worker] ${j.name} FAILED after ${Date.now() - started} ms:`, e);
      throw e;
    }
  });
}
await beat(db);
console.log('[worker] started:', jobs.map((j) => `${j.name} (${j.cron})`).join(', '));

async function shutdown(signal: string) {
  console.log(`[worker] ${signal} received, stopping…`);
  await boss.stop({ graceful: true, timeout: 30_000 });
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
