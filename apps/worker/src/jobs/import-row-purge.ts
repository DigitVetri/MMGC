import type { Db } from '@mmgc/db';
import { purgeCommittedImportRows } from '@mmgc/imports';
import { recordJobRun } from '@mmgc/platform';

/**
 * Nightly (minor 9): empties the row copies of imports committed longer ago than the MD setting
 * imports.rowDataRetentionDays (issues and totals stay). The run is recorded in system_job_runs.
 */
export async function runImportRowPurgeJob(db: Db, now = new Date()): Promise<{ batches: number; rows: number }> {
  const startedAt = new Date();
  try {
    const r = await purgeCommittedImportRows(db, now);
    await recordJobRun(db, { job: 'imports.rowPurge', startedAt, ok: true, info: r });
    return r;
  } catch (e) {
    await recordJobRun(db, { job: 'imports.rowPurge', startedAt, ok: false, info: { error: e instanceof Error ? e.name : 'unknown' } })
      .catch(() => undefined);
    throw e;
  }
}
