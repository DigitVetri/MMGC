// Owner: 3a track C (Workflow engine). Replace the body, keep the signature.
import type { Db } from '@mmgc/db';
import { notImplemented3a } from '@mmgc/domain';
import type { EscalationResult } from './types';

/**
 * Worker job, every minute (Asia/Kolkata schedules; job name 'workflow.escalate'): for PENDING requests past
 * sla_due_at, level 0 → 1 reminds the assignee (action item `workflow.stepOverdue`); after
 * workflow.escalation.departmentHeadAfterHours → 2 (department head of the assignee role's department, `workflow.escalated`);
 * after ohAfterHours → 3 (OH). History ESCALATED (actor null), escalated_at. Idempotent per level (dedupeKey).
 */
export async function escalateOverdue(_db: Db, _now: Date = new Date()): Promise<EscalationResult> {
  return notImplemented3a('C', 'escalateOverdue');
}
