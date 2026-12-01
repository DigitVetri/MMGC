// Owner: 3b track F. Pure condition evaluators per policy type (every number MD-set; no LTV bands — explicit LTV %).
import { notImplemented3b, type PolicyConditions, type PolicyEvidence } from '@mmgc/domain';

/** The facts a policy is checked against (gathered by evaluatePolicies from the request and the customer's loans). */
export interface PolicyFacts {
  amountPaise: bigint;
  /** LTV after the request, bps (top-up: after; renewal / repeat loan: at the amount). */
  ltvBps: number | null;
  kycVerified: boolean;
  /** Interest dues left unpaid beyond grace in the window (repaymentHistory, contracts part 2). */
  overdueInWindow: boolean | null;
  closedLoans: number;
}

/** Whether the facts meet the conditions, with the evidence (each condition, threshold, value seen, passed). */
export function evaluatePolicyConditions(
  _conditions: PolicyConditions, _facts: PolicyFacts, _meta: { policyCode: string; policyVersion: number; evaluatedAt: Date },
): { matches: boolean; evidence: PolicyEvidence } {
  return notImplemented3b('f', 'evaluatePolicyConditions');
}
