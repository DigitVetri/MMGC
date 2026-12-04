// Owner: 3a track C (Workflow engine). Replace the bodies, keep the signatures.
import {
  actionItems, alias, and, appraisals, approvals, asc, count, customerEvents, customers, desc, investorPayoutRuns, investors, ipmMembers, pledges, eq, inArray, isNull, isUniqueViolation, loans, ne,
  or, payouts, requestHistory, requests, sql, staff, staffRoles, type DbOrTx, type Tx,
} from '@mmgc/db';
import { isUuid } from '@mmgc/domain';
import {
  REQUEST_STATUSES, REQUEST_SUBJECT_TYPES, REQUEST_TYPES, ROLES, lossSecondMdAbovePaise, positivePaiseString,
  type ChainDefinition, type ChainStep, type CustomerEventKind, type RequestAction, type RequestStatus, type RequestType, type Role, type StepKind,
  type StepLimitSetting,
} from '@mmgc/domain';
import {
  ALL_BRANCH_ROLES, ConflictError, ForbiddenError, NotFoundError, StaleEditError, TwoPersonViolation, ValidationError, assertCan,
  branchScope, can, completeActionItemsByDedupeKey, createActionItem, getRequiredSetting, getSetting, parseInput, recordAudit, rolesWith, toAuditJson, type Actor,
} from '@mmgc/platform';
import { assertFundedAtApproval } from './money-check';
import { z } from 'zod';
import { getChain } from './chains';
import {
  chainLimitSettings, decidingPermission, nextApplicableStep, slaDueAt, stepApplies, stepLabel, stepParams, stepPendingKey, type StepContext,
} from './engine';
import { evaluatePolicies } from './policies';
import { appraiserOfRecord, roundDeciders, stepAudience, twoPersonConflict } from './two-person';
import { nextRequestRef } from './ref';
import { REQUEST_TYPE_REGISTRY, assertRequestShape, completeHrefFor, parseRequestData, requestTypeEntry, returnedHrefFor } from './request-types';
import type { Page, PlannedStep, PolicyRoute, RequestDetail, RequestListQuery, RequestSortId, RequestSummary, StepTransition } from './types';

// ---------------------------------------------------------------------------------------------------------------------
// Input schemas (services accept `unknown`; the shapes are RaiseRequestInput … CancelInput in ./types).

const uuid = z.uuid('This record could not be found. Reload and try again.');
const reasonText = z.string().trim().min(3, 'Give a reason (at least 3 characters)').max(500, 'Keep the reason under 500 characters');
const version = z.number().int().min(1);

const raiseSchema = z
  .object({
    type: z.enum(REQUEST_TYPES),
    customerId: uuid.optional(),
    subject: z.object({ type: z.enum(REQUEST_SUBJECT_TYPES).exclude(['CUSTOMER']), id: uuid }).strict().optional(),
    amountPaise: positivePaiseString.nullable(),
    appraisalId: uuid.nullable().optional(),
    loanId: uuid.nullable().optional(),
    data: z.unknown(),
  })
  .strict()
  .refine((v) => (v.customerId === undefined) !== (v.subject === undefined), { message: 'Choose who the request is about', path: ['customerId'] });

const decideSchema = z
  .object({
    requestId: uuid,
    expectedVersion: version,
    decision: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    reason: z.string().nullable().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.decision === 'APPROVE') {
      // An approval may carry an optional note.
      if ((v.reason ?? '').trim().length > 500) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Keep the note under 500 characters' });
      return;
    }
    const r = reasonText.safeParse(v.reason ?? '');
    if (!r.success) ctx.addIssue({ code: 'custom', path: ['reason'], message: r.error.issues[0]!.message });
  });

const payoutStepSchema = z.object({ requestId: uuid, expectedVersion: version, kind: z.enum(['PAYOUT_PREPARE', 'PAYOUT_CHECK']) }).strict();

const resubmitSchema = z
  .object({
    requestId: uuid,
    expectedVersion: version,
    data: z.unknown().optional(),
    amountPaise: positivePaiseString.nullable().optional(),
    appraisalId: uuid.nullable().optional(),
    /** The new appraisal's version the caller checked the choice against (final review M9). */
    appraisalVersion: z.number().int().min(1).optional(),
  })
  .strict();

const reassignSchema = z
  .object({
    requestId: uuid,
    expectedVersion: version,
    toStaffId: uuid.nullable().optional(),
    toRole: z.enum(ROLES).nullable().optional(),
    reason: reasonText,
  })
  .strict()
  .refine((v) => !!v.toStaffId !== !!v.toRole, { message: 'Choose either a person or a role', path: ['toStaffId'] });

const cancelSchema = z.object({ requestId: uuid, expectedVersion: version, reason: reasonText }).strict();

/**
 * Per-type rules come from the request-type registry (request-types.ts, Stage 3b contracts): requests.data validation,
 * the appraisal / loan / amount rules and the data ↔ columns match, the raise permission, where a returned request is
 * picked up. GOLD_LOAN keeps its 3a behaviour.
 */
/** The raise permission of a request type (GOLD_LOAN's when the type is unknown: the schema then refuses it). */
const raisePermissionOf = (type: unknown) =>
  (REQUEST_TYPES as readonly unknown[]).includes(type) ? REQUEST_TYPE_REGISTRY[type as RequestType].raisePermission : 'requests.raise';

/** The open-request uniqueness a raise or resubmit ran into, in plain words. */
const OPEN_REQUEST_MESSAGE = (type: string) => (requestTypeEntry(type).appraisal === 'REQUIRED'
  ? 'This appraisal already has an open request.'
  : 'This loan or payment already has an open request of this kind. Finish or close it first.');

// ---------------------------------------------------------------------------------------------------------------------
// Shared engine pieces.

type RequestRow = typeof requests.$inferSelect;

interface HistoryEntry {
  action: RequestAction;
  actorStaffId: string | null;
  round: number;
  fromStep: string | null;
  toStep: string | null;
  fromStatus: RequestStatus | null;
  toStatus: RequestStatus | null;
  reason?: string | null;
  details?: Record<string, unknown>;
}

/** Collects history rows and writes them with consecutive seq numbers (the request row is locked by the caller). */
class History {
  readonly entries: HistoryEntry[] = [];
  add(e: HistoryEntry): HistoryEntry {
    this.entries.push(e);
    return e;
  }
  async write(tx: DbOrTx, requestId: string): Promise<void> {
    if (this.entries.length === 0) return;
    const [m] = await tx.select({ seq: sql<number>`coalesce(max(${requestHistory.seq}), 0)::int` }).from(requestHistory).where(eq(requestHistory.requestId, requestId));
    let seq = m?.seq ?? 0;
    await tx.insert(requestHistory).values(this.entries.map((e) => ({
      requestId, seq: ++seq, action: e.action, actorStaffId: e.actorStaffId, round: e.round, fromStep: e.fromStep, toStep: e.toStep,
      fromStatus: e.fromStatus, toStatus: e.toStatus, reason: e.reason ?? null,
      details: (toAuditJson(e.details ?? {}) as Record<string, unknown>) ?? {},
    })));
  }
}

async function lockRequest(tx: DbOrTx, id: string): Promise<RequestRow> {
  const [r] = await tx.select().from(requests).where(eq(requests.id, id)).for('update');
  if (!r) throw new NotFoundError('This request was not found.');
  return r;
}

/**
 * Stage 5: the takeover chain limits (REQUIRED settings — SettingNotSetError with the setting's own message while unset;
 * an unreadable value fails closed). Funded limits fall back to the takeover limits when takeover.approvalLimits.funded is
 * SAME; takeover.lossApproval reads as an amount (lossSecondMdAbovePaise).
 */
async function takeoverStepLimit(tx: DbOrTx, key: StepLimitSetting): Promise<bigint> {
  if (key === 'takeover.collectionTolerance.ohMayAcceptUpToPaise') return BigInt((await getRequiredSetting(tx, 'takeover.collectionTolerance')).ohMayAcceptUpToPaise);
  if (key === 'takeover.lossApproval.secondMdAbovePaise') return lossSecondMdAbovePaise(await getRequiredSetting(tx, 'takeover.lossApproval'));
  const l = await getRequiredSetting(tx, 'takeover.approvalLimits');
  const funded = l.funded.kind === 'OWN' ? l.funded.limits : l.takeover;
  switch (key) {
    case 'takeover.approvalLimits.ohMaxPaise': return BigInt(l.takeover.ohMaxPaise);
    case 'takeover.approvalLimits.oneMdMaxPaise': return BigInt(l.takeover.oneMdMaxPaise);
    case 'takeover.approvalLimits.fundedOhMaxPaise': return BigInt(funded.ohMaxPaise);
    case 'takeover.approvalLimits.fundedOneMdMaxPaise': return BigInt(funded.oneMdMaxPaise);
    case 'takeover.approvalLimits.paymentCorrectionMaxPaise': return BigInt(l.paymentCorrection.accountsHeadAndOhMaxPaise);
    default: throw new Error(`Unknown approval limit ${key}`);
  }
}

