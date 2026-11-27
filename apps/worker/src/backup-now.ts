import { runBackup } from './jobs/backup';
import { s3BackupStore } from './s3-store';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const r = await runBackup({ databaseUrl: url, store: await s3BackupStore() });
console.log(`Backup written: ${r.key} (${r.bytes} bytes); pruned ${r.pruned}.`);
