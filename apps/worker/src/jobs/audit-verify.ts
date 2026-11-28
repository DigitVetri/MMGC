import { auditLog, desc, type Db, type DbOrTx } from '@mmgc/db';
import { createActionItem, recordJobRun, verifyAuditChain } from '@mmgc/platform';

export const AUDIT_VERIFY_JOB = 'audit.verify';
const ALERT_ROLES = ['MD', 'IT_ADMIN'] as const;

/** The newest audit row's seq and hash: a fingerprint of the whole chain up to now (seq as a string). */
export async function latestAuditAnchor(db: DbOrTx): Promise<{ seq: string; hash: string } | null> {
  const [row] = await db.select({ seq: auditLog.seq, hash: auditLog.hash }).from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
  return row ? { seq: row.seq.toString(), hash: row.hash } : null;
}

export interface AuditVerifyResult {
  ok: boolean;
  brokenSeq: string | null;
  lastSeq: string | null;
  lastHash: string | null;
}

/**
 * D10 nightly job: walks the whole audit chain once (the audit page only reads the latest result) and records it in
 * system_job_runs. A broken chain raises one My-actions alert each for MD and IT Admin.
 */
export async function runAuditVerify(db: Db, startedAt = new Date()): Promise<AuditVerifyResult> {
  let result: AuditVerifyResult;
  try {
    const anchor = await latestAuditAnchor(db);
    const broken = await verifyAuditChain(db);
    result = { ok: broken === null, brokenSeq: broken?.toString() ?? null, lastSeq: anchor?.seq ?? null, lastHash: anchor?.hash ?? null };
  } catch (e) {
    await recordJobRun(db, { job: AUDIT_VERIFY_JOB, startedAt, ok: false, info: { error: e instanceof Error ? e.name : 'unknown' } });
    throw e;
  }
  await recordJobRun(db, {
    job: AUDIT_VERIFY_JOB, startedAt, ok: result.ok, info: { brokenSeq: result.brokenSeq, lastSeq: result.lastSeq, lastHash: result.lastHash },
  });
  if (!result.ok) {
    for (const role of ALERT_ROLES) {
      await createActionItem(db, {
        kind: 'security.auditChainBroken', assigneeRole: role, entityType: 'audit_log', href: '/admin/audit',
        params: { seq: result.brokenSeq }, dedupeKey: `security.auditChainBroken:${result.brokenSeq}:${role}`,
      });
    }
  }
  return result;
}