/**
 * Limits for the conditions of the steps at or after `fromIndex` only — a limit that no step still ahead needs is not
 * read, so an unreadable approval.limits cannot block a payout already past the approvals.
 */
async function stepContext(tx: DbOrTx, chain: ChainDefinition, amountPaise: bigint | null, fromIndex = 0): Promise<StepContext> {
  const limits: StepContext['limits'] = {};
  for (const key of chainLimitSettings({ ...chain, steps: chain.steps.slice(fromIndex) })) {
    // Money limits fail closed (D6): an unreadable stored value throws SettingUnreadableError; approval.limits is required
    // with no default (integration), so while no MD has set it SettingNotSetError refuses in plain words.
    if (key === 'approval.limits.ohMaxPaise') limits[key] = BigInt((await getRequiredSetting(tx, 'approval.limits')).ohMaxPaise);
    else if (key === 'waivers.approvals.ohMaxPaise') limits[key] = BigInt((await getRequiredSetting(tx, 'waivers.approvals')).ohMaxPaise);
    else if (key === 'ipm.approvals.ohMaxPaise') limits[key] = BigInt((await getRequiredSetting(tx, 'ipm.approvals')).ohMaxPaise);
    else if (key === 'ipm.approvals.oneMdMaxPaise') limits[key] = BigInt((await getRequiredSetting(tx, 'ipm.approvals')).oneMdMaxPaise);
    else if (key.startsWith('pledging.approvalLimits.')) {
      const [, , which, field] = key.split('.') as [string, string, 'pledge' | 'release', 'ohMaxPaise' | 'oneMdMaxPaise'];
      limits[key] = BigInt((await getRequiredSetting(tx, 'pledging.approvalLimits'))[which][field]);
    }
    else limits[key] = await takeoverStepLimit(tx, key);
  }
  return { amountPaise, limits };
}

const stepAt = (chain: ChainDefinition, code: string | null): { step: ChainStep; index: number } => {
  const index = chain.steps.findIndex((s) => s.code === code);
  if (index === -1) throw new ConflictError('This request is not waiting at a step of its approval chain.');
  return { step: chain.steps[index]!, index };
};

/** The request's state columns for "waiting at `step`" or "finished". */
type StateUpdate = Pick<RequestRow, 'status' | 'currentStep' | 'assigneeRole' | 'assigneeStaffId' | 'stepStartedAt' | 'slaDueAt' | 'escalationLevel' | 'escalatedAt' | 'closedAt' | 'policyRoute'>;

const finished = (status: 'COMPLETED' | 'REJECTED' | 'CANCELLED' | 'RETURNED', now: Date): StateUpdate => ({
  status, currentStep: null, assigneeRole: null, assigneeStaffId: null, stepStartedAt: null, slaDueAt: null, escalationLevel: 0,
  escalatedAt: null, closedAt: status === 'RETURNED' ? null : now, policyRoute: null,
});



/**
 * Moves a request to the first step at or after `fromIndex` whose condition holds: skipped steps write STEP_SKIPPED,
 * a 3b policy may approve a CHECK/APPROVE step on its own (POLICY_APPROVED; never PAYOUT_*), past the last step the
 * request is COMPLETED. Returns the new state (the caller writes it).
 */
async function moveFrom(
  tx: DbOrTx, r: RequestRow, chain: ChainDefinition, fromIndex: number, ctx: StepContext, round: number, now: Date, history: History,
  fromStep: string | null,
): Promise<StateUpdate> {
  let index = fromIndex;
  let prev = fromStep;
  for (;;) {
    const next = nextApplicableStep(chain, index, ctx);
    for (const s of next.skipped) {
      history.add({ action: 'STEP_SKIPPED', actorStaffId: null, round, fromStep: s.code, toStep: s.code, fromStatus: 'PENDING', toStatus: 'PENDING', details: { step: s.code, when: s.when } });
    }
    if (!next.step) {
      history.add({ action: 'COMPLETED', actorStaffId: null, round, fromStep: prev, toStep: null, fromStatus: 'PENDING', toStatus: 'COMPLETED' });
      return finished('COMPLETED', now);
    }
    const step = next.step;
    let assigneeRole: Role = step.assigneeRole;
    let policyRoute: PolicyRoute | null = null;
    if (step.kind === 'CHECK' || step.kind === 'APPROVE') {
      const decision = await evaluatePolicies(tx, {
        id: r.id, type: r.type, customerId: r.customerId, branchId: r.branchId, amountPaise: ctx.amountPaise, stepCode: step.code, stepKind: step.kind,
        stepRole: step.assigneeRole, round, loanId: r.loanId, appraisalId: r.appraisalId, data: r.data,
      });
      if (decision?.action === 'APPROVE') {
        await tx.insert(approvals).values({
          requestId: r.id, round, stepCode: step.code, stepKind: step.kind, decision: 'APPROVED', decidedBy: null, raiserStaffId: r.raisedBy,
          policyCode: decision.policyCode, policyVersion: decision.policyVersion, evidence: toAuditJson(decision.evidence) as Record<string, unknown>,
        });
        history.add({ action: 'POLICY_APPROVED', actorStaffId: null, round, fromStep: step.code, toStep: step.code, fromStatus: 'PENDING', toStatus: 'PENDING', details: { policyCode: decision.policyCode, policyVersion: decision.policyVersion } });
        index = next.index + 1;
        prev = step.code;
        continue;
      }
      // Stage 3b: a route applies only to an MD approval step; the routed step is decided by a person of that role.
      if (decision?.action === 'ROUTE_TO_ROLE' && step.kind === 'APPROVE' && step.assigneeRole === 'MD') {
        assigneeRole = decision.role;
        policyRoute = { round, stepCode: step.code, role: decision.role, policyCode: decision.policyCode, policyVersion: decision.policyVersion };
        history.add({
          action: 'POLICY_ROUTED', actorStaffId: null, round, fromStep: step.code, toStep: step.code, fromStatus: 'PENDING', toStatus: 'PENDING',
          details: { policyCode: decision.policyCode, policyVersion: decision.policyVersion, toRole: decision.role, evidence: decision.evidence },
        });
      }
    }
    const hours = (await getSetting(tx, 'sla.hours'))[step.slaKey];
    return {
      status: 'PENDING', currentStep: step.code, assigneeRole, assigneeStaffId: null, stepStartedAt: now,
      slaDueAt: slaDueAt(now, hours), escalationLevel: 0, escalatedAt: null, closedAt: null, policyRoute,
    };
  }
}

/** Closes the open My-actions items whose dedupe key is `key` or starts with `key:`. */
async function closeItems(tx: DbOrTx, key: string, doneBy: string | null): Promise<void> {
  await tx
    .update(actionItems)
    .set({ doneAt: sql`now()`, doneBy })
    .where(and(isNull(actionItems.doneAt), or(eq(actionItems.dedupeKey, key), sql`starts_with(${actionItems.dedupeKey}, ${`${key}:`})`)));
}

/** Closes the items of the step's assignee (pending, and the level-1 reminder), keeping department-head / OH escalations. */
async function closeAssigneeItems(tx: DbOrTx, key: string, doneBy: string | null): Promise<void> {
  await tx
    .update(actionItems)
    .set({ doneAt: sql`now()`, doneBy })
    .where(and(isNull(actionItems.doneAt), or(
      inArray(actionItems.dedupeKey, [key, `${key}:L1`]),
      sql`starts_with(${actionItems.dedupeKey}, ${`${key}:to:`})`,
      sql`starts_with(${actionItems.dedupeKey}, ${`${key}:L1:`})`,
    )));
}

/** The name shown with a request: its customer's, or (Stage 7) its subject's — an IPM member's. */
async function customerName(tx: DbOrTx, customerId: string | null, subjectId?: string | null): Promise<string> {
  if (customerId) {
    const [c] = await tx.select({ name: customers.fullName }).from(customers).where(eq(customers.id, customerId));
    return c?.name ?? '';
  }
  if (!subjectId) return '';
  const [m] = await tx.select({ name: ipmMembers.fullName }).from(ipmMembers).where(eq(ipmMembers.id, subjectId));
  if (m) return m.name;
  const [p] = await tx.select({ ref: pledges.ref, name: ipmMembers.fullName }).from(pledges).innerJoin(ipmMembers, eq(ipmMembers.id, pledges.memberId)).where(eq(pledges.id, subjectId));
  if (p) return `${p.name} · ${p.ref}`;
  const [v] = await tx.select({ ref: investors.ref, name: investors.fullName }).from(investors).where(eq(investors.id, subjectId));
  if (v) return `${v.name} · ${v.ref}`;
  const [run] = await tx.select({ ref: investorPayoutRuns.ref }).from(investorPayoutRuns).where(eq(investorPayoutRuns.id, subjectId));
  return run ? `Investor payout run ${run.ref}` : '';
}

