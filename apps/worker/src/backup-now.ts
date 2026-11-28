import { createDb } from '@mmgc/db';
import { runBackup } from './jobs/backup';
import { runAndRecordBackup } from './jobs/backup-record';
import { s3BackupStore } from './s3-store';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const { db, pool } = createDb(url, { max: 2 });
try {
  const r = await runAndRecordBackup(db, async () => runBackup({ databaseUrl: url, store: await s3BackupStore() }));
  console.log(`Backup written: ${r.key} (${r.bytes} bytes); pruned ${r.pruned}.${r.pruneError ? ` PRUNE FAILED: ${r.pruneError}` : ''}`);
} finally {
  await pool.end();
}
