// Owner: 3a track C (Workflow engine). Replace the bodies, keep the signatures.
import {
  actionItems, alias, and, appraisals, approvals, asc, count, customerEvents, customers, desc, eq, inArray, isNull, isUniqueViolation, ne,
  or, requestHistory, requests, sql, staff, staffRoles, type Db, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  APPRAISER_OF_RECORD, RAISER, REQUEST_STATUSES, REQUEST_TYPES, ROLES, goldLoanRequestDataSchema, positivePaiseString,
  type ChainDefinition, type ChainStep, type CustomerEventKind, type RequestAction, type RequestStatus, type StepDecision,
  type StepKind,
} from '@mmgc/domain';
import {
  ALL_BRANCH_ROLES, ConflictError, ForbiddenError, NotFoundError, StaleEditError, TwoPersonViolation, ValidationError, assertCan,
  branchScope, can, createActionItem, getSetting, getSettingStrict, parseInput, recordAudit, rolesWith, toAuditJson, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { getChain } from './chains';
import { chainLimitSettings, nextApplicableStep, slaDueAt, stepApplies, stepLabel, stepPendingKey, type StepContext } from './engine';
import { evaluatePolicies } from './policies';
import { nextRequestRef } from './ref';
import type { Page, PlannedStep, RequestDetail, RequestListQuery, RequestSortId, RequestSummary, StepTransition } from './types';

// ---------------------------------------------------------------------------------------------------------------------
// Input schemas (services accept `unknown`; the shapes are RaiseRequestInput … CancelInput in ./types).

const uuid = z.uuid('This record could not be found. Reload and try again.');
const reasonText = z.string().trim().min(3, 'Give a reason (at least 3 characters)').max(500, 'Keep the reason under 500 characters');
const version = z.number().int().min(1);

const raiseSchema = z
  .object({
    type: z.enum(REQUEST_TYPES),
    customerId: uuid,
    amountPaise: positivePaiseString.nullable(),
    appraisalId: uuid.nullable().optional(),
    loanId: uuid.nullable().optional(),
    data: z.unknown(),
  })
  .strict();

const decideSchema = z
  .object({
    requestId: uuid,
    expectedVersion: version,
    decision: z.enum(['APPROVE', 'RETURN', 'REJECT']),
    reason: z.string().nullable().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.decision === 'APPROVE') return;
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

/** Per-type validation of requests.data. 3b adds its servicing types here. */
function parseRequestData(type: string, data: unknown): unknown {
  if (type === 'GOLD_LOAN') return parseInput(goldLoanRequestDataSchema, data);
  throw new ValidationError('This type of request is not supported yet.');
}

/** GOLD_LOAN: the data must describe the same appraisal and amount the request carries. */
function assertDataMatches(type: string, data: unknown, amountPaise: string | null, appraisalId: string | null): void {
  if (type !== 'GOLD_LOAN') return;
  const d = data as z.infer<typeof goldLoanRequestDataSchema>;
  if (d.amountPaise !== amountPaise) throw new ValidationError('The loan amount does not match the request.', { amountPaise: 'The loan amount does not match the request' });
  if (d.appraisalId !== appraisalId) throw new ValidationError('The appraisal does not match the request.', { appraisalId: 'The appraisal does not match the request' });
}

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

async function stepContext(tx: DbOrTx, chain: ChainDefinition, amountPaise: bigint | null): Promise<StepContext> {
  const limits: StepContext['limits'] = {};
  for (const key of chainLimitSettings(chain)) {
    // Money limits fail closed (D6): an unreadable stored value throws instead of falling back to the default.
    if (key === 'approval.limits.ohMaxPaise') limits[key] = BigInt((await getSettingStrict(tx, 'approval.limits')).ohMaxPaise);
  }
  return { amountPaise, limits };
}

const stepAt = (chain: ChainDefinition, code: string | null): { step: ChainStep; index: number } => {
  const index = chain.steps.findIndex((s) => s.code === code);
  if (index === -1) throw new ConflictError('This request is not waiting at a step of its approval chain.');
  return { step: chain.steps[index]!, index };
};

/** The request's state columns for "waiting at `step`" or "finished". */
type StateUpdate = Pick<RequestRow, 'status' | 'currentStep' | 'assigneeRole' | 'assigneeStaffId' | 'stepStartedAt' | 'slaDueAt' | 'escalationLevel' | 'escalatedAt' | 'closedAt'>;

const finished = (status: 'COMPLETED' | 'REJECTED' | 'CANCELLED' | 'RETURNED', now: Date): StateUpdate => ({
  status, currentStep: null, assigneeRole: null, assigneeStaffId: null, stepStartedAt: null, slaDueAt: null, escalationLevel: 0,
  escalatedAt: null, closedAt: status === 'RETURNED' ? null : now,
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
    if (step.kind === 'CHECK' || step.kind === 'APPROVE') {
      const decision = await evaluatePolicies(tx, {
        id: r.id, type: r.type, customerId: r.customerId, branchId: r.branchId, amountPaise: ctx.amountPaise, stepCode: step.code, data: r.data,
      });
      if (decision) {
        await tx.insert(approvals).values({
          requestId: r.id, round, stepCode: step.code, stepKind: step.kind, decision: 'APPROVED', decidedBy: null, raiserStaffId: r.raisedBy,
          policyCode: decision.policyCode, policyVersion: decision.policyVersion, evidence: toAuditJson(decision.evidence) as Record<string, unknown>,
        });
        history.add({ action: 'POLICY_APPROVED', actorStaffId: null, round, fromStep: step.code, toStep: step.code, fromStatus: 'PENDING', toStatus: 'PENDING', details: { policyCode: decision.policyCode, policyVersion: decision.policyVersion } });
        index = next.index + 1;
        prev = step.code;
        continue;
      }
    }
    const hours = (await getSetting(tx, 'sla.hours'))[step.slaKey];
    return {
      status: 'PENDING', currentStep: step.code, assigneeRole: step.assigneeRole, assigneeStaffId: null, stepStartedAt: now,
      slaDueAt: slaDueAt(now, hours), escalationLevel: 0, escalatedAt: null, closedAt: null,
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

async function customerName(tx: DbOrTx, customerId: string): Promise<string> {
  const [c] = await tx.select({ name: customers.fullName }).from(customers).where(eq(customers.id, customerId));
  return c?.name ?? '';
}

export const requestHref = (requestId: string) => `/approvals?open=${requestId}`;
/** Where the raiser picks a RETURNED request up again (contract: the gold-loan journey resumes by request id). */
const returnedHref = (r: RequestRow) => (r.type === 'GOLD_LOAN' ? `/loans/new?request=${r.id}` : requestHref(r.id));

/** The My-actions item for the step the request now waits at. */
async function raiseStepItem(tx: DbOrTx, r: RequestRow, s: StateUpdate, round: number): Promise<void> {
  if (s.status !== 'PENDING' || !s.currentStep) return;
  await createActionItem(tx, {
    kind: 'workflow.stepPending',
    assigneeRole: s.assigneeStaffId ? null : s.assigneeRole,
    assigneeStaffId: s.assigneeStaffId,
    branchId: r.branchId,
    entityType: 'request',
    entityId: r.id,
    href: requestHref(r.id),
    params: { ref: r.ref, step: stepLabel(s.currentStep), customer: await customerName(tx, r.customerId) },
    dedupeKey: stepPendingKey(r.id, round, s.currentStep),
    dueAt: s.slaDueAt,
  });
}

async function customerEvent(tx: DbOrTx, r: RequestRow, kind: CustomerEventKind, actorStaffId: string | null, summary: Record<string, unknown>) {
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
  return u;
}

const transition = (u: RequestRow): StepTransition => ({ requestId: u.id, status: u.status, currentStep: u.currentStep, round: u.round, version: u.version });

async function appraiserOfRecord(tx: DbOrTx, r: Pick<RequestRow, 'appraisalId'>): Promise<string | null> {
  if (!r.appraisalId) return null;
  const [a] = await tx.select({ by: appraisals.appraiserStaffId }).from(appraisals).where(eq(appraisals.id, r.appraisalId));
  return a?.by ?? null;
}

/** Decider of each step this round. */
async function roundDeciders(tx: DbOrTx, requestId: string, round: number): Promise<Map<string, { decidedBy: string | null; decision: StepDecision }>> {
  const rows = await tx
    .select({ stepCode: approvals.stepCode, decidedBy: approvals.decidedBy, decision: approvals.decision })
    .from(approvals)
    .where(and(eq(approvals.requestId, requestId), eq(approvals.round, round)));
  return new Map(rows.map((a) => [a.stepCode, { decidedBy: a.decidedBy, decision: a.decision }]));
}

/**
 * Why `staffId` may not decide `step` of `r` (two-person rules; the DB trigger approvals_before_insert repeats them),
 * or null. RAISER is always included (chainDefinitionSchema requires it).
 */
async function twoPersonConflict(tx: DbOrTx, r: RequestRow, step: ChainStep, staffId: string): Promise<string | null> {
  if (staffId === r.raisedBy) return 'raise a request and also decide it';
  const deciders = await roundDeciders(tx, r.id, r.round);
  for (const ref of step.differentFrom) {
    if (ref === RAISER) continue;
    if (ref === APPRAISER_OF_RECORD) {
      if ((await appraiserOfRecord(tx, r)) === staffId) return 'appraise the gold and also check or approve the same request';
      continue;
    }
    if (deciders.get(ref)?.decidedBy === staffId) return `decide both “${stepLabel(ref)}” and “${stepLabel(step.code)}”`;
  }
  return null;
}

async function assertMayDecide(tx: DbOrTx, actor: Actor, r: RequestRow, step: ChainStep): Promise<void> {
  assertCan(actor, step.permission, { branchId: r.branchId });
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
 * approval.limits are read with getSettingStrict — fail closed), sets step_started_at = now and sla_due_at from
 * sla.hours[step.slaKey], creates the
 * My-actions item `workflow.stepPending` (dedupeKey `workflow.step:<requestId>:<round>:<step>`), history SUBMITTED,
 * customer event REQUEST_RAISED, audit 'request.raised'. Ref from nextRequestRef. May run inside a caller's transaction.
 */
export async function raiseRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string } & StepTransition> {
  assertCan(actor, 'requests.raise');
  const inp = parseInput(raiseSchema, input);
  const data = parseRequestData(inp.type, inp.data);
  const appraisalId = inp.appraisalId ?? null;
  assertDataMatches(inp.type, data, inp.amountPaise, appraisalId);
  if (inp.type === 'GOLD_LOAN' && !appraisalId) throw new ValidationError('A gold loan request needs its appraisal.');
  try {
    return await db.transaction(async (tx) => {
      const [c] = await tx.select({ id: customers.id, branchId: customers.branchId }).from(customers).where(eq(customers.id, inp.customerId));
      if (!c || !can(actor, 'requests.raise', { branchId: c.branchId })) throw new NotFoundError('This customer was not found.');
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
      await raiseStepItem(tx, u, state, 1);
      await customerEvent(tx, u, 'REQUEST_RAISED', actor.staffId, { amountPaise: inp.amountPaise });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'request.raised', entityType: 'request', entityId: r.id,
        after: { ref, type: inp.type, chainVersion: chainRow.version, customerId: c.id, amountPaise: inp.amountPaise, appraisalId, step: u.currentStep, status: u.status },
        ip: actor.ip,
      });
      return { ...transition(u), ref };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('This appraisal already has an open request.');
    throw e;
  }
}

/** Approves the current step (approvals row + history), then moves on; shared by decideStep and completePayoutStep. */
async function approveAndMove(tx: DbOrTx, actor: Actor, r: RequestRow, chain: ChainDefinition, step: ChainStep, index: number, now: Date) {
  await tx.insert(approvals).values({ requestId: r.id, round: r.round, stepCode: step.code, stepKind: step.kind, decision: 'APPROVED', decidedBy: actor.staffId, raiserStaffId: r.raisedBy });
  const history = new History();
  const approved = history.add({ action: 'APPROVED', actorStaffId: actor.staffId, round: r.round, fromStep: step.code, toStep: null, fromStatus: 'PENDING', toStatus: 'PENDING' });
  const ctx = await stepContext(tx, chain, r.amountPaise);
  const state = await moveFrom(tx, r, chain, index + 1, ctx, r.round, now, history, step.code);
  approved.toStep = state.currentStep;
  approved.toStatus = state.status;
  const u = await writeState(tx, r, state);
  await history.write(tx, r.id);
  await closeItems(tx, stepPendingKey(r.id, r.round, step.code), actor.staffId);
  await raiseStepItem(tx, u, state, r.round);
  return u;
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
    const reason = inp.decision === 'APPROVE' ? null : inp.reason!.trim();
    let u: RequestRow;
    if (inp.decision === 'APPROVE') {
      u = await approveAndMove(tx, actor, r, chain, step, index, now);
    } else {
      const decision = inp.decision === 'RETURN' ? 'RETURNED' : 'REJECTED';
      await tx.insert(approvals).values({ requestId: r.id, round: r.round, stepCode: step.code, stepKind: step.kind, decision, decidedBy: actor.staffId, raiserStaffId: r.raisedBy, reason });
      const state = finished(decision, now);
      u = await writeState(tx, r, state);
      const history = new History();
      history.add({ action: decision, actorStaffId: actor.staffId, round: r.round, fromStep: step.code, toStep: null, fromStatus: 'PENDING', toStatus: decision, reason });
      await history.write(tx, r.id);
      await closeItems(tx, stepPendingKey(r.id, r.round, step.code), actor.staffId);
      if (decision === 'RETURNED') {
        await createActionItem(tx, {
          kind: 'workflow.returned', assigneeStaffId: r.raisedBy, branchId: r.branchId, entityType: 'request', entityId: r.id,
          href: returnedHref(r), params: { ref: r.ref, step: stepLabel(step.code), customer: await customerName(tx, r.customerId) },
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
  const u = await approveAndMove(tx, actor, r, chain, step, index, new Date());
  await customerEvent(tx, u, 'REQUEST_DECIDED', actor.staffId, { step: step.code, decision: 'APPROVE', status: u.status });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'request.payout_step_completed', entityType: 'request', entityId: r.id,
    before: { status: r.status, step: r.currentStep }, after: { kind: inp.kind, status: u.status, step: u.currentStep }, ip: actor.ip,
  });
  return transition(u);
}

/**
 * RETURNED → PENDING at the first step of the next round (raiser only; requests.raise). ResubmitInput — may carry a
 * new appraisalId (GOLD_LOAN: the new appraisal must be COMPLETED; it is marked USED in the same transaction, and the
 * old one freed with freeAppraisal). The DB (requests_appraisal_guard) refuses PENDING unless the appraisal is USED and
 * the customer's. Same chain version (frozen).
 */
export async function resubmitRequest(db: Db, actor: Actor, input: unknown): Promise<StepTransition> {
  const inp = parseInput(resubmitSchema, input);
  try {
    return await db.transaction(async (tx) => {
      const r = await lockRequest(tx, inp.requestId);
      if (!can(actor, 'requests.view', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
      assertCan(actor, 'requests.raise', { branchId: r.branchId });
      if (r.raisedBy !== actor.staffId) throw new ForbiddenError('Only the person who raised this request can resubmit it.');
      if (r.version !== inp.expectedVersion) throw new StaleEditError();
      if (r.status !== 'RETURNED') throw new ConflictError('Only a request that was sent back can be resubmitted.');
      const appraisalId = inp.appraisalId === undefined ? r.appraisalId : inp.appraisalId;
      const amountText = inp.amountPaise === undefined ? (r.amountPaise === null ? null : r.amountPaise.toString()) : inp.amountPaise;
      const data = inp.data === undefined ? r.data : parseRequestData(r.type, inp.data);
      assertDataMatches(r.type, data, amountText, appraisalId);
      if (r.type === 'GOLD_LOAN' && !appraisalId) throw new ValidationError('A gold loan request needs its appraisal.');
      if (appraisalId !== r.appraisalId) await switchAppraisal(tx, r, appraisalId);
      else if (appraisalId) await reuseAppraisal(tx, r, appraisalId);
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
      await raiseStepItem(tx, u, state, round);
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
async function reuseAppraisal(tx: DbOrTx, r: RequestRow, appraisalId: string): Promise<void> {
  const [a] = await tx.select().from(appraisals).where(eq(appraisals.id, appraisalId)).for('update');
  if (!a) throw new NotFoundError('The appraisal was not found.');
  if (a.status === 'USED') return;
  if (a.status !== 'COMPLETED' || a.customerId !== r.customerId) throw new ValidationError('This appraisal cannot be used any more. Choose a completed appraisal.');
  await tx.update(appraisals).set({ status: 'USED', version: a.version + 1 }).where(eq(appraisals.id, a.id));
}

/** A new appraisal for a returned GOLD_LOAN: the old one goes back to COMPLETED (freed), the new one becomes USED. */
async function switchAppraisal(tx: DbOrTx, r: RequestRow, appraisalId: string | null): Promise<void> {
  if (!appraisalId) throw new ValidationError('A request on an appraisal keeps an appraisal.');
  const [a] = await tx.select().from(appraisals).where(eq(appraisals.id, appraisalId)).for('update');
  if (!a || a.customerId !== r.customerId) throw new ValidationError('Choose a completed appraisal of the same customer.', { appraisalId: 'Choose a completed appraisal of the same customer' });
  if (a.status !== 'COMPLETED') throw new ValidationError('Choose a completed appraisal that is not used by another loan.', { appraisalId: 'Choose a completed appraisal' });
  if (r.appraisalId) {
    const [old] = await tx.select().from(appraisals).where(eq(appraisals.id, r.appraisalId)).for('update');
    if (old?.status === 'USED') await tx.update(appraisals).set({ status: 'COMPLETED', version: old.version + 1 }).where(eq(appraisals.id, old.id));
  }
  await tx.update(appraisals).set({ status: 'USED', version: a.version + 1 }).where(eq(appraisals.id, a.id));
}

/** Moves the current step to another person or role (requests.approve.oh; reason required, history REASSIGNED). ReassignInput. */
export async function reassignRequest(db: Db, actor: Actor, input: unknown): Promise<StepTransition> {
  const inp = parseInput(reassignSchema, input);
  return db.transaction(async (tx) => {
    const r = await lockRequest(tx, inp.requestId);
    if (!can(actor, 'requests.view', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
    assertCan(actor, 'requests.approve.oh', { branchId: r.branchId });
    if (r.version !== inp.expectedVersion) throw new StaleEditError();
    if (r.status !== 'PENDING') throw new ConflictError('Only a request waiting at a step can be reassigned.');
    const chain = (await getChain(tx, r.type, r.chainVersion)).definition;
    const { step } = stepAt(chain, r.currentStep);
    let toName: string | null = null;
    if (inp.toStaffId) {
      const [p] = await tx.select({ id: staff.id, name: staff.name, branchId: staff.branchId, active: staff.active }).from(staff).where(eq(staff.id, inp.toStaffId));
      if (!p || !p.active) throw new ValidationError('Choose an active staff member.', { toStaffId: 'Choose an active staff member' });
      const roles = (await tx.select({ role: staffRoles.role }).from(staffRoles).where(eq(staffRoles.staffId, p.id))).map((x) => x.role);
      if (!can({ staffId: p.id, roles, branchId: p.branchId, ip: null }, step.permission, { branchId: r.branchId })) {
        throw new ValidationError(`${p.name} cannot do this step. Choose someone who may.`, { toStaffId: 'This person cannot do this step' });
      }
      const why = await twoPersonConflict(tx, r, step, p.id);
      if (why) throw new TwoPersonViolation(why);
      toName = p.name;
    } else if (!rolesWith(step.permission).includes(inp.toRole!)) {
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
    const key = stepPendingKey(r.id, r.round, step.code);
    // The old assignee's items (pending and their overdue reminder) go; department-head / OH escalations stay open.
    await tx.update(actionItems).set({ doneAt: sql`now()`, doneBy: actor.staffId })
      .where(and(isNull(actionItems.doneAt), inArray(actionItems.dedupeKey, [key, `${key}:L1`])));
    await raiseStepItem(tx, u, { ...u }, r.round);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'request.reassigned', entityType: 'request', entityId: r.id,
      before: { assigneeStaffId: r.assigneeStaffId, assigneeRole: r.assigneeRole },
      after: { assigneeStaffId, assigneeRole, assigneeName: toName }, reason: inp.reason, ip: actor.ip,
    });
    return transition(u);
  });
}

/** The raiser cancels before any step was approved in this round (CancelInput; reason required). */
export async function cancelRequest(db: Db, actor: Actor, input: unknown): Promise<StepTransition> {
  const inp = parseInput(cancelSchema, input);
  return db.transaction(async (tx) => {
    const r = await lockRequest(tx, inp.requestId);
    if (!can(actor, 'requests.view', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
    assertCan(actor, 'requests.raise', { branchId: r.branchId });
    if (r.raisedBy !== actor.staffId) throw new ForbiddenError('Only the person who raised this request can cancel it.');
    if (r.version !== inp.expectedVersion) throw new StaleEditError();
    if (r.status !== 'PENDING' && r.status !== 'RETURNED') throw new ConflictError('This request is already closed.');
    const approved = [...(await roundDeciders(tx, r.id, r.round)).values()].some((a) => a.decision === 'APPROVED');
    if (r.status === 'PENDING' && approved) throw new ConflictError('A step of this request was already approved, so it can no longer be cancelled. Ask the next approver to reject it instead.');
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

// ---------------------------------------------------------------------------------------------------------------------
// Reads.

const raiser = alias(staff, 'raiser');
const assignee = alias(staff, 'assignee');

const summaryColumns = {
  id: requests.id, ref: requests.ref, type: requests.type, status: requests.status, round: requests.round, currentStep: requests.currentStep,
  assigneeRole: requests.assigneeRole, assigneeStaffId: requests.assigneeStaffId, assigneeName: assignee.name, customerId: requests.customerId,
  customerCid: customers.cid, customerName: customers.fullName, branchId: requests.branchId, amountPaise: requests.amountPaise,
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
  return and(
    eq(requests.status, 'PENDING'),
    or(eq(requests.assigneeStaffId, actor.staffId), byRole.length ? and(isNull(requests.assigneeStaffId), or(...byRole)) : sql`false`),
    ne(requests.raisedBy, actor.staffId),
    // The appraiser of record never checks or approves the request on their appraisal (payout steps are not theirs to skip).
    sql`NOT (${currentStepKindSql} IN ('CHECK', 'APPROVE') AND EXISTS (SELECT 1 FROM appraisals a WHERE a.id = ${requests.appraisalId} AND a.appraiser_staff_id = ${actor.staffId}))`,
  )!;
}

const SORTS: Record<RequestSortId, typeof requests.raisedAt | typeof requests.slaDueAt | typeof requests.ref> = {
  raisedAt: requests.raisedAt, slaDueAt: requests.slaDueAt, ref: requests.ref,
};

/** Server-paged, branch-scoped list for the Approvals page (requests.view). */
export async function listRequests(db: DbOrTx, actor: Actor, query: RequestListQuery): Promise<Page<RequestSummary>> {
  assertCan(actor, 'requests.view');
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
      .innerJoin(customers, eq(customers.id, requests.customerId))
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
    .innerJoin(customers, eq(customers.id, requests.customerId))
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
      && can(actor, step.permission, { branchId: row.branchId })
      && (!row.assigneeStaffId || row.assigneeStaffId === actor.staffId)
      && (await twoPersonConflict(db, r, step, actor.staffId)) === null;
  }
  const isRaiser = row.raisedBy === actor.staffId && can(actor, 'requests.raise', { branchId: row.branchId });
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
      reassign: row.status === 'PENDING' && can(actor, 'requests.approve.oh', { branchId: row.branchId }),
      cancel: isRaiser && (row.status === 'RETURNED' || (row.status === 'PENDING' && !approvedThisRound)),
    },
  };
}