/** The branch of a Stage 7 subject (a request about it is raised and scoped there). */
async function subjectBranch(tx: DbOrTx, subject: { type: string; id: string }): Promise<string | null> {
  if (subject.type === 'IPM_MEMBER') {
    const [m] = await tx.select({ branchId: ipmMembers.branchId }).from(ipmMembers).where(eq(ipmMembers.id, subject.id));
    return m?.branchId ?? null;
  }
  if (subject.type === 'PLEDGE') {
    const [p] = await tx.select({ branchId: pledges.branchId }).from(pledges).where(eq(pledges.id, subject.id));
    return p?.branchId ?? null;
  }
  if (subject.type === 'PAYOUT_RUN') {
    const [r] = await tx.select({ branchId: investorPayoutRuns.branchId }).from(investorPayoutRuns).where(eq(investorPayoutRuns.id, subject.id));
    return r?.branchId ?? null;
  }
  if (subject.type === 'INVESTOR') {
    const [i] = await tx.select({ branchId: investors.branchId }).from(investors).where(eq(investors.id, subject.id));
    return i?.branchId ?? null;
  }
  return null;
}

/**
 * Stage 7: requests.customer_id is null for a request about something else (an IPM member …). Code that handles a
 * customer's request (every Stage 3–6 type) reads its customer through this — never silently without one.
 */
export function requestCustomerId(r: { customerId: string | null }): string {
  if (!r.customerId) throw new Error('workflow: this request is not about a customer');
  return r.customerId;
}

export const requestHref = (requestId: string) => `/approvals?open=${requestId}`;
/** Where the raiser picks a RETURNED request up again (contract: the gold-loan journey resumes by request id). */
const returnedHref = (r: RequestRow) => returnedHrefFor(r.type, r.id);

/**
 * The My-actions items for the step the request now waits at (`r` already in its new state). A step given to a person
 * gets one item (key `workflow.step:<id>:<round>:<step>`). A role step goes to each person who can act on it
 * (stepAudience: not the raiser, the appraiser of record or an excluded earlier decider), key `<that>:to:<staffId>`;
 * when nobody can act yet it falls back to one role item with the plain key, so it is never lost.
 */
async function raiseStepItem(tx: DbOrTx, r: RequestRow, s: StateUpdate, round: number, chain: ChainDefinition, overdue = false): Promise<void> {
  if (s.status !== 'PENDING' || !s.currentStep) return;
  const key = stepPendingKey(r.id, round, s.currentStep);
  const base = {
    kind: 'workflow.stepPending', branchId: r.branchId, entityType: 'request', entityId: r.id, href: requestHref(r.id),
    params: stepParams(r.ref, s.currentStep, await customerName(tx, r.customerId, r.subjectId)), dueAt: s.slaDueAt,
  };
  // Final review M3: a step reassigned after its deadline passed also gives the new people the level-1 reminder (the
  // deadline belongs to the step, so it is not restarted; escalation will not send level 1 again).
  const remind = async (to: { assigneeStaffId: string } | { assigneeRole: Role }, suffix: string) => {
    if (overdue) await createActionItem(tx, { ...base, ...to, kind: 'workflow.stepOverdue', dedupeKey: `${key}:L1${suffix}` });
  };
  if (s.assigneeStaffId) {
    await createActionItem(tx, { ...base, assigneeStaffId: s.assigneeStaffId, dedupeKey: key });
    await remind({ assigneeStaffId: s.assigneeStaffId }, '');
    return;
  }
  const step = chain.steps.find((x) => x.code === s.currentStep)!;
  const role = s.assigneeRole ?? step.assigneeRole;
  const people = await stepAudience(tx, { ...r, ...s, round }, step, role);
  if (people.length === 0) {
    await createActionItem(tx, { ...base, assigneeRole: role, dedupeKey: key });
    await remind({ assigneeRole: role }, '');
    return;
  }
  for (const id of people) {
    await createActionItem(tx, { ...base, assigneeStaffId: id, dedupeKey: `${key}:to:${id}` });
    await remind({ assigneeStaffId: id }, `:${id}`);
  }
}

async function customerEvent(tx: DbOrTx, r: RequestRow, kind: CustomerEventKind, actorStaffId: string | null, summary: Record<string, unknown>) {
  if (!r.customerId) return; // Stage 7: a request about an IPM member, a pledge … is on no customer's timeline.
  await tx.insert(customerEvents).values({
    customerId: r.customerId, kind, actorStaffId, entityType: 'request', entityId: r.id,
    summary: (toAuditJson({ ref: r.ref, type: r.type, ...summary }) as Record<string, unknown>) ?? {},
  });
}

async function writeState(tx: DbOrTx, r: RequestRow, set: Partial<RequestRow>, bump = true): Promise<RequestRow> {
  const [u] = await tx
    .update(requests)
    .set({ ...set, ...(bump ? { version: r.version + 1 } : {}) })
    .where(and(eq(requests.id, r.id), eq(requests.version, r.version)))
    .returning();
  if (!u) throw new StaleEditError();
  if (u.status === 'COMPLETED' && r.status !== 'COMPLETED') await raiseToCompleteItem(tx, u);
  return u;
}

/** Final review P-I2: the My-actions key of "an approved request is waiting to be carried out". */
export const toCompleteItemKey = (requestId: string) => `workflow.toComplete:${requestId}`;

/**
 * Final review P-I2: a request whose chain is COMPLETED but whose work a service still has to do (completion SERVICE:
 * reversal, credit adjustment, part release, renewal, opening correction, imported scheme) tells its raiser, with a link
 * to the screen that does it. One per request; closed by the completing service (closeToCompleteItem) or a withdrawal.
 * The back-dated payment has its own item (payments.backdateApproved).
 */
async function raiseToCompleteItem(tx: DbOrTx, u: RequestRow): Promise<void> {
  const entry = requestTypeEntry(u.type);
  if (entry.completion.by !== 'SERVICE' || u.type === 'PAYMENT_BACKDATE') return;
  await createActionItem(tx, {
    kind: 'workflow.toComplete', assigneeStaffId: u.raisedBy, branchId: u.branchId, entityType: 'request', entityId: u.id,
    href: completeHrefFor(u.type, { id: u.id, loanId: u.loanId, data: u.data }),
    params: { ref: u.ref, type: u.type, customer: await customerName(tx, u.customerId, u.subjectId) }, dedupeKey: toCompleteItemKey(u.id),
  });
}

/** P-I2: the completing service (or a withdrawal) closes the request's "carry it out" item. */
export async function closeToCompleteItem(tx: DbOrTx, requestId: string, doneBy: string | null): Promise<void> {
  await completeActionItemsByDedupeKey(tx, toCompleteItemKey(requestId), doneBy);
}

/** P-I3: the words every completing service uses for a withdrawn approval. */
export const WITHDRAWN_APPROVAL_MESSAGE = 'This approval was withdrawn. Raise a new request if it is still needed.';

/**
 * Final review P-I3: marks an approved (COMPLETED) request withdrawn — its work was never carried out and no longer can be
 * (or is no longer wanted). The caller (lending's withdrawApprovedRequest) has locked the request, checked who may do it
 * and that nothing was carried out. The status stays COMPLETED (a closed request is never reopened, DB); withdrawn_* set
 * once (DB), history CANCELLED with details.withdrawnAfterApproval, its open items closed, customer event, audit.
 */
export async function markApprovalWithdrawn(tx: Tx, actor: Actor, requestId: string, reason: string): Promise<{ ref: string }> {
  const r = await lockRequest(tx, requestId);
  if (r.status !== 'COMPLETED') throw new ConflictError('Only an approved request can be withdrawn.');
  if (r.withdrawnAt) throw new ConflictError('This approval was already withdrawn.');
  const text = parseInput(z.object({ reason: reasonText }).strict(), { reason }).reason;
  const u = await writeState(tx, r, { withdrawnAt: new Date(), withdrawnBy: actor.staffId, withdrawnReason: text });
  const history = new History();
  history.add({
    action: 'CANCELLED', actorStaffId: actor.staffId, round: r.round, fromStep: null, toStep: null, fromStatus: 'COMPLETED', toStatus: 'COMPLETED',
    reason: text, details: { withdrawnAfterApproval: true },
  });
  await history.write(tx, r.id);
  await closeToCompleteItem(tx, r.id, actor.staffId);
  await completeActionItemsByDedupeKey(tx, `payments.backdateApproved:${r.id}`, actor.staffId);
  await customerEvent(tx, u, 'REQUEST_DECIDED', actor.staffId, { decision: 'WITHDRAW', status: 'COMPLETED' });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'request.approval_withdrawn', entityType: 'request', entityId: r.id,
    before: { status: r.status, withdrawn: false }, after: { status: u.status, withdrawn: true }, reason: text, ip: actor.ip,
  });
  return { ref: r.ref };
}

const transition = (u: RequestRow): StepTransition => ({ requestId: u.id, status: u.status, currentStep: u.currentStep, round: u.round, version: u.version });

async function assertMayDecide(tx: DbOrTx, actor: Actor, r: RequestRow, step: ChainStep): Promise<void> {
  assertCan(actor, decidingPermission(r, step), { branchId: r.branchId });
  if (r.assigneeStaffId && r.assigneeStaffId !== actor.staffId) {
    throw new ForbiddenError('This step was given to another person. Ask an OH to reassign it if needed.');
  }
  const why = await twoPersonConflict(tx, r, step, actor.staffId);
  if (why) throw new TwoPersonViolation(why);
}

