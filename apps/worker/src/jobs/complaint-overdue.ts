import type { Db } from '@mmgc/db';
import { raiseOverdueComplaintItems } from '@mmgc/customers';
import { todayIST } from '@mmgc/domain';
import { recordJobRun } from '@mmgc/platform';

/** Daily: complaints past their deadline -> My-actions reminders for the owner and the OH (spec §2.5). */
export async function runComplaintOverdue(db: Db, now = new Date()): Promise<{ today: string; raised: number }> {
  const startedAt = new Date();
  const today = todayIST(now);
  try {
    const raised = await raiseOverdueComplaintItems(db, today);
    await recordJobRun(db, { job: 'complaints.overdue', startedAt, ok: true, info: { today, raised } });
    return { today, raised };
  } catch (e) {
    await recordJobRun(db, { job: 'complaints.overdue', startedAt, ok: false, info: { today, error: e instanceof Error ? e.name : 'Error' } });
    throw e;
  }
}
