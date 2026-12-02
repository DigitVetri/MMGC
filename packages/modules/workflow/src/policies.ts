// Owner: 3b track F (body). The policy hook (spec §2.3, §2.8): the signature and the engine's handling of a decision are
// the 3b contract (workflow requests.ts moveFrom); F replaces the body with the policy store + condition evaluators.
import { asc, desc, eq, inArray, policies, policyVersions, sql, type DbOrTx } from '@mmgc/db';
import {
  POLICY_REQUEST_TYPE, POLICY_TYPE_ACTION, SELECTABLE_POLICY_TYPES, policyConditionsSchema, todayIST, type PolicyConditions, type PolicyEvidence,
  type PolicyStatus, type PolicyType,
} from '@mmgc/domain';
import { evaluatePolicyConditions } from './policy-conditions';
import { gatherPolicyFacts, type PolicyFactsRequest } from './policy-facts';
import type { PolicyDecision, PolicyRequestView } from './types';

/** AM-6 (review m2): the policy's advisory lock key — exclusive to write a version, shared to evaluate it. */
export const policyLockKey = (policyId: string) => `policy:${policyId}`;

/** The policy types that may decide a request of this type (registered, selectable — never INTEREST_UPI_POSTING). */
export const policyTypesFor = (requestType: string): PolicyType[] =>
  SELECTABLE_POLICY_TYPES.filter((t) => POLICY_REQUEST_TYPE[t] === requestType);

/** Whether a policy of this type may act on this step: APPROVE on CHECK / APPROVE steps; ROUTE only on an MD approval. */
export const policyActsOnStep = (type: PolicyType, step: Pick<PolicyRequestView, 'stepKind' | 'stepRole'>): boolean =>
  POLICY_TYPE_ACTION[type] === 'APPROVE'
    ? step.stepKind === 'CHECK' || step.stepKind === 'APPROVE'
    : step.stepKind === 'APPROVE' && step.stepRole === 'MD';

/** The current (highest) version of a policy. */
export async function currentPolicyVersion(db: DbOrTx, policyId: string): Promise<{ version: number; status: PolicyStatus; conditions: unknown } | null> {
  const [v] = await db.select({ version: policyVersions.version, status: policyVersions.status, conditions: policyVersions.conditions })
    .from(policyVersions).where(eq(policyVersions.policyId, policyId)).orderBy(desc(policyVersions.version)).limit(1);
  return v ?? null;
}

export interface PolicyCheckResult {
  matches: boolean;
  /** null when the request is not the kind the policy is about or its data cannot be read. */
  evidence: PolicyEvidence | null;
}

/** One policy version's verdict on a request (read-only; the same evaluator the hook and the editor's preview use). */
export async function checkPolicy(
  db: DbOrTx, request: PolicyFactsRequest, policy: { code: string; version: number; conditions: PolicyConditions }, asOf: string, evaluatedAt: Date,
): Promise<PolicyCheckResult> {
  const facts = await gatherPolicyFacts(db, request, policy.conditions, asOf);
  if (!facts) return { matches: false, evidence: null };
  const r = evaluatePolicyConditions(policy.conditions, facts, { policyCode: policy.code, policyVersion: policy.version, evaluatedAt });
  return { matches: r.matches, evidence: r.evidence };
}

/**
 * Asked before each CHECK / APPROVE step is assigned (never PAYOUT_*). APPROVE approves the step automatically
 * (approvals row with decided_by NULL + policy code/version/evidence, history POLICY_APPROVED); ROUTE_TO_ROLE sends an
 * MD APPROVE step to the OH (PolicyDecision). Policies never move money or gold. MMGC starts with no policies: null.
 *
 * Reads, inside the request's transaction, each policy's current version under the policy's shared advisory lock (AM-6):
 * a pause or change that committed first is seen (the request goes to people); one still running waits for this
 * transaction, so a decision is only ever made under the version that is current when it commits (DB 0026 checks it).
 * Only ACTIVE versions decide; the first matching policy (by code) wins. Any condition not met, or any fact that cannot
 * be read (fail closed), leaves the step to people (null).
 */
export async function evaluatePolicies(db: DbOrTx, request: PolicyRequestView): Promise<PolicyDecision | null> {
  if (request.stepKind !== 'CHECK' && request.stepKind !== 'APPROVE') return null;
  const types = policyTypesFor(request.type).filter((t) => policyActsOnStep(t, request));
  if (types.length === 0) return null;
  const list = await db.select({ id: policies.id, code: policies.code, type: policies.type })
    .from(policies).where(inArray(policies.type, types)).orderBy(asc(policies.code));
  const asOf = todayIST();
  for (const p of list) {
    await db.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${policyLockKey(p.id)}, 0))`);
    const v = await currentPolicyVersion(db, p.id);
    if (!v || v.status !== 'ACTIVE') continue;
    const conditions = policyConditionsSchema.safeParse(v.conditions);
    if (!conditions.success || conditions.data.type !== p.type) continue;
    const r = await checkPolicy(db, request, { code: p.code, version: v.version, conditions: conditions.data }, asOf, new Date());
    if (!r.matches || !r.evidence) continue;
    const evidence = r.evidence as unknown as Record<string, unknown>;
    return POLICY_TYPE_ACTION[p.type] === 'ROUTE_TO_ROLE'
      ? { action: 'ROUTE_TO_ROLE', role: 'OH', policyCode: p.code, policyVersion: v.version, evidence }
      : { action: 'APPROVE', policyCode: p.code, policyVersion: v.version, evidence };
  }
  return null;
}
