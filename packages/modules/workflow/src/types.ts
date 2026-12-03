import type { ChainDefinition, RequestAction, RequestStatus, RequestSubjectType, RequestType, Role, StepDecision, StepKind } from '@mmgc/domain';

/** Server-side paging (same shape as @mmgc/customers). */
export interface PageQuery<SortId extends string = string> {
  /** 1-based. */
  page?: number;
  /** Default 50, max 200. */
  pageSize?: number;
  sort?: { id: SortId; desc: boolean };
}
export interface Page<T> {
  rows: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ChainVersionRow {
  requestType: string;
  version: number;
  definition: ChainDefinition;
  note: string | null;
  createdByName: string | null;
  createdAt: Date;
}

/**
 * raiseRequest input (validated inside; services accept `unknown`). `data` is validated per type
 * (GOLD_LOAN: goldLoanRequestDataSchema). amountPaise is canonical paise text (the chain conditions compare it).
 */
export interface RaiseRequestInput {
  type: RequestType;
  /** The customer the request is about — or, for a Stage 7 type, `subject` instead (exactly one of the two). */
  customerId?: string;
  subject?: { type: Exclude<RequestSubjectType, 'CUSTOMER'>; id: string };
  amountPaise: string | null;
  appraisalId?: string | null;
  loanId?: string | null;
  data: unknown;
}

export interface DecideStepInput {
  requestId: string;
  /** requests.version the screen showed (StaleEditError if it moved). */
  expectedVersion: number;
  decision: 'APPROVE' | 'RETURN' | 'REJECT';
  /** Required for RETURN and REJECT. */
  reason?: string | null;
}

export interface ResubmitInput {
  requestId: string;
  expectedVersion: number;
  /** Replaces requests.data (validated per type) and the amount, when given. */
  data?: unknown;
  amountPaise?: string | null;
  /** GOLD_LOAN: a new (COMPLETED) appraisal replaces the old one; re-checked by the service and the DB. */
  appraisalId?: string | null;
  /** The new appraisal's version the caller checked the choice against; refused when it changed since. */
  appraisalVersion?: number;
}

export interface ReassignInput {
  requestId: string;
  expectedVersion: number;
  /** One of them. A person must hold the step's permission (and branch). */
  toStaffId?: string | null;
  toRole?: Role | null;
  reason: string;
}

export interface CancelInput {
  requestId: string;
  expectedVersion: number;
  reason: string;
}

/** Where the request is after an action. */
export interface StepTransition {
  requestId: string;
  status: RequestStatus;
  currentStep: string | null;
  round: number;
  version: number;
}

export interface RequestSummary {
  id: string;
  ref: string;
  type: string;
  status: RequestStatus;
  round: number;
  currentStep: string | null;
  currentStepKind: StepKind | null;
  assigneeRole: Role | null;
  assigneeStaffId: string | null;
  assigneeName: string | null;
  /** null for a request about something else (Stage 7: an IPM member …; subjectType says what). */
  customerId: string | null;
  customerCid: string | null;
  /** The customer's name, or the subject's (an IPM member's) when the request is not about a customer. */
  customerName: string;
  subjectType: RequestSubjectType;
  subjectId: string | null;
  branchId: string;
  amountPaise: bigint | null;
  raisedBy: string;
  raisedByName: string;
  raisedAt: Date;
  /** When the current step started (requests.step_started_at). */
  stepStartedAt: Date | null;
  slaDueAt: Date | null;
  escalationLevel: number;
  version: number;
}

export interface RequestHistoryRow {
  seq: number;
  action: RequestAction;
  actorStaffId: string | null;
  actorName: string | null;
  round: number;
  fromStep: string | null;
  toStep: string | null;
  fromStatus: RequestStatus | null;
  toStatus: RequestStatus | null;
  reason: string | null;
  details: Record<string, unknown>;
  at: Date;
}

export interface ApprovalRow {
  round: number;
  stepCode: string;
  stepKind: StepKind;
  decision: StepDecision;
  decidedBy: string | null;
  decidedByName: string | null;
  reason: string | null;
  policyCode: string | null;
  policyVersion: number | null;
  decidedAt: Date;
}

/** A step of the pinned chain for this request, as the screen shows it. */
export interface PlannedStep {
  code: string;
  kind: StepKind;
  assigneeRole: Role;
  state: 'DONE' | 'CURRENT' | 'WAITING' | 'SKIPPED';
}

export interface RequestDetail extends RequestSummary {
  chainVersion: number;
  chain: ChainDefinition;
  data: unknown;
  appraisalId: string | null;
  loanId: string | null;
  plannedSteps: PlannedStep[];
  history: RequestHistoryRow[];
  approvals: ApprovalRow[];
  /** What the actor may do now (for buttons). */
  can: { decide: boolean; resubmit: boolean; reassign: boolean; cancel: boolean; close: boolean };
}

export type RequestSortId = 'raisedAt' | 'slaDueAt' | 'ref';

export interface RequestListQuery extends PageQuery<RequestSortId> {
  status?: RequestStatus[];
  type?: string;
  customerId?: string;
  /** Only requests waiting on the actor (by person, or by a role they hold in scope). */
  waitingOnMe?: boolean;
}

/**
 * What a 3b auto-approval policy decides about one CHECK / APPROVE step (plan §2 "Policy hook change"; spec §2.8):
 * - APPROVE: the step is approved by the policy (approvals row with decided_by NULL + policy code / version / evidence,
 *   history POLICY_APPROVED);
 * - ROUTE_TO_ROLE: an APPROVE step assigned to the MD goes to the OH instead (REPEAT_CUSTOMER_GOLD_LOAN — "OH only,
 *   skipping the MD step"); a person still decides it (requests.policy_route, history POLICY_ROUTED with the evidence).
 * Applied only to CHECK / APPROVE steps (never PAYOUT_*); ROUTE only to an APPROVE step whose role is MD, and the step
 * a route sent to the OH is never approved by a policy. null = people decide, as in 3a.
 */
export type PolicyDecision =
  | { action: 'APPROVE'; policyCode: string; policyVersion: number; evidence: Record<string, unknown> }
  | { action: 'ROUTE_TO_ROLE'; role: 'OH'; policyCode: string; policyVersion: number; evidence: Record<string, unknown> };

/** What evaluatePolicies sees (the request in its new state, the step about to be assigned). */
export interface PolicyRequestView {
  id: string;
  type: string;
  customerId: string | null;
  branchId: string;
  amountPaise: bigint | null;
  stepCode: string;
  stepKind: 'CHECK' | 'APPROVE';
  /** The role the chain assigns the step to. */
  stepRole: Role;
  round: number;
  loanId: string | null;
  appraisalId: string | null;
  data: unknown;
}

/** requests.policy_route: a policy sent this round's APPROVE step to another role (the OH); that role decides it. */
export interface PolicyRoute {
  round: number;
  stepCode: string;
  role: 'OH';
  policyCode: string;
  policyVersion: number;
}

export interface EscalationResult {
  /** Steps whose assignee was reminded (level 1). */
  reminded: number;
  /** Steps moved to the department head (2) or the OH (3). */
  escalated: number;
  /** Steps due for level 2 that could not reach a department head because org.roleDepartments is not set (or lacks the role). */
  blocked: number;
}