// ---------------------------------------------------------------------------------------------------------------------
// Mutations.

/**
 * Raises and submits a request (requests.raise; branch = the customer's). Validates `input` (RaiseRequestInput) and its
 * data per type, pins the current chain version (frozen for the request's life — DB guard), asks evaluatePolicies
 * (null in 3a), moves to the first step whose `when` holds (writing STEP_SKIPPED for the others; `when` limits such as
 * approval.limits is read with getRequiredSetting — fail closed, refused while unset), sets step_started_at = now and sla_due_at from
 * sla.hours[step.slaKey], creates the
 * My-actions item `workflow.stepPending` (dedupeKey `workflow.step:<requestId>:<round>:<step>`), history SUBMITTED,
 * customer event REQUEST_RAISED, audit 'request.raised'. Ref from nextRequestRef. May run inside a caller's transaction.
 */
export async function raiseRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string } & StepTransition> {
  // The type's raise permission (registry): requests.raise for GOLD_LOAN, the 3b permission for each 3b type.
  const raisePermission = raisePermissionOf((input as { type?: unknown } | null)?.type);
  assertCan(actor, raisePermission);
  const inp = parseInput(raiseSchema, input);
  const data = parseRequestData(inp.type, inp.data);
  const appraisalId = inp.appraisalId ?? null;
  assertRequestShape(inp.type, data, { amountPaise: inp.amountPaise, appraisalId, loanId: inp.loanId ?? null });
  try {
    return await db.transaction(async (tx) => {
      let c: { id: string | null; branchId: string };
      if (inp.customerId) {
        const [cust] = await tx.select({ id: customers.id, branchId: customers.branchId }).from(customers).where(eq(customers.id, inp.customerId));
        if (!cust || !can(actor, raisePermission, { branchId: cust.branchId })) throw new NotFoundError('This customer was not found.');
        c = cust;
      } else {
        const branchId = await subjectBranch(tx, inp.subject!);
        if (!branchId || !can(actor, raisePermission, { branchId })) throw new NotFoundError('This record was not found.');
        c = { id: null, branchId };
      }
      const chainRow = await getChain(tx, inp.type);
      const chain = chainRow.definition;
      const amount = inp.amountPaise === null ? null : BigInt(inp.amountPaise);
      const ctx = await stepContext(tx, chain, amount);
      const first = nextApplicableStep(chain, 0, ctx);
      if (!first.step) throw new ValidationError('No step of the approval chain applies to this request. Ask an MD to check the chain.');
      const now = new Date();
      const ref = await nextRequestRef(tx);
      const [inserted] = await tx
        .insert(requests)
        .values({
          ref, type: inp.type, chainVersion: chainRow.version, customerId: c.id, branchId: c.branchId, status: 'PENDING', round: 1,
          subjectType: inp.subject?.type ?? 'CUSTOMER', subjectId: inp.subject?.id ?? null,
          currentStep: first.step.code, assigneeRole: first.step.assigneeRole, amountPaise: amount, data: data as Record<string, unknown>,
          appraisalId, loanId: inp.loanId ?? null, raisedBy: actor.staffId, raisedAt: now, stepStartedAt: now,
        })
        .returning();
      const r = inserted!;
      const history = new History();
      const submitted = history.add({ action: 'SUBMITTED', actorStaffId: actor.staffId, round: 1, fromStep: null, toStep: null, fromStatus: null, toStatus: 'PENDING' });
      const state = await moveFrom(tx, r, chain, 0, ctx, 1, now, history, null);
      submitted.toStep = state.currentStep;
      submitted.toStatus = state.status;
      const u = await writeState(tx, r, state, false);
      await history.write(tx, r.id);
      await raiseStepItem(tx, u, state, 1, chain);
      await customerEvent(tx, u, 'REQUEST_RAISED', actor.staffId, { amountPaise: inp.amountPaise });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'request.raised', entityType: 'request', entityId: r.id,
        after: { ref, type: inp.type, chainVersion: chainRow.version, customerId: c.id, subject: inp.subject ?? null, amountPaise: inp.amountPaise, appraisalId, step: u.currentStep, status: u.status },
        ip: actor.ip,
      });
      return { ...transition(u), ref };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError(OPEN_REQUEST_MESSAGE(inp.type));
    throw e;
  }
}

/** Approves the current step (approvals row + history), then moves on; shared by decideStep and completePayoutStep. */
async function approveAndMove(
  tx: DbOrTx, actor: Actor, r: RequestRow, chain: ChainDefinition, step: ChainStep, index: number, now: Date, ctx: StepContext, note: string | null,
) {
  await tx.insert(approvals).values({ requestId: r.id, round: r.round, stepCode: step.code, stepKind: step.kind, decision: 'APPROVED', decidedBy: actor.staffId, raiserStaffId: r.raisedBy, reason: note });
  const history = new History();
  const approved = history.add({ action: 'APPROVED', actorStaffId: actor.staffId, round: r.round, fromStep: step.code, toStep: null, fromStatus: 'PENDING', toStatus: 'PENDING', reason: note });
  const state = await moveFrom(tx, r, chain, index + 1, ctx, r.round, now, history, step.code);
  approved.toStep = state.currentStep;
  approved.toStatus = state.status;
  const u = await writeState(tx, r, state);
  await history.write(tx, r.id);
  await closeItems(tx, stepPendingKey(r.id, r.round, step.code), actor.staffId);
  await raiseStepItem(tx, u, state, r.round, chain);
  return u;
}

const LIMIT_CHANGED = 'The approval limit changed; send this back so it routes to the right approver.';

/** The current step's condition still holds at today's limits (fail closed); limits for the steps ahead come with it. */
async function recheckedContext(tx: DbOrTx, r: RequestRow, chain: ChainDefinition, step: ChainStep, index: number): Promise<StepContext> {
  const ctx = await stepContext(tx, chain, r.amountPaise, index);
  if (!stepApplies(step, ctx)) throw new ConflictError(LIMIT_CHANGED);
  return ctx;
}

/**
 * Approve / return / reject the current CHECK or APPROVE step (DecideStepInput). The actor needs the step's
 * permission (in the request's branch), must not be the raiser (DB CHECK too) nor anyone listed in the step's
 * differentFrom — earlier steps' deciders this round and APPRAISER_OF_RECORD (the request's appraisal's appraiser);
 * the DB trigger approvals_before_insert repeats all of it. Every step move sets step_started_at. RETURN → RETURNED (raiser resubmits); REJECT → REJECTED; APPROVE → next applicable step or, at the
 * end, COMPLETED. PAYOUT_* steps are refused here (use preparePayout / checkPayout). Closes/opens action items,
 * history, customer event REQUEST_DECIDED, audit. StaleEditError on an old expectedVersion.
 */
export async function decideStep(db: DbOrTx, actor: Actor, input: unknown): Promise<StepTransition> {
  const inp = parseInput(decideSchema, input);
  return db.transaction(async (tx) => {
    const r = await lockRequest(tx, inp.requestId);
    if (!can(actor, 'requests.view', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
    if (r.version !== inp.expectedVersion) throw new StaleEditError();
    if (r.status !== 'PENDING') throw new ConflictError('This request is no longer waiting for a decision.');
    const chain = (await getChain(tx, r.type, r.chainVersion)).definition;
    const { step, index } = stepAt(chain, r.currentStep);
    if (step.kind === 'PAYOUT_PREPARE' || step.kind === 'PAYOUT_CHECK') {
      throw new ValidationError('This step is a payout. Prepare or check it on the Payouts screen.');
    }
    await assertMayDecide(tx, actor, r, step);
    const now = new Date();
    const reason = inp.reason?.trim() || null;
    let u: RequestRow;
    if (inp.decision === 'APPROVE') {
      const ctx = await recheckedContext(tx, r, chain, step, index);
      u = await approveAndMove(tx, actor, r, chain, step, index, now, ctx, reason);
      // Stage 7 · E: an approval that moves money (the request completes, or goes on to its payout) passes the funding check.
      if (u.status === 'COMPLETED' || (u.currentStep !== null && stepAt(chain, u.currentStep).step.kind === 'PAYOUT_PREPARE')) {
        await assertFundedAtApproval(tx, actor.staffId, { id: r.id, type: r.type, branchId: r.branchId, amountPaise: r.amountPaise });
      }
      // H (track A's For H): an approved back-dated payment waits at the counter — its raiser is told to post it (the
      // item closes when the payment is posted).
      if (u.status === 'COMPLETED' && r.type === 'PAYMENT_BACKDATE' && r.loanId) {
        const [l] = await tx.select({ subHead: loans.subHead }).from(loans).where(eq(loans.id, r.loanId));
        await createActionItem(tx, {
          kind: 'payments.backdateApproved', assigneeStaffId: r.raisedBy, branchId: r.branchId, entityType: 'request', entityId: r.id,
          href: `/loans/${r.loanId}`, params: { ref: r.ref, subHead: l?.subHead ?? '' }, dedupeKey: `payments.backdateApproved:${r.id}`,
        });
      }
    } else {
      const decision = inp.decision === 'RETURN' ? 'RETURNED' : 'REJECTED';
      await tx.insert(approvals).values({ requestId: r.id, round: r.round, stepCode: step.code, stepKind: step.kind, decision, decidedBy: actor.staffId, raiserStaffId: r.raisedBy, reason });
      const state = finished(decision, now);
      u = await writeState(tx, r, state);
      const history = new History();
      history.add({ action: decision, actorStaffId: actor.staffId, round: r.round, fromStep: step.code, toStep: null, fromStatus: 'PENDING', toStatus: decision, reason });
      await history.write(tx, r.id);
      await closeItems(tx, stepPendingKey(r.id, r.round, step.code), actor.staffId);
      // Product owner, 30 Nov (Q2): a rejected gold-loan request frees its appraisal in the same transaction (audited), so
      // a new request can reuse it while its gold rate is still young enough (the submit checks run again).
      if (decision === 'REJECTED' && r.appraisalId) await freeRequestAppraisal(tx, actor, u, r.appraisalId, 'Request rejected');
      if (decision === 'RETURNED') {
        await createActionItem(tx, {
          kind: 'workflow.returned', assigneeStaffId: r.raisedBy, branchId: r.branchId, entityType: 'request', entityId: r.id,
          href: returnedHref(r), params: stepParams(r.ref, step.code, await customerName(tx, r.customerId, r.subjectId)),
          dedupeKey: `workflow.returned:${r.id}:${r.round}`,
        });
      }
    }
    await customerEvent(tx, u, 'REQUEST_DECIDED', actor.staffId, { step: step.code, decision: inp.decision, status: u.status });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'request.decided', entityType: 'request', entityId: r.id,
      before: { status: r.status, step: r.currentStep, round: r.round },
      after: { decision: inp.decision, status: u.status, step: u.currentStep, round: u.round }, reason, ip: actor.ip,
    });
    return transition(u);
  });
}

