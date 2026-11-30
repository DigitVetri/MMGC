// Owner: 3a track C (Workflow engine). Replace the bodies, keep the signatures.
import type { Db, DbOrTx, Tx } from '@mmgc/db';
import { notImplemented3a } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
// Inputs are validated inside (services accept `unknown`): RaiseRequestInput, DecideStepInput, ResubmitInput, ReassignInput,
// CancelInput in ./types.
import type { Page, RequestDetail, RequestListQuery, RequestSummary, StepTransition } from './types';

/**
 * Raises and submits a request (requests.raise; branch = the customer's). Validates `input` (RaiseRequestInput) and its
 * data per type, pins the current chain version (frozen for the request's life — DB guard), asks evaluatePolicies
 * (null in 3a), moves to the first step whose `when` holds (writing STEP_SKIPPED for the others; `when` limits such as
 * approval.limits are read with getSettingStrict — fail closed), sets step_started_at = now and sla_due_at from
 * sla.hours[step.slaKey], creates the
 * My-actions item `workflow.stepPending` (dedupeKey `workflow.step:<requestId>:<round>:<step>`), history SUBMITTED,
 * customer event REQUEST_RAISED, audit 'request.raised'. Ref from nextRequestRef. May run inside a caller's transaction.
 */
export async function raiseRequest(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string } & StepTransition> {
  return notImplemented3a('C', 'raiseRequest');
}

/**
 * Approve / return / reject the current CHECK or APPROVE step (DecideStepInput). The actor needs the step's
 * permission (in the request's branch), must not be the raiser (DB CHECK too) nor anyone listed in the step's
 * differentFrom — earlier steps' deciders this round and APPRAISER_OF_RECORD (the request's appraisal's appraiser);
 * the DB trigger approvals_before_insert repeats all of it. Every step move sets step_started_at. RETURN → RETURNED (raiser resubmits); REJECT → REJECTED; APPROVE → next applicable step or, at the
 * end, COMPLETED. PAYOUT_* steps are refused here (use preparePayout / checkPayout). Closes/opens action items,
 * history, customer event REQUEST_DECIDED, audit. StaleEditError on an old expectedVersion.
 */
export async function decideStep(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<StepTransition> {
  return notImplemented3a('C', 'decideStep');
}

/**
 * Completes the current PAYOUT_PREPARE / PAYOUT_CHECK step inside the payout service's transaction (track D calls it
 * from preparePayout / checkPayout). Inserts the step's `approvals` row (decision APPROVED, decided_by = actor), so
 * approvals_two_person (raiser) and the chain's differentFrom (check ≠ prepare) hold at the DB for payout steps too;
 * history, action items as decideStep. PAYOUT_CHECK completing the last step → COMPLETED.
 */
export async function completePayoutStep(
  _tx: Tx,
  _actor: Actor,
  _input: { requestId: string; expectedVersion: number; kind: 'PAYOUT_PREPARE' | 'PAYOUT_CHECK' },
): Promise<StepTransition> {
  return notImplemented3a('C', 'completePayoutStep');
}

/**
 * RETURNED → PENDING at the first step of the next round (raiser only; requests.raise). ResubmitInput — may carry a
 * new appraisalId (GOLD_LOAN: the new appraisal must be COMPLETED; it is marked USED in the same transaction, and the
 * old one freed with freeAppraisal). The DB (requests_appraisal_guard) refuses PENDING unless the appraisal is USED and
 * the customer's. Same chain version (frozen).
 */
export async function resubmitRequest(_db: Db, _actor: Actor, _input: unknown): Promise<StepTransition> {
  return notImplemented3a('C', 'resubmitRequest');
}

/** Moves the current step to another person or role (requests.approve.oh; reason required, history REASSIGNED). ReassignInput. */
export async function reassignRequest(_db: Db, _actor: Actor, _input: unknown): Promise<StepTransition> {
  return notImplemented3a('C', 'reassignRequest');
}

/** The raiser cancels before any step was approved in this round (CancelInput; reason required). */
export async function cancelRequest(_db: Db, _actor: Actor, _input: unknown): Promise<StepTransition> {
  return notImplemented3a('C', 'cancelRequest');
}

/** One request with its pinned chain, planned steps, history and approvals (requests.view, branch-scoped; NotFound outside). */
export async function getRequest(_db: DbOrTx, _actor: Actor, _requestId: string): Promise<RequestDetail> {
  return notImplemented3a('C', 'getRequest');
}

/** Server-paged, branch-scoped list for the Approvals page (requests.view). */
export async function listRequests(_db: DbOrTx, _actor: Actor, _query: RequestListQuery): Promise<Page<RequestSummary>> {
  return notImplemented3a('C', 'listRequests');
}
