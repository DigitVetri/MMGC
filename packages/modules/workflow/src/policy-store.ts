// Owner: 3b track F. Auto-approval policies (PDF §12; spec §2.8): MD-only create / change (a new version with a reason,
// audited), any MD pauses at once (a new PAUSED version), the daily report. Replace the bodies, keep the signatures
// (s3b-contracts-report.md appendix). DB: policy_versions are append-only, consecutive, written by an MD (trigger).
import { notImplemented3b, type PolicyConditions, type PolicyStatus, type PolicyType } from '@mmgc/domain';
import type { Db, DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';

export interface PolicyRow {
  id: string;
  code: string;
  type: PolicyType;
  version: number;
  status: PolicyStatus;
  conditions: PolicyConditions;
  reason: string;
  changedByName: string | null;
  changedAt: Date;
}

export interface AutoApprovalRow {
  requestId: string;
  ref: string;
  type: string;
  stepCode: string;
  policyCode: string;
  policyVersion: number;
  /** 'APPROVE' (approvals row, decided_by NULL) or 'ROUTE_TO_ROLE' (history POLICY_ROUTED). */
  action: 'APPROVE' | 'ROUTE_TO_ROLE';
  evidence: Record<string, unknown>;
  at: Date;
}

/** policies.manage (MD): creates a policy or a new version `{ code, type, conditions, reason, expectedVersion }`. */
export async function savePolicyVersion(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ policyId: string; version: number }> {
  return notImplemented3b('f', 'savePolicyVersion');
}

/** policies.pause (any MD): a new PAUSED version at once `{ policyId, reason }` (and resume = a new ACTIVE version). */
export async function pausePolicy(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ version: number }> {
  return notImplemented3b('f', 'pausePolicy');
}

/** policies.manage / policies.report.view: every policy at its current version. */
export async function listPolicies(_db: DbOrTx, _actor: Actor): Promise<PolicyRow[]> {
  return notImplemented3b('f', 'listPolicies');
}

/** policies.report.view: the auto-approvals and routes of one IST business date (the daily report). */
export async function listAutoApprovals(_db: DbOrTx, _actor: Actor, _date: string): Promise<AutoApprovalRow[]> {
  return notImplemented3b('f', 'listAutoApprovals');
}

/** Worker job policies-daily-report: at policies.dailyReportTime (IST), policies.dailyReport items to the OH and every MD (once per date). */
export async function runPoliciesDailyReport(_db: Db, _now?: Date): Promise<{ sent: boolean }> {
  return notImplemented3b('f', 'runPoliciesDailyReport');
}
