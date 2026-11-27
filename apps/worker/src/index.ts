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
const jobs: { name: string; cron: string; run: () => Promise<unknown> }[] = [
  { name: 'heartbeat', cron: '* * * * *', run: () => beat(db) },
  { name: 'auth-cleanup', cron: '30 2 * * *', run: () => cleanupAuth(db) },
  {
    name: 'nightly-backup',
    cron: '0 1 * * *',
    run: async () => {
      const r = await runBackup({ databaseUrl: url, store: await s3BackupStore() });
      await recordAudit(db, { actorStaffId: null, action: 'system.backup', entityType: 'backup', entityId: r.key, after: r });
      return r;
    },
  },
];

await boss.start();
for (const j of jobs) {
  await boss.createQueue(j.name);
  await boss.schedule(j.name, j.cron, {}, TZ);
  await boss.work(j.name, async () => {
    const started = Date.now();
    const result = await j.run();
    console.log(`[worker] ${j.name} done in ${Date.now() - started} ms`, result ?? '');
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