/**
 * Completes the current PAYOUT_PREPARE / PAYOUT_CHECK step inside the payout service's transaction (track D calls it
 * from preparePayout / checkPayout). Inserts the step's `approvals` row (decision APPROVED, decided_by = actor), so
 * approvals_two_person (raiser) and the chain's differentFrom (check ≠ prepare) hold at the DB for payout steps too;
 * history, action items as decideStep. PAYOUT_CHECK completing the last step → COMPLETED.
 */
export async function completePayoutStep(
  tx: Tx,
  actor: Actor,
  input: { requestId: string; expectedVersion: number; kind: 'PAYOUT_PREPARE' | 'PAYOUT_CHECK' },
): Promise<StepTransition> {
  const inp = parseInput(payoutStepSchema, input);
  const r = await lockRequest(tx, inp.requestId);
  if (r.version !== inp.expectedVersion) throw new StaleEditError();
  if (r.status !== 'PENDING') throw new ConflictError('This request is no longer waiting for a payout.');
  const chain = (await getChain(tx, r.type, r.chainVersion)).definition;
  const { step, index } = stepAt(chain, r.currentStep);
  if (step.kind !== inp.kind) {
    throw new ConflictError(inp.kind === 'PAYOUT_PREPARE' ? 'This request is not waiting for its payout to be prepared.' : 'This request is not waiting for its payout to be checked.');
  }
  await assertMayDecide(tx, actor, r, step);
  const ctx = await recheckedContext(tx, r, chain, step, index);
  const u = await approveAndMove(tx, actor, r, chain, step, index, new Date(), ctx, null);
  await customerEvent(tx, u, 'REQUEST_DECIDED', actor.staffId, { step: step.code, decision: 'APPROVE', status: u.status });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'request.payout_step_completed', entityType: 'request', entityId: r.id,
    before: { status: r.status, step: r.currentStep }, after: { kind: inp.kind, status: u.status, step: u.currentStep }, ip: actor.ip,
  });
  return transition(u);
}

export type PayoutStepEligibility = { allowed: true } | { allowed: false; reason: string };

/**
 * Whether `actor` may do the request's PAYOUT_PREPARE / PAYOUT_CHECK step now — the same rules completePayoutStep
 * enforces (it is at that step, the step's permission in the request's branch, the person it was given to, and the
 * separation of duties: not the raiser, not the appraiser of record, not anyone who checked or approved it this round,
 * not the preparer for the check). Track D calls it before showing the prepare / check actions. Read only.
 */
export async function payoutStepEligibility(
  db: DbOrTx, actor: Actor, requestId: string, kind: 'PAYOUT_PREPARE' | 'PAYOUT_CHECK',
): Promise<PayoutStepEligibility> {
  if (!isUuid(requestId)) return { allowed: false, reason: 'This request was not found.' };
  const [r] = await db.select().from(requests).where(eq(requests.id, requestId));
  if (!r || !can(actor, 'requests.view', { branchId: r.branchId })) return { allowed: false, reason: 'This request was not found.' };
  if (r.status !== 'PENDING') return { allowed: false, reason: 'This request is no longer waiting for a payout.' };
  const chain = (await getChain(db, r.type, r.chainVersion)).definition;
  const step = chain.steps.find((x) => x.code === r.currentStep);
  if (!step || step.kind !== kind) {
    return { allowed: false, reason: kind === 'PAYOUT_PREPARE' ? 'This request is not waiting for its payout to be prepared.' : 'This request is not waiting for its payout to be checked.' };
  }
  if (!can(actor, decidingPermission(r, step), { branchId: r.branchId })) return { allowed: false, reason: new ForbiddenError().message };
  if (r.assigneeStaffId && r.assigneeStaffId !== actor.staffId) return { allowed: false, reason: 'This step was given to another person. Ask an OH to reassign it if needed.' };
  const why = await twoPersonConflict(db, r, step, actor.staffId);
  return why ? { allowed: false, reason: new TwoPersonViolation(why).message } : { allowed: true };
}

/**
 * RETURNED → PENDING at the first step of the next round (raiser only; requests.raise). ResubmitInput — may carry a
 * new appraisalId (GOLD_LOAN: the new appraisal must be COMPLETED; it is marked USED in the same transaction and the old
 * one is set back USED → COMPLETED here — @mmgc/workflow cannot call lending's freeAppraisal (lending depends on workflow),
 * and track B's freeAppraisal stays the way to free an appraisal in every other case; both status changes are audited).
 * The DB (requests_appraisal_guard) refuses PENDING unless the appraisal is USED and the customer's. Same chain version (frozen).
 */
export async function resubmitRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<StepTransition> {
  const inp = parseInput(resubmitSchema, input);
  try {
    return await db.transaction(async (tx) => {
      const r = await lockRequest(tx, inp.requestId);
      if (!can(actor, 'requests.view', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
      assertCan(actor, raisePermissionOf(r.type), { branchId: r.branchId });
      if (r.raisedBy !== actor.staffId) throw new ForbiddenError('Only the person who raised this request can resubmit it.');
      if (r.version !== inp.expectedVersion) throw new StaleEditError();
      if (r.status !== 'RETURNED') throw new ConflictError('Only a request that was sent back can be resubmitted.');
      const appraisalId = inp.appraisalId === undefined ? r.appraisalId : inp.appraisalId;
      const amountText = inp.amountPaise === undefined ? (r.amountPaise === null ? null : r.amountPaise.toString()) : inp.amountPaise;
      const data = inp.data === undefined ? r.data : parseRequestData(r.type, inp.data);
      assertRequestShape(r.type, data, { amountPaise: amountText, appraisalId, loanId: r.loanId });
      if (appraisalId !== r.appraisalId) await switchAppraisal(tx, actor, r, appraisalId, inp.appraisalVersion);
      else if (appraisalId) await reuseAppraisal(tx, actor, r, appraisalId);
      const chain = (await getChain(tx, r.type, r.chainVersion)).definition;
      const amount = amountText === null ? null : BigInt(amountText);
      const ctx = await stepContext(tx, chain, amount);
      const round = r.round + 1;
      const now = new Date();
      const history = new History();
      const resubmitted = history.add({ action: 'RESUBMITTED', actorStaffId: actor.staffId, round, fromStep: null, toStep: null, fromStatus: 'RETURNED', toStatus: 'PENDING', details: { appraisalChanged: appraisalId !== r.appraisalId } });
      const view = { ...r, data, amountPaise: amount, appraisalId };
      const state = await moveFrom(tx, view, chain, 0, ctx, round, now, history, null);
      resubmitted.toStep = state.currentStep;
      resubmitted.toStatus = state.status;
      const u = await writeState(tx, r, { ...state, round, data: data as Record<string, unknown>, amountPaise: amount, appraisalId });
      await history.write(tx, r.id);
      await closeItems(tx, `workflow.returned:${r.id}`, actor.staffId);
      await raiseStepItem(tx, u, state, round, chain);
      await customerEvent(tx, u, 'REQUEST_RAISED', actor.staffId, { round, amountPaise: amountText });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'request.resubmitted', entityType: 'request', entityId: r.id,
        before: { round: r.round, amountPaise: r.amountPaise, appraisalId: r.appraisalId },
        after: { round, amountPaise: amountText, appraisalId, step: u.currentStep, status: u.status }, ip: actor.ip,
      });
      return transition(u);
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('That appraisal already has an open request.');
    throw e;
  }
}

/** The request's own appraisal again: it must still be (or again become) USED by this request. */
async function reuseAppraisal(tx: DbOrTx, actor: Actor, r: RequestRow, appraisalId: string): Promise<void> {
  const [a] = await tx.select().from(appraisals).where(eq(appraisals.id, appraisalId)).for('update');
  if (!a) throw new NotFoundError('The appraisal was not found.');
  if (a.status === 'USED') return;
  if (a.status !== 'COMPLETED' || a.customerId !== r.customerId) throw new ValidationError('This appraisal cannot be used any more. Choose a completed appraisal.');
  await setAppraisalStatus(tx, actor, r, a, 'USED');
}

/** A closed request's USED appraisal back to COMPLETED (locked; audited appraisal.freed_by_request with `reason`). */
async function freeRequestAppraisal(tx: DbOrTx, actor: Actor, r: RequestRow, appraisalId: string, reason: string): Promise<void> {
  const [a] = await tx.select().from(appraisals).where(eq(appraisals.id, appraisalId)).for('update');
  if (a?.status === 'USED') await setAppraisalStatus(tx, actor, r, a, 'COMPLETED', reason);
}

/**
 * USED ↔ COMPLETED for a request's appraisal, audited (appraisal.used_by_request / appraisal.freed_by_request). Once
 * used, the appraiser's hand-back item to Operations is done (final review M1; key = lending's appraisalCompletedItemKey,
 * which this package cannot import).
 */
async function setAppraisalStatus(
  tx: DbOrTx, actor: Actor, r: RequestRow, a: typeof appraisals.$inferSelect, to: 'USED' | 'COMPLETED', reason = 'Request sent again',
): Promise<void> {
  await tx.update(appraisals).set({ status: to, version: a.version + 1 }).where(eq(appraisals.id, a.id));
  if (to === 'USED') await completeActionItemsByDedupeKey(tx, `appraisal.completed:${a.id}`, actor.staffId);
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: to === 'USED' ? 'appraisal.used_by_request' : 'appraisal.freed_by_request', entityType: 'appraisal',
    entityId: a.id, before: { status: a.status }, after: { status: to, requestId: r.id, ref: r.ref }, reason, ip: actor.ip,
  });
}

