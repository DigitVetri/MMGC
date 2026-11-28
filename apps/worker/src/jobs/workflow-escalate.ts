import type { Db } from '@mmgc/db';
import { escalateOverdue, type EscalationResult } from '@mmgc/workflow';

/** Stage 3a (track C): SLA escalation of overdue approval steps, every minute (Asia/Kolkata schedule). */
export const WORKFLOW_ESCALATE_JOB = 'workflow.escalate';
export const WORKFLOW_ESCALATE_CRON = '* * * * *';

/** One run: escalates every overdue step one or more levels (idempotent per level), at `now`. */
export async function runWorkflowEscalation(db: Db, now: Date = new Date()): Promise<EscalationResult> {
  return escalateOverdue(db, now);
}
