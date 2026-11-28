import { workerHeartbeats, type Db } from '@mmgc/db';
import { recordAudit } from '@mmgc/platform';

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface BackupResult {
  key: string;
  bytes: number;
  pruned: number;
  pruneError?: string;
}

/** Records a successful backup: audit row plus the `backup` heartbeat row health reads. */
export async function recordBackupSuccess(db: Db, r: BackupResult, at = new Date()): Promise<void> {
  await recordAudit(db, { actorStaffId: null, action: 'system.backup', entityType: 'backup', entityId: r.key, after: r });
  const info = { key: r.key, bytes: r.bytes };
  await db
    .insert(workerHeartbeats)
    .values({ name: 'backup', beatAt: at, info })
    .onConflictDoUpdate({ target: workerHeartbeats.name, set: { beatAt: at, info } });
  if (r.pruneError) console.error(`[backup] ${r.key} stored but prune failed: ${r.pruneError}`);
}

export async function recordBackupFailure(db: Db, e: unknown): Promise<void> {
  await recordAudit(db, {
    actorStaffId: null,
    action: 'system.backup_failed',
    entityType: 'backup',
    reason: errMsg(e).slice(0, 500),
  }).catch((ae) => console.error('[backup] could not write system.backup_failed audit row', ae));
}

/** Runs a backup and records the outcome; rethrows on failure. */
export async function runAndRecordBackup(db: Db, run: () => Promise<BackupResult>): Promise<BackupResult> {
  let r: BackupResult;
  try {
    r = await run();
  } catch (e) {
    await recordBackupFailure(db, e);
    throw e;
  }
  await recordBackupSuccess(db, r);
  return r;
}