/** A new appraisal for a returned GOLD_LOAN: the old one goes back to COMPLETED (freed), the new one becomes USED. */
async function switchAppraisal(tx: DbOrTx, actor: Actor, r: RequestRow, appraisalId: string | null, checkedVersion?: number): Promise<void> {
  if (!appraisalId) throw new ValidationError('A request on an appraisal keeps an appraisal.');
  const [a] = await tx.select().from(appraisals).where(eq(appraisals.id, appraisalId)).for('update');
  if (!a || a.customerId !== r.customerId) throw new ValidationError('Choose a completed appraisal of the same customer.', { appraisalId: 'Choose a completed appraisal of the same customer' });
  if (a.status !== 'COMPLETED') throw new ValidationError('Choose a completed appraisal that is not used by another loan.', { appraisalId: 'Choose a completed appraisal' });
  // M9: the choice was checked against this version; a reopen-and-complete since then changed its figures.
  if (checkedVersion !== undefined && a.version !== checkedVersion) {
    throw new ConflictError('The appraisal changed while you were choosing. Reload the page and check the choice again.');
  }
  if (r.appraisalId) {
    const [old] = await tx.select().from(appraisals).where(eq(appraisals.id, r.appraisalId)).for('update');
    if (old?.status === 'USED') await setAppraisalStatus(tx, actor, r, old, 'COMPLETED');
  }
  await setAppraisalStatus(tx, actor, r, a, 'USED');
}

/**
 * Moves the current step to another person or role (requests.approve.oh; reason required, history REASSIGNED). ReassignInput.
 * The step's deadline and escalation level stay (they belong to the step, not the person); a step already overdue gives
 * the new people the overdue reminder at once (final review M3).
 */
export async function reassignRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<StepTransition> {
  const inp = parseInput(reassignSchema, input);
  return db.transaction(async (tx) => {
    const r = await lockRequest(tx, inp.requestId);
    if (!can(actor, 'requests.view', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
    assertCan(actor, 'requests.approve.oh', { branchId: r.branchId });
    if (r.version !== inp.expectedVersion) throw new StaleEditError();
    if (r.status !== 'PENDING') throw new ConflictError('Only a request waiting at a step can be reassigned.');
    if (actor.staffId === r.raisedBy) throw new TwoPersonViolation('raise a request and also reassign it');
    if (actor.staffId === (await appraiserOfRecord(tx, r))) throw new TwoPersonViolation('appraise the gold and also reassign its request');
    const chain = (await getChain(tx, r.type, r.chainVersion)).definition;
    const { step } = stepAt(chain, r.currentStep);
    let toName: string | null = null;
    if (inp.toStaffId) {
      const [p] = await tx.select({ id: staff.id, name: staff.name, branchId: staff.branchId, active: staff.active }).from(staff).where(eq(staff.id, inp.toStaffId));
      if (!p || !p.active) throw new ValidationError('Choose an active staff member.', { toStaffId: 'Choose an active staff member' });
      const roles = (await tx.select({ role: staffRoles.role }).from(staffRoles).where(eq(staffRoles.staffId, p.id))).map((x) => x.role);
      if (!can({ staffId: p.id, roles, branchId: p.branchId, ip: null }, decidingPermission(r, step), { branchId: r.branchId })) {
        throw new ValidationError(`${p.name} cannot do this step. Choose someone who may.`, { toStaffId: 'This person cannot do this step' });
      }
      const why = await twoPersonConflict(tx, r, step, p.id);
      if (why) throw new TwoPersonViolation(why);
      toName = p.name;
    } else if (!rolesWith(decidingPermission(r, step)).includes(inp.toRole!)) {
      throw new ValidationError('That role cannot do this step.', { toRole: 'That role cannot do this step' });
    }
    const assigneeStaffId = inp.toStaffId ?? null;
    const assigneeRole = inp.toStaffId ? null : inp.toRole!;
    const u = await writeState(tx, r, { assigneeStaffId, assigneeRole });
    const history = new History();
    history.add({
      action: 'REASSIGNED', actorStaffId: actor.staffId, round: r.round, fromStep: step.code, toStep: step.code, fromStatus: 'PENDING', toStatus: 'PENDING',
      reason: inp.reason, details: { toStaffId: assigneeStaffId, toRole: assigneeRole, fromStaffId: r.assigneeStaffId, fromRole: r.assigneeRole },
    });
    await history.write(tx, r.id);
    // The old assignee's items (pending and their overdue reminder) go; department-head / OH escalations stay open.
    await closeAssigneeItems(tx, stepPendingKey(r.id, r.round, step.code), actor.staffId);
    await raiseStepItem(tx, u, { ...u }, r.round, chain, r.escalationLevel >= 1);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'request.reassigned', entityType: 'request', entityId: r.id,
      before: { assigneeStaffId: r.assigneeStaffId, assigneeRole: r.assigneeRole },
      after: { assigneeStaffId, assigneeRole, assigneeName: toName }, reason: inp.reason, ip: actor.ip,
    });
    return transition(u);
  });
}

/**
 * Why the raiser can no longer cancel (a step was approved this round), naming what staff can really do at the step the
 * request waits at (final review I2): a CHECK / APPROVE step can reject it; a prepared payout must be cancelled first
 * (a new round starts, in which the raiser may cancel).
 */
async function noCancelMessage(tx: DbOrTx, r: RequestRow): Promise<string> {
  const head = 'A step of this request was already approved, so you can no longer cancel it.';
  const chain = (await getChain(tx, r.type, r.chainVersion)).definition;
  const step = chain.steps.find((s) => s.code === r.currentStep);
  if (step?.kind === 'PAYOUT_CHECK') return `${head} Its payout is prepared: ask Accounts to cancel the payout first, then cancel the request.`;
  if (step?.kind === 'PAYOUT_PREPARE') return `${head} Ask an OH or MD to close it on the Approvals screen.`;
  return `${head} Ask the person at the ${step ? stepLabel(step.code) : 'current'} step to reject it on the Approvals screen.`;
}

