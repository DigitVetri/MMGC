// Owner: 3a track C. Separation of duties for chain steps, and who a step's My-actions items go to.
import { and, appraisals, approvals, eq, inArray, staff, staffRoles, type DbOrTx, requests } from '@mmgc/db';
import { APPRAISER_OF_RECORD, RAISER, type ChainStep, type StepDecision, type StepKind } from '@mmgc/domain';
import { ALL_BRANCH_ROLES, can } from '@mmgc/platform';
import { decidingPermission, stepLabel } from './engine';

type RequestRow = typeof requests.$inferSelect;

export async function appraiserOfRecord(tx: DbOrTx, r: Pick<RequestRow, 'appraisalId'>): Promise<string | null> {
  if (!r.appraisalId) return null;
  const [a] = await tx.select({ by: appraisals.appraiserStaffId }).from(appraisals).where(eq(appraisals.id, r.appraisalId));
  return a?.by ?? null;
}

export interface RoundDecision { decidedBy: string | null; decision: StepDecision; stepKind: StepKind }

/** Decider of each step this round. */
export async function roundDeciders(tx: DbOrTx, requestId: string, round: number): Promise<Map<string, RoundDecision>> {
  const rows = await tx
    .select({ stepCode: approvals.stepCode, decidedBy: approvals.decidedBy, decision: approvals.decision, stepKind: approvals.stepKind })
    .from(approvals)
    .where(and(eq(approvals.requestId, requestId), eq(approvals.round, round)));
  return new Map(rows.map((a) => [a.stepCode, { decidedBy: a.decidedBy, decision: a.decision, stepKind: a.stepKind }]));
}

const isPayout = (k: StepKind) => k === 'PAYOUT_PREPARE' || k === 'PAYOUT_CHECK';

/** Deciders of the check / approval steps (not payout steps) of the latest round that has any. */
export async function approvalRoundDeciders(tx: DbOrTx, requestId: string): Promise<Map<string, RoundDecision>> {
  const rows = await tx
    .select({ round: approvals.round, stepCode: approvals.stepCode, decidedBy: approvals.decidedBy, decision: approvals.decision, stepKind: approvals.stepKind })
    .from(approvals)
    .where(and(eq(approvals.requestId, requestId), inArray(approvals.stepKind, ['CHECK', 'APPROVE'])));
  const latest = Math.max(0, ...rows.map((a) => a.round));
  return new Map(rows.filter((a) => a.round === latest).map((a) => [a.stepCode, { decidedBy: a.decidedBy, decision: a.decision, stepKind: a.stepKind }]));
}

/**
 * Why `staffId` may not do `step` of `r`, as the end of "The same person cannot …", or null. The DB trigger
 * approvals_before_insert / CHECKs repeat the chain's rules; the service adds the controller's separation of duties:
 * - the raiser never does any step (RAISER);
 * - the appraiser of record never checks or approves (whatever the chain lists — as the DB CHECK approvals_not_appraiser)
 *   and never prepares or checks the payout;
 * - whoever checked or approved this round never prepares or checks the payout;
 * - the deciders of the steps the chain's differentFrom names (this round).
 */
export async function twoPersonConflict(tx: DbOrTx, r: RequestRow, step: ChainStep, staffId: string): Promise<string | null> {
  if (staffId === r.raisedBy) return 'raise a request and also decide it';
  if ((await appraiserOfRecord(tx, r)) === staffId) {
    return isPayout(step.kind) ? 'appraise the gold and also prepare or check its payout' : 'appraise the gold and also check or approve the same request';
  }
  const deciders = await roundDeciders(tx, r.id, r.round);
  if (isPayout(step.kind)) {
    // D-1: a cancelled payout starts a new round with no check / approval rows of its own — the people who checked or
    // approved the request are those of the latest round that has them.
    for (const [code, d] of await approvalRoundDeciders(tx, r.id)) {
      if (d.decidedBy === staffId) return `decide “${stepLabel(code)}” and also prepare or check the payout`;
    }
  }
  for (const ref of step.differentFrom) {
    if (ref === RAISER || ref === APPRAISER_OF_RECORD) continue;
    if (deciders.get(ref)?.decidedBy === staffId) return `decide both “${stepLabel(ref)}” and “${stepLabel(step.code)}”`;
  }
  return null;
}

/**
 * The people a role-addressed step should reach: active staff with the step's role, in scope for the request's branch,
 * who hold the step's permission there and are not ruled out by twoPersonConflict. Empty = nobody can act now.
 */
export async function stepAudience(tx: DbOrTx, r: RequestRow, step: ChainStep, role = step.assigneeRole): Promise<string[]> {
  const holders = await tx
    .select({ id: staff.id, branchId: staff.branchId })
    .from(staff)
    .innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(and(eq(staffRoles.role, role), eq(staff.active, true)));
  const inScope = holders.filter((h) => ALL_BRANCH_ROLES.has(role) || h.branchId === r.branchId);
  if (inScope.length === 0) return [];
  const roleRows = await tx.select({ staffId: staffRoles.staffId, role: staffRoles.role }).from(staffRoles).where(inArray(staffRoles.staffId, inScope.map((h) => h.id)));
  const out: string[] = [];
  for (const h of inScope) {
    const roles = roleRows.filter((x) => x.staffId === h.id).map((x) => x.role);
    if (!can({ staffId: h.id, roles, branchId: h.branchId, ip: null }, decidingPermission(r, step), { branchId: r.branchId })) continue;
    if (await twoPersonConflict(tx, r, step, h.id)) continue;
    out.push(h.id);
  }
  return out;
}
