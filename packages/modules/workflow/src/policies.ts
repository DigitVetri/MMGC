// Implemented by the 3a contracts task: the policy hook (spec §2.3). Stage 3b adds auto-approval policies here.
import type { DbOrTx } from '@mmgc/db';
import type { PolicyDecision, PolicyRequestView } from './types';

/**
 * Asked before each step is assigned. A non-null decision approves the step automatically (approvals row with
 * decided_by NULL + policy code/version/evidence, history POLICY_APPROVED). Policies never move money or gold:
 * PAYOUT_* steps are always done by people. Stage 3a: no policies, always null.
 */
export async function evaluatePolicies(_db: DbOrTx, _request: PolicyRequestView): Promise<PolicyDecision | null> {
  return null;
}