/** The raiser cancels before any step was approved in this round (CancelInput; reason required). */
export async function cancelRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<StepTransition> {
  const inp = parseInput(cancelSchema, input);
  return db.transaction(async (tx) => {
    const r = await lockRequest(tx, inp.requestId);
    if (!can(actor, 'requests.view', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
    assertCan(actor, raisePermissionOf(r.type), { branchId: r.branchId });
    if (r.raisedBy !== actor.staffId) throw new ForbiddenError('Only the person who raised this request can cancel it.');
    if (r.version !== inp.expectedVersion) throw new StaleEditError();
    if (r.status !== 'PENDING' && r.status !== 'RETURNED') throw new ConflictError('This request is already closed.');
    const approved = [...(await roundDeciders(tx, r.id, r.round)).values()].some((a) => a.decision === 'APPROVED');
    if (r.status === 'PENDING' && approved) throw new ConflictError(await noCancelMessage(tx, r));
    const now = new Date();
    const u = await writeState(tx, r, finished('CANCELLED', now));
    const history = new History();
    history.add({ action: 'CANCELLED', actorStaffId: actor.staffId, round: r.round, fromStep: r.currentStep, toStep: null, fromStatus: r.status, toStatus: 'CANCELLED', reason: inp.reason });
    await history.write(tx, r.id);
    await closeItems(tx, `workflow.step:${r.id}`, actor.staffId);
    await closeItems(tx, `workflow.returned:${r.id}`, actor.staffId);
    await customerEvent(tx, u, 'REQUEST_DECIDED', actor.staffId, { decision: 'CANCEL', status: 'CANCELLED' });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'request.cancelled', entityType: 'request', entityId: r.id,
      before: { status: r.status, step: r.currentStep }, after: { status: 'CANCELLED' }, reason: inp.reason, ip: actor.ip,
    });
    return transition(u);
  });
}

/**
 * Product owner, 30 Nov (Q1): an OH or MD (requests.close) who did NOT raise the request closes a PENDING request that
 * has an approved step but is not paid out — the customer walked away, the gold rate expired, a BLOCK flag appeared, the
 * concern was switched off. Reason required. Refused while a payout is PREPARED (it must be cancelled first, on the
 * Payouts screen). The request becomes CANCELLED (history CANCELLED with details.closedBeforePayout, open items closed,
 * customer event REQUEST_DECIDED decision CLOSE, audit request.closed). A GOLD_LOAN goes through lending's
 * closeGoldLoanRequest, which also frees its appraisal in the same transaction.
 */
export async function closeRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<StepTransition> {
  const inp = parseInput(cancelSchema, input);
  return db.transaction(async (tx) => {
    const r = await lockRequest(tx, inp.requestId);
    if (!can(actor, 'requests.view', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
    assertCan(actor, 'requests.close', { branchId: r.branchId });
    if (r.raisedBy === actor.staffId) throw new TwoPersonViolation('raise a request and also close it');
    if (r.version !== inp.expectedVersion) throw new StaleEditError();
    if (r.status !== 'PENDING') throw new ConflictError('This request is no longer open.');
    // Q1 as the controller reads it (N1): an APPROVED decision in the CURRENT round — exactly when the raiser can no longer
    // cancel — and no payout prepared or paid. Earlier rounds do not count (a returned and resubmitted request is the
    // raiser's to cancel again until a step of the new round is approved).
    const [approved] = await tx.select({ id: approvals.id }).from(approvals)
      .where(and(eq(approvals.requestId, r.id), eq(approvals.round, r.round), eq(approvals.decision, 'APPROVED'))).limit(1);
    if (!approved) {
      throw new ConflictError('No step of this request is approved in this round: the person who raised it can cancel it, or the person at the current step can reject it.');
    }
    const live = await tx.select({ status: payouts.status }).from(payouts).where(and(eq(payouts.requestId, r.id), inArray(payouts.status, ['PREPARED', 'PAID'])));
    if (live.some((p) => p.status === 'PAID')) throw new ConflictError('This request’s payout is already paid; it cannot be closed.');
    if (live.length) throw new ConflictError('Cancel the prepared payout on the Payouts screen first.');
    const u = await writeState(tx, r, finished('CANCELLED', new Date()));
    const history = new History();
    history.add({
      action: 'CANCELLED', actorStaffId: actor.staffId, round: r.round, fromStep: r.currentStep, toStep: null, fromStatus: 'PENDING', toStatus: 'CANCELLED',
      reason: inp.reason, details: { closedBeforePayout: true },
    });
    await history.write(tx, r.id);
    await closeItems(tx, `workflow.step:${r.id}`, actor.staffId);
    await closeItems(tx, `workflow.returned:${r.id}`, actor.staffId);
    await customerEvent(tx, u, 'REQUEST_DECIDED', actor.staffId, { decision: 'CLOSE', status: 'CANCELLED', step: r.currentStep });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'request.closed', entityType: 'request', entityId: r.id,
      before: { status: r.status, step: r.currentStep, round: r.round }, after: { status: 'CANCELLED' }, reason: inp.reason, ip: actor.ip,
    });
    return transition(u);
  });
}

/**
 * Final review m-C4 (lending's closeLoanInTx calls it, in its transaction): when a loan closes, its open (PENDING /
 * RETURNED) requests of `types` can no longer be carried out — they are cancelled by the system with `reason` (history
 * CANCELLED with details.closedWithLoan, open items closed, customer event, audit). A request whose payout is prepared
 * or paid refuses the closing instead (finish or cancel the payout first). Returns the refs cancelled.
 */
export async function cancelOpenRequestsOfLoan(
  tx: DbOrTx, actor: Actor, input: { loanId: string; types: readonly RequestType[]; reason: string; exceptRequestId?: string | null },
): Promise<string[]> {
  const open = await tx.select({ id: requests.id }).from(requests)
    .where(and(eq(requests.loanId, input.loanId), inArray(requests.type, [...input.types]), inArray(requests.status, ['PENDING', 'RETURNED'])))
    .orderBy(requests.id);
  const refs: string[] = [];
  for (const { id } of open) {
    if (id === input.exceptRequestId) continue;
    const r = await lockRequest(tx, id);
    if (r.status !== 'PENDING' && r.status !== 'RETURNED') continue;
    const live = await tx.select({ id: payouts.id }).from(payouts).where(and(eq(payouts.requestId, r.id), inArray(payouts.status, ['PREPARED', 'PAID']))).limit(1);
    if (live.length) throw new ConflictError(`Request ${r.ref} of this loan has a payout in progress. Finish or cancel it first, then close the loan.`);
    const u = await writeState(tx, r, finished('CANCELLED', new Date()));
    const history = new History();
    history.add({
      action: 'CANCELLED', actorStaffId: actor.staffId, round: r.round, fromStep: r.currentStep, toStep: null, fromStatus: r.status, toStatus: 'CANCELLED',
      reason: input.reason, details: { closedWithLoan: true },
    });
    await history.write(tx, r.id);
    await closeItems(tx, `workflow.step:${r.id}`, actor.staffId);
    await closeItems(tx, `workflow.returned:${r.id}`, actor.staffId);
    await customerEvent(tx, u, 'REQUEST_DECIDED', actor.staffId, { decision: 'CLOSE', status: 'CANCELLED', step: r.currentStep });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'request.cancelled_with_loan', entityType: 'request', entityId: r.id,
      before: { status: r.status, step: r.currentStep }, after: { status: 'CANCELLED' }, reason: input.reason, ip: actor.ip,
    });
    refs.push(r.ref);
  }
  return refs;
}

// ---------------------------------------------------------------------------------------------------------------------
// Reads.

const raiser = alias(staff, 'raiser');
const assignee = alias(staff, 'assignee');

const summaryColumns = {
  id: requests.id, ref: requests.ref, type: requests.type, status: requests.status, round: requests.round, currentStep: requests.currentStep,
  assigneeRole: requests.assigneeRole, assigneeStaffId: requests.assigneeStaffId, assigneeName: assignee.name, customerId: requests.customerId,
  customerCid: customers.cid, customerName: sql<string>`coalesce(${customers.fullName}, ${ipmMembers.fullName},
    (SELECT m.full_name || ' · ' || p.ref FROM pledges p JOIN ipm_members m ON m.id = p.member_id WHERE p.id = ${requests.subjectId} AND ${requests.subjectType} = 'PLEDGE'),
    (SELECT v.full_name || ' · ' || v.ref FROM investors v WHERE v.id = ${requests.subjectId} AND ${requests.subjectType} = 'INVESTOR'),
    (SELECT 'Investor payout run ' || r.ref FROM investor_payout_runs r WHERE r.id = ${requests.subjectId} AND ${requests.subjectType} = 'PAYOUT_RUN'), '')`, branchId: requests.branchId, amountPaise: requests.amountPaise,
  subjectType: requests.subjectType, subjectId: requests.subjectId,
  raisedBy: requests.raisedBy, raisedByName: raiser.name, raisedAt: requests.raisedAt, stepStartedAt: requests.stepStartedAt,
  slaDueAt: requests.slaDueAt, escalationLevel: requests.escalationLevel, version: requests.version, chainVersion: requests.chainVersion,
};

/** The kind of the request's current step, read from its pinned chain. */
const currentStepKindSql = sql<StepKind | null>`(SELECT st.value->>'kind' FROM approval_chain_versions v, jsonb_array_elements(v.definition->'steps') st
  WHERE v.request_type = ${requests.type} AND v.version = ${requests.chainVersion} AND st.value->>'code' = ${requests.currentStep})`;

type SummaryRow = Omit<RequestSummary, 'currentStepKind'> & { chainVersion: number; currentStepKind: StepKind | null };
const toSummary = ({ chainVersion: _cv, ...r }: SummaryRow): RequestSummary => r;

