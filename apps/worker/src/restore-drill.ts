/**
 * Proves backups work: downloads the newest backup, restores it into a scratch
 * database, counts key tables, then drops the scratch database.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { downloadToFile, listObjects, s3FromEnv } from '@mmgc/platform';

const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error('DATABASE_ADMIN_URL is not set');
const s3 = s3FromEnv();
const bucket = process.env.S3_BUCKET_BACKUPS ?? 'mmgc-backups';
const newest = (await listObjects(s3, bucket, 'daily/')).sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime())[0];
if (!newest) throw new Error('No backups found');

const dir = mkdtempSync(path.join(tmpdir(), 'mmgc-drill-'));
const file = path.join(dir, 'backup.dump');
const scratch = 'mmgc_restore_drill';
const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
try {
  await downloadToFile(s3, bucket, newest.key, file);
  await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${scratch}`);
  // Same admin credentials, different database.
  const scratchUrl = new URL(adminUrl);
  scratchUrl.pathname = `/${scratch}`;
  // pg_restore gets the URL without the password; the password goes in PGPASSWORD.
  const noPassword = new URL(scratchUrl);
  noPassword.password = '';
  const r = spawnSync(process.env.PG_RESTORE_BIN ?? 'pg_restore', ['--no-owner', '--dbname', noPassword.toString(), file], {
    env: { ...process.env, PGPASSWORD: decodeURIComponent(scratchUrl.password) },
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`pg_restore failed: ${r.stderr}`);
  const c = new pg.Client({ connectionString: scratchUrl.toString() });
  await c.connect();
  const counts = await c.query(`SELECT (SELECT count(*) FROM staff) AS staff, (SELECT count(*) FROM audit_log) AS audit, (SELECT audit_verify()) AS broken`);
  await c.end();
  console.log(`Restore drill OK from ${newest.key}:`, counts.rows[0]);
} finally {
  await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`);
  await admin.end();
  rmSync(dir, { recursive: true, force: true });
}
