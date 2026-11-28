/**
 * Proves backups work: downloads the newest backup, restores it into a scratch
 * database, verifies the audit chain and counts key tables, then drops the scratch database.
 * Exits non-zero if there is no backup, the newest is too old (DRILL_MAX_AGE_HOURS, default 26),
 * the restore fails, or audit_verify() reports a broken chain.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { downloadToFile, listObjects, s3FromEnv } from '@mmgc/platform';

const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error('DATABASE_ADMIN_URL is not set');
const maxAgeHours = Number(process.env.DRILL_MAX_AGE_HOURS) > 0 ? Number(process.env.DRILL_MAX_AGE_HOURS) : 26;
const s3 = s3FromEnv();
const bucket = process.env.S3_BUCKET_BACKUPS ?? 'mmgc-backups';
const backups = (await listObjects(s3, bucket, 'daily/')).sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime());
const newest = backups[0];
if (!newest) throw new Error('Restore drill FAILED: no backups found');
const ageHours = (Date.now() - newest.lastModified.getTime()) / 3_600_000;
if (ageHours > maxAgeHours) {
  throw new Error(`Restore drill FAILED: newest backup ${newest.key} is ${ageHours.toFixed(1)} h old (max ${maxAgeHours} h)`);
}

const scratch = 'mmgc_restore_drill';
const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
let dir: string | undefined;
try {
  dir = mkdtempSync(path.join(tmpdir(), 'mmgc-drill-'));
  const file = path.join(dir, 'backup.dump');
  await downloadToFile(s3, bucket, newest.key, file);
  await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${scratch}`);
  // Same admin credentials, different database.
  const scratchUrl = new URL(adminUrl);
  scratchUrl.pathname = `/${scratch}`;
  // pg_restore gets the URL without the password; the password goes in PGPASSWORD (only when there is one).
  const noPassword = new URL(scratchUrl);
  noPassword.password = '';
  const password = decodeURIComponent(scratchUrl.password);
  const r = spawnSync(process.env.PG_RESTORE_BIN ?? 'pg_restore', ['--no-owner', '--dbname', noPassword.toString(), file], {
    env: password ? { ...process.env, PGPASSWORD: password } : process.env,
    encoding: 'utf8',
  });
  if (r.error) throw new Error(`pg_restore could not start: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`pg_restore failed (exit ${r.status}): ${r.stderr}`);
  const c = new pg.Client({ connectionString: scratchUrl.toString() });
  await c.connect();
  let row: { staff: string; audit: string; broken: unknown };
  try {
    row = (await c.query(`SELECT (SELECT count(*) FROM staff) AS staff, (SELECT count(*) FROM audit_log) AS audit, (SELECT audit_verify()) AS broken`)).rows[0];
  } finally {
    await c.end();
  }
  if (row.broken !== null) throw new Error(`Restore drill FAILED: audit_verify() reported a broken chain at ${JSON.stringify(row.broken)}`);
  console.log(
    `Restore drill OK: ${newest.key} (${newest.size} bytes, ${ageHours.toFixed(1)} h old) restored; staff=${row.staff}, audit rows=${row.audit}, audit chain intact.`,
  );
} finally {
  await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`).catch((e) => console.error('[drill] could not drop scratch database:', e));
  await admin.end();
  if (dir) rmSync(dir, { recursive: true, force: true });
}