/** Requests waiting on the actor: assigned to them, or to a role they hold in scope — never ones they may not decide. */
function waitingOn(actor: Actor) {
  const allBranch = actor.roles.filter((role) => ALL_BRANCH_ROLES.has(role));
  const branchOnly = actor.roles.filter((role) => !ALL_BRANCH_ROLES.has(role));
  const byRole = [];
  if (allBranch.length) byRole.push(inArray(requests.assigneeRole, allBranch));
  if (branchOnly.length) byRole.push(and(inArray(requests.assigneeRole, branchOnly), eq(requests.branchId, actor.branchId))!);
  const pending = and(
    eq(requests.status, 'PENDING'),
    or(eq(requests.assigneeStaffId, actor.staffId), byRole.length ? and(isNull(requests.assigneeStaffId), or(...byRole)) : sql`false`),
    ne(requests.raisedBy, actor.staffId),
    // The appraiser of record never does any step of the request on their appraisal.
    sql`NOT EXISTS (SELECT 1 FROM appraisals a WHERE a.id = ${requests.appraisalId} AND a.appraiser_staff_id = ${actor.staffId})`,
  )!;
  // A request sent back waits on the person who raised it.
  return or(pending, and(eq(requests.status, 'RETURNED'), eq(requests.raisedBy, actor.staffId)))!;
}

const SORTS: Record<RequestSortId, typeof requests.raisedAt | typeof requests.slaDueAt | typeof requests.ref> = {
  raisedAt: requests.raisedAt, slaDueAt: requests.slaDueAt, ref: requests.ref,
};

/** Server-paged, branch-scoped list for the Approvals page (requests.view). */
export async function listRequests(db: DbOrTx, actor: Actor, query: RequestListQuery): Promise<Page<RequestSummary>> {
  assertCan(actor, 'requests.view');
  if (query.customerId !== undefined && !isUuid(query.customerId)) throw new NotFoundError('This customer was not found.');
  const scope = branchScope(actor, 'requests.view');
  const statuses = (query.status ?? []).filter((s) => (REQUEST_STATUSES as readonly string[]).includes(s));
  const where = and(
    scope ? eq(requests.branchId, scope) : undefined,
    statuses.length ? inArray(requests.status, statuses) : undefined,
    query.type ? eq(requests.type, query.type) : undefined,
    query.customerId ? eq(requests.customerId, query.customerId) : undefined,
    query.waitingOnMe ? waitingOn(actor) : undefined,
  );
  const pageSize = Math.min(Math.max(Math.trunc(query.pageSize ?? 50), 1), 200);
  const page = Math.max(Math.trunc(query.page ?? 1), 1);
  const sort = query.sort ?? (query.waitingOnMe ? { id: 'slaDueAt' as const, desc: false } : { id: 'raisedAt' as const, desc: true });
  const col = SORTS[sort.id] ?? requests.raisedAt;
  const order = sort.desc ? sql`${col} DESC NULLS LAST` : sql`${col} ASC NULLS LAST`;
  const [rows, [total]] = await Promise.all([
    db
      .select({ ...summaryColumns, currentStepKind: currentStepKindSql })
      .from(requests)
      .leftJoin(customers, eq(customers.id, requests.customerId))
      .leftJoin(ipmMembers, and(eq(requests.subjectType, 'IPM_MEMBER'), eq(ipmMembers.id, requests.subjectId)))
      .innerJoin(raiser, eq(raiser.id, requests.raisedBy))
      .leftJoin(assignee, eq(assignee.id, requests.assigneeStaffId))
      .where(where)
      .orderBy(order, desc(requests.ref))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ n: count() }).from(requests).where(where),
  ]);
  return { rows: rows.map((r) => toSummary(r as SummaryRow)), total: Number(total?.n ?? 0), page, pageSize };
}

/** One request with its pinned chain, planned steps, history and approvals (requests.view, branch-scoped; NotFound outside). */
export async function getRequest(db: DbOrTx, actor: Actor, requestId: string): Promise<RequestDetail> {
  assertCan(actor, 'requests.view');
  if (!z.uuid().safeParse(requestId).success) throw new NotFoundError('This request was not found.');
  const scope = branchScope(actor, 'requests.view');
  const [row] = await db
    .select({ ...summaryColumns, currentStepKind: currentStepKindSql, data: requests.data, appraisalId: requests.appraisalId, loanId: requests.loanId })
    .from(requests)
    .leftJoin(customers, eq(customers.id, requests.customerId))
    .leftJoin(ipmMembers, and(eq(requests.subjectType, 'IPM_MEMBER'), eq(ipmMembers.id, requests.subjectId)))
    .innerJoin(raiser, eq(raiser.id, requests.raisedBy))
    .leftJoin(assignee, eq(assignee.id, requests.assigneeStaffId))
    .where(and(eq(requests.id, requestId), scope ? eq(requests.branchId, scope) : undefined));
  if (!row) throw new NotFoundError('This request was not found.');
  const actorName = alias(staff, 'actor');
  const decider = alias(staff, 'decider');
  const [chainRow, history, approvalRows, full] = await Promise.all([
    getChain(db, row.type, row.chainVersion),
    db
      .select({
        seq: requestHistory.seq, action: requestHistory.action, actorStaffId: requestHistory.actorStaffId, actorName: actorName.name, round: requestHistory.round,
        fromStep: requestHistory.fromStep, toStep: requestHistory.toStep, fromStatus: requestHistory.fromStatus, toStatus: requestHistory.toStatus,
        reason: requestHistory.reason, details: requestHistory.details, at: requestHistory.at,
      })
      .from(requestHistory)
      .leftJoin(actorName, eq(actorName.id, requestHistory.actorStaffId))
      .where(eq(requestHistory.requestId, requestId))
      .orderBy(asc(requestHistory.seq)),
    db
      .select({
        round: approvals.round, stepCode: approvals.stepCode, stepKind: approvals.stepKind, decision: approvals.decision, decidedBy: approvals.decidedBy,
        decidedByName: decider.name, reason: approvals.reason, policyCode: approvals.policyCode, policyVersion: approvals.policyVersion, decidedAt: approvals.decidedAt,
      })
      .from(approvals)
      .leftJoin(decider, eq(decider.id, approvals.decidedBy))
      .where(eq(approvals.requestId, requestId))
      .orderBy(asc(approvals.decidedAt)),
    db.select().from(requests).where(eq(requests.id, requestId)),
  ]);
  const chain = chainRow.definition;
  const r = full[0]!;
  const done = new Set(approvalRows.filter((a) => a.round === row.round && a.decision === 'APPROVED').map((a) => a.stepCode));
  const skipped = new Set(history.filter((h) => h.round === row.round && h.action === 'STEP_SKIPPED').map((h) => h.fromStep));
  // Steps still ahead whose condition does not hold for this amount (at today's limits) are shown as skipped.
  let ctx: StepContext | null = null;
  try { ctx = await stepContext(db, chain, row.amountPaise); } catch { ctx = null; }
  const willSkip = (s: ChainStep) => {
    if (!ctx || row.status !== 'PENDING') return false;
    try { return !stepApplies(s, ctx); } catch { return false; }
  };
  const plannedSteps: PlannedStep[] = chain.steps.map((s) => ({
    code: s.code, kind: s.kind, assigneeRole: s.assigneeRole,
    state: row.status === 'PENDING' && row.currentStep === s.code ? 'CURRENT' : done.has(s.code) ? 'DONE'
      : skipped.has(s.code) || willSkip(s) ? 'SKIPPED' : 'WAITING',
  }));
  let decide = false;
  if (row.status === 'PENDING') {
    const { step } = stepAt(chain, row.currentStep);
    decide = (step.kind === 'CHECK' || step.kind === 'APPROVE')
      && can(actor, decidingPermission(r, step), { branchId: row.branchId })
      && (!row.assigneeStaffId || row.assigneeStaffId === actor.staffId)
      && (await twoPersonConflict(db, r, step, actor.staffId)) === null;
  }
  const isRaiser = row.raisedBy === actor.staffId && can(actor, raisePermissionOf(row.type), { branchId: row.branchId });
  const approvedThisRound = approvalRows.some((a) => a.round === row.round && a.decision === 'APPROVED');
  return {
    ...toSummary(row as SummaryRow),
    chainVersion: row.chainVersion,
    chain,
    data: row.data,
    appraisalId: row.appraisalId,
    loanId: row.loanId,
    plannedSteps,
    history: history.map((h) => ({ ...h, details: (h.details ?? {}) as Record<string, unknown> })),
    approvals: approvalRows,
    can: {
      decide,
      resubmit: row.status === 'RETURNED' && isRaiser,
      reassign: row.status === 'PENDING' && can(actor, 'requests.approve.oh', { branchId: row.branchId }) && row.raisedBy !== actor.staffId
        && (await appraiserOfRecord(db, r)) !== actor.staffId,
      cancel: isRaiser && (row.status === 'RETURNED' || (row.status === 'PENDING' && !approvedThisRound)),
      // Q1 / N1: an OH / MD who did not raise it, once a step of the current round is approved (exactly when the raiser can
      // no longer cancel); a prepared payout is refused with its own message.
      close: row.status === 'PENDING' && row.raisedBy !== actor.staffId && can(actor, 'requests.close', { branchId: row.branchId })
        && approvedThisRound,
    },
  };
}
