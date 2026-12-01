// Owner: 3b track F (body). The policy hook (spec §2.3, §2.8): the signature and the engine's handling of a decision are
// the 3b contract (workflow requests.ts moveFrom); F replaces the body with the policy store + condition evaluators.
import type { DbOrTx } from '@mmgc/db';
import type { PolicyDecision, PolicyRequestView } from './types';

/**
 * Asked before each CHECK / APPROVE step is assigned (never PAYOUT_*). APPROVE approves the step automatically
 * (approvals row with decided_by NULL + policy code/version/evidence, history POLICY_APPROVED); ROUTE_TO_ROLE sends an
 * MD APPROVE step to the OH (PolicyDecision). Policies never move money or gold. MMGC starts with no policies: null.
 */
export async function evaluatePolicies(_db: DbOrTx, _request: PolicyRequestView): Promise<PolicyDecision | null> {
  return null;
}
