// Owner: 3a track C (Workflow engine). Replace the body, keep the signature.
import type { Db } from '@mmgc/db';
import { notImplemented3a } from '@mmgc/domain';
import type { EscalationResult } from './types';

/**
 * Worker job, every minute (Asia/Kolkata schedules; job name 'workflow.escalate'): for PENDING requests, thresholds
 * are hours after sla_due_at per level (setting workflow.escalation): ≥ personAfterHours → 1 reminds the assignee
 * (action item `workflow.stepOverdue`); ≥ departmentHeadAfterHours → 2: the department head (staff.is_department_head)
 * of the department setting org.roleDepartments gives the assignee role (`workflow.escalated`); ≥ ohAfterHours → 3:
 * the OH of the request's branch. org.roleDepartments is required with no default (getRequiredSetting): while it is
 * not set, or lacks the role, level 2 is not reached — the step is counted `blocked` and MDs get one action item
 * `workflow.escalationBlocked` (dedupeKey `workflow.escalationBlocked`) — and level 3 still happens on time.
 * History ESCALATED (actor null), escalated_at. Idempotent per level (dedupeKey). requests.step_started_at marks when
 * the current step began (for SLA reports and Stage 7 staff-time costs).
 */
export async function escalateOverdue(_db: Db, _now: Date = new Date()): Promise<EscalationResult> {
  return notImplemented3a('C', 'escalateOverdue');
}
