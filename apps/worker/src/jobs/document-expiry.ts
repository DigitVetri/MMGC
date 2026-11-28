import type { Db } from '@mmgc/db';
import { todayIST } from '@mmgc/domain';
import { raiseDocumentExpiryAlerts } from '@mmgc/kyc';
import { recordJobRun } from '@mmgc/platform';

/** Nightly (IST): My-actions alerts for documents expiring within 30 days; the run is recorded in system_job_runs. */
export async function runDocumentExpiryJob(db: Db, now = new Date()): Promise<{ raised: number; today: string }> {
  const startedAt = new Date();
  const today = todayIST(now);
  try {
    const raised = await raiseDocumentExpiryAlerts(db, today);
    await recordJobRun(db, { job: 'documents.expiry', startedAt, ok: true, info: { today, raised } });
    return { raised, today };
  } catch (e) {
    await recordJobRun(db, { job: 'documents.expiry', startedAt, ok: false, info: { today, error: e instanceof Error ? e.name : 'unknown' } })
      .catch(() => undefined);
    throw e;
  }
}
