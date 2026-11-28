/** How the audit page reports the nightly audit.verify job (D10). The page never walks the chain itself. */
export type AuditCheckStatus =
  | { kind: 'never' }
  | { kind: 'ok'; at: Date }
  | { kind: 'broken'; at: Date; seq: string }
  /** The last run could not finish (error, or no result). */
  | { kind: 'failed'; at: Date }
  /** The last good result is older than STALE_HOURS. */
  | { kind: 'stale'; at: Date };

export const AUDIT_VERIFY_JOB = 'audit.verify'; // worker: apps/worker/src/jobs/audit-verify.ts
const STALE_HOURS = 36;

interface RunLike { ok: boolean | null; info: unknown; startedAt: Date; finishedAt: Date | null }

export function auditCheckStatus(run: RunLike | null, now: Date): AuditCheckStatus {
  if (!run) return { kind: 'never' };
  const at = run.finishedAt ?? run.startedAt;
  const seq = (run.info as { brokenSeq?: unknown } | null)?.brokenSeq;
  if (run.ok === false && typeof seq === 'string') return { kind: 'broken', at, seq };
  if (run.ok !== true) return { kind: 'failed', at };
  if (now.getTime() - at.getTime() > STALE_HOURS * 3_600_000) return { kind: 'stale', at };
  return { kind: 'ok', at };
}
