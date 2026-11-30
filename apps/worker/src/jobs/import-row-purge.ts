import type { Db } from '@mmgc/db';
import type { S3Client } from '@aws-sdk/client-s3';
import { purgeOldImportData } from '@mmgc/imports';
import { recordJobRun } from '@mmgc/platform';

/**
 * Nightly (minor 9 + m7): imports committed — or uploaded and never committed — longer ago than the MD setting
 * imports.rowDataRetentionDays lose their row copies and their sealed file in S3 (issues and totals stay). The run is
 * recorded in system_job_runs.
 */
export async function runImportRowPurgeJob(db: Db, s3: S3Client, now = new Date()): Promise<{ batches: number; rows: number }> {
  const startedAt = new Date();
  try {
    const r = await purgeOldImportData(db, s3, now);
    await recordJobRun(db, { job: 'imports.rowPurge', startedAt, ok: true, info: r });
    return r;
  } catch (e) {
    await recordJobRun(db, { job: 'imports.rowPurge', startedAt, ok: false, info: { error: e instanceof Error ? e.name : 'unknown' } })
      .catch(() => undefined);
    throw e;
  }
}
