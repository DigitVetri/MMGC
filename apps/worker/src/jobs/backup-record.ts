import { workerHeartbeats, type Db } from '@mmgc/db';
import { completeActionItemsByDedupeKey, createActionItem, recordAudit } from '@mmgc/platform';
import { latestAuditAnchor } from './audit-verify';

const ALERT_ROLES = ['IT_ADMIN', 'MD'] as const;
const alertKey = (role: string) => `security.backupFailed:${role}`;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface BackupResult {
  key: string;
  bytes: number;
  pruned: number;
  pruneError?: string;
}

/**
 * Records a successful backup: audit row plus the `backup` heartbeat row health reads, and closes any open
 * backup-failure alerts. The audit row carries the latest audit seq/hash (D10 anchor), so every backup — and the next
 * dump, which contains this row — pins the chain as it was.
 */
export async function recordBackupSuccess(db: Db, r: BackupResult, at = new Date()): Promise<void> {
  const auditAnchor = await latestAuditAnchor(db);
  await recordAudit(db, { actorStaffId: null, action: 'system.backup', entityType: 'backup', entityId: r.key, after: { ...r, auditAnchor } });
  for (const role of ALERT_ROLES) await completeActionItemsByDedupeKey(db, alertKey(role));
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
  // My-actions alert (D10). No error text in it: messages can hold connection details.
  for (const role of ALERT_ROLES) {
    await createActionItem(db, { kind: 'security.backupFailed', assigneeRole: role, entityType: 'backup', dedupeKey: alertKey(role) })
      .catch((ae) => console.error('[backup] could not raise the backup-failure alert', ae instanceof Error ? ae.name : ae));
  }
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
