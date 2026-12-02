// Owner: 3b track F. Auto-approval policies (PDF §12; spec §2.8): MD-only create / change (a new version with a reason,
// audited), any MD pauses at once (a new PAUSED version), the daily report. Replace the bodies, keep the signatures
// (s3b-contracts-report.md appendix). DB: policy_versions are append-only, consecutive, written by an MD (trigger).
import { z } from 'zod';
import {
  actionItems, and, approvals, asc, customers, desc, eq, gte, inArray, isNotNull, isUniqueViolation, policies, policyVersions, requestHistory,
  requests, sql, staff, staffRoles, type Db, type DbOrTx,
} from '@mmgc/db';
import {
  POLICY_CODE_PATTERN, POLICY_REQUEST_TYPE, POLICY_TYPES, SELECTABLE_POLICY_TYPES, addDays, isIsoDate, policyConditionsSchema,
  policyEvidenceSchema, todayIST, type PolicyConditions, type PolicyEvidence, type PolicyStatus, type PolicyType,
} from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, StaleEditError, ValidationError, assertCan, can, createActionItem, getSetting, parseInput,
  recordAudit, type Actor,
} from '@mmgc/platform';
import { checkPolicy, currentPolicyVersion, policyLockKey } from './policies';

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
  /** The request's amount (the daily report totals it). */
  amountPaise: bigint | null;
  customerName: string;
}

const reasonSchema = z.string().trim().min(3, 'Say why (at least 3 characters)').max(500, 'Keep the reason under 500 characters');

/** INTEREST_UPI_POSTING is registered but waits for the payment gateway (plan §5 conflict 1). */
export const UPI_POLICY_WAITS_MESSAGE = 'UPI interest posting by policy needs the payment gateway (Stage 11). It cannot be set up yet.';

const saveSchema = z.object({
  code: z.string().trim().toUpperCase().regex(POLICY_CODE_PATTERN, 'Use 2–40 capital letters, digits or _ , starting with a letter (e.g. SMALL_TOPUP)'),
  type: z.enum(POLICY_TYPES, 'Choose the policy type'),
  conditions: z.unknown(),
  reason: reasonSchema,
  /** The version the editor started from; 0 for a new policy. */
  expectedVersion: z.number().int().min(0),
}).strict();

const pauseSchema = z.object({ policyId: z.uuid('Choose a policy'), reason: reasonSchema }).strict();
const resumeSchema = z.object({ policyId: z.uuid('Choose a policy'), reason: reasonSchema, expectedVersion: z.number().int().min(1) }).strict();

const lockPolicy = (tx: DbOrTx, policyId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${policyLockKey(policyId)}, 0))`);

/** Conditions of `type`, every number MD-set (no defaults), or a plain refusal. */
function parseConditions(type: PolicyType, raw: unknown): PolicyConditions {
  if (type === 'INTEREST_UPI_POSTING') throw new ValidationError(UPI_POLICY_WAITS_MESSAGE);
  const withType = typeof raw === 'object' && raw !== null ? { ...(raw as Record<string, unknown>), type } : raw;
  const c = parseInput(policyConditionsSchema, withType);
  if (!(SELECTABLE_POLICY_TYPES as readonly string[]).includes(c.type)) throw new ValidationError(UPI_POLICY_WAITS_MESSAGE);
  return c;
}

/** Key order does not matter (Postgres jsonb reorders keys). */
const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical)
    : typeof v === 'object' && v !== null ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])])) : v;
const sameConditions = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/**
 * policies.manage (MD): creates a policy or a new version `{ code, type, conditions, reason, expectedVersion }`.
 * A new policy starts ACTIVE (version 1); a change keeps the current status (a paused policy stays paused until an MD
 * resumes it). Every save is a new append-only version with its reason, audited; the DB also checks the writer is an MD.
 */
export async function savePolicyVersion(db: DbOrTx, actor: Actor, input: unknown): Promise<{ policyId: string; version: number }> {
  assertCan(actor, 'policies.manage');
  const p = parseInput(saveSchema, input);
  const conditions = parseConditions(p.type, p.conditions);
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx.select({ id: policies.id, type: policies.type }).from(policies).where(eq(policies.code, p.code));
      if (!existing) {
        if (p.expectedVersion !== 0) throw new StaleEditError();
        const [created] = await tx.insert(policies).values({ code: p.code, type: p.type, createdBy: actor.staffId }).returning({ id: policies.id });
        await lockPolicy(tx, created!.id);
        await tx.insert(policyVersions).values({ policyId: created!.id, version: 1, status: 'ACTIVE', conditions, reason: p.reason, createdBy: actor.staffId });
        await recordAudit(tx, {
          actorStaffId: actor.staffId, action: 'policies.created', entityType: 'policy', entityId: created!.id,
          before: null, after: { code: p.code, type: p.type, version: 1, status: 'ACTIVE', conditions }, reason: p.reason, ip: actor.ip,
        });
        return { policyId: created!.id, version: 1 };
      }
      if (p.expectedVersion === 0) throw new ConflictError(`A policy with the code ${p.code} already exists. Open it to change it.`);
      if (existing.type !== p.type) throw new ValidationError(`The code ${p.code} is already used by another kind of policy. Choose another code.`);
      await lockPolicy(tx, existing.id);
      const cur = await currentPolicyVersion(tx, existing.id);
      if (!cur || cur.version !== p.expectedVersion) throw new StaleEditError();
      if (sameConditions(cur.conditions, conditions)) throw new ValidationError(`Nothing changed: these are the conditions of version ${cur.version}.`);
      const version = cur.version + 1;
      await tx.insert(policyVersions).values({ policyId: existing.id, version, status: cur.status, conditions, reason: p.reason, createdBy: actor.staffId });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'policies.version_saved', entityType: 'policy', entityId: existing.id,
        before: { version: cur.version, status: cur.status, conditions: cur.conditions }, after: { version, status: cur.status, conditions },
        reason: p.reason, ip: actor.ip,
      });
      return { policyId: existing.id, version };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('Someone else just saved this policy. Reload and try again.');
    throw e;
  }
}

/** Writes the next version with `status` and the current conditions (pause / resume), under the policy's exclusive lock. */
async function setStatus(
  db: DbOrTx, actor: Actor, policyId: string, status: PolicyStatus, reason: string, expectedVersion: number | null,
): Promise<{ version: number }> {
  return db.transaction(async (tx) => {
    const [p] = await tx.select({ id: policies.id, code: policies.code }).from(policies).where(eq(policies.id, policyId));
    if (!p) throw new NotFoundError('This policy was not found.');
    await lockPolicy(tx, p.id);
    const cur = await currentPolicyVersion(tx, p.id);
    if (!cur) throw new NotFoundError('This policy was not found.');
    if (expectedVersion !== null && cur.version !== expectedVersion) throw new StaleEditError();
    if (cur.status === status) throw new ConflictError(status === 'PAUSED' ? 'This policy is already paused.' : 'This policy is already active.');
    const version = cur.version + 1;
    await tx.insert(policyVersions).values({ policyId: p.id, version, status, conditions: cur.conditions, reason, createdBy: actor.staffId });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: status === 'PAUSED' ? 'policies.paused' : 'policies.resumed', entityType: 'policy', entityId: p.id,
      before: { version: cur.version, status: cur.status }, after: { version, status }, reason, ip: actor.ip,
    });
    return { version };
  });
}

/** policies.pause (any MD): a new PAUSED version at once `{ policyId, reason }` (and resume = a new ACTIVE version). */
export async function pausePolicy(db: DbOrTx, actor: Actor, input: unknown): Promise<{ version: number }> {
  assertCan(actor, 'policies.pause');
  const p = parseInput(pauseSchema, input);
  return setStatus(db, actor, p.policyId, 'PAUSED', p.reason, null);
}

/** policies.manage (MD): a paused policy becomes ACTIVE again as a new version `{ policyId, reason, expectedVersion }`. */
export async function resumePolicy(db: DbOrTx, actor: Actor, input: unknown): Promise<{ version: number }> {
  assertCan(actor, 'policies.manage');
  const p = parseInput(resumeSchema, input);
  return setStatus(db, actor, p.policyId, 'ACTIVE', p.reason, p.expectedVersion);
}

const assertCanSeePolicies = (actor: Actor) => {
  if (!can(actor, 'policies.manage') && !can(actor, 'policies.report.view')) throw new ForbiddenError();
};

const versionColumns = {
  version: policyVersions.version, status: policyVersions.status, conditions: policyVersions.conditions, reason: policyVersions.reason,
  changedByName: staff.name, changedAt: policyVersions.createdAt,
};

/** policies.manage / policies.report.view: every policy at its current version. */
export async function listPolicies(db: DbOrTx, actor: Actor): Promise<PolicyRow[]> {
  assertCanSeePolicies(actor);
  const rows = await db
    .select({ id: policies.id, code: policies.code, type: policies.type, ...versionColumns })
    .from(policies)
    .innerJoin(policyVersions, eq(policyVersions.policyId, policies.id))
    .leftJoin(staff, eq(staff.id, policyVersions.createdBy))
    .where(sql`${policyVersions.version} = (SELECT max(w.version) FROM policy_versions w WHERE w.policy_id = ${policies.id})`)
    .orderBy(asc(policies.code));
  return rows.map((r) => ({ ...r, conditions: r.conditions as PolicyConditions }));
}

export type PolicyVersionRow = Omit<PolicyRow, 'id' | 'code' | 'type'>;

/** policies.manage / policies.report.view: every version of a policy, newest first (the history the MDs keep). */
export async function listPolicyVersions(db: DbOrTx, actor: Actor, policyId: string): Promise<PolicyVersionRow[]> {
  assertCanSeePolicies(actor);
  const rows = await db.select(versionColumns).from(policyVersions).leftJoin(staff, eq(staff.id, policyVersions.createdBy))
    .where(eq(policyVersions.policyId, policyId)).orderBy(desc(policyVersions.version));
  return rows.map((r) => ({ ...r, conditions: r.conditions as PolicyConditions }));
}

/** The IST calendar date of a timestamp column. */
const istDate = (col: unknown) => sql`(${col} AT TIME ZONE 'Asia/Kolkata')::date`;

/** Every auto-approval and route of one IST date (no permission check: the daily report job and listAutoApprovals). */
async function autoApprovalsOn(db: DbOrTx, date: string): Promise<(AutoApprovalRow & { branchId: string })[]> {
  const base = {
    requestId: requests.id, ref: requests.ref, type: requests.type, amountPaise: requests.amountPaise, branchId: requests.branchId,
    customerName: customers.fullName,
  };
  const [approved, routed] = await Promise.all([
    db.select({ ...base, stepCode: approvals.stepCode, policyCode: approvals.policyCode, policyVersion: approvals.policyVersion, evidence: approvals.evidence, at: approvals.decidedAt })
      .from(approvals).innerJoin(requests, eq(requests.id, approvals.requestId)).innerJoin(customers, eq(customers.id, requests.customerId))
      .where(and(isNotNull(approvals.policyCode), sql`${istDate(approvals.decidedAt)} = ${date}::date`)),
    db.select({ ...base, stepCode: requestHistory.toStep, details: requestHistory.details, at: requestHistory.at })
      .from(requestHistory).innerJoin(requests, eq(requests.id, requestHistory.requestId)).innerJoin(customers, eq(customers.id, requests.customerId))
      .where(and(eq(requestHistory.action, 'POLICY_ROUTED'), sql`${istDate(requestHistory.at)} = ${date}::date`)),
  ]);
  const rows: (AutoApprovalRow & { branchId: string })[] = [
    ...approved.map((r) => ({
      ...r, stepCode: r.stepCode, policyCode: r.policyCode!, policyVersion: r.policyVersion!, action: 'APPROVE' as const,
      evidence: (r.evidence ?? {}) as Record<string, unknown>,
    })),
    ...routed.map(({ details, ...r }) => {
      const d = details as { policyCode?: string; policyVersion?: number; evidence?: Record<string, unknown> };
      return { ...r, stepCode: r.stepCode ?? '', policyCode: d.policyCode ?? '', policyVersion: d.policyVersion ?? 0, action: 'ROUTE_TO_ROLE' as const, evidence: d.evidence ?? {} };
    }),
  ];
  return rows.sort((a, b) => a.at.getTime() - b.at.getTime() || a.ref.localeCompare(b.ref));
}

/** policies.report.view: the auto-approvals and routes of one IST business date (the daily report). */
export async function listAutoApprovals(db: DbOrTx, actor: Actor, date: string): Promise<AutoApprovalRow[]> {
  assertCan(actor, 'policies.report.view');
  if (!isIsoDate(date)) throw new ValidationError('Choose a date.');
  const rows = await autoApprovalsOn(db, date);
  return rows.filter((r) => can(actor, 'policies.report.view', { branchId: r.branchId })).map(({ branchId: _b, ...r }) => r);
}

/** "1 Dec 2026" (the way dates are shown, never ISO). */
export const displayDate = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

const IST_TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Dedupe key of one person's daily report for one date (never raised twice, even after it was marked done). */
export const dailyReportKey = (date: string, staffId: string) => `policies.dailyReport:${date}:${staffId}`;

/**
 * Worker job policies-daily-report: at policies.dailyReportTime (IST), policies.dailyReport items to the OH and every MD
 * (once per date). The report sent on a day covers the whole of the day before (IST), so no auto-approval is ever left
 * out whatever time the MD sets. One item per person (each active OH and MD), idempotent per date: a person whose item
 * for that date exists (open or done) is skipped; two runs at once take turns on an advisory lock.
 */
export async function runPoliciesDailyReport(db: Db, now: Date = new Date()): Promise<{ sent: boolean }> {
  const time = await getSetting(db, 'policies.dailyReportTime');
  if (IST_TIME.format(now) < time) return { sent: false };
  const date = addDays(todayIST(now), -1);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('policies-daily-report', 0))`);
    const people = await tx.selectDistinct({ id: staff.id }).from(staff).innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
      .where(and(eq(staff.active, true), inArray(staffRoles.role, ['OH', 'MD'])));
    if (people.length === 0) return { sent: false };
    const keys = people.map((p) => dailyReportKey(date, p.id));
    const done = new Set((await tx.select({ key: actionItems.dedupeKey }).from(actionItems).where(inArray(actionItems.dedupeKey, keys))).map((r) => r.key));
    const todo = people.filter((p) => !done.has(dailyReportKey(date, p.id)));
    if (todo.length === 0) return { sent: false };
    const count = (await autoApprovalsOn(tx, date)).length;
    for (const p of todo) {
      await createActionItem(tx, {
        kind: 'policies.dailyReport', assigneeStaffId: p.id, href: `/policies/report?date=${date}`, params: { date: displayDate(date), count },
        dedupeKey: dailyReportKey(date, p.id), entityType: 'policy_report', entityId: null,
      });
    }
    return { sent: true };
  });
}

/** How many days back the editor's preview looks (operational, not a money rule) and how many requests it reads at most. */
export const PREVIEW_DAYS = 30;
export const PREVIEW_MAX_REQUESTS = 200;

export interface PolicyPreviewRow {
  requestId: string;
  ref: string;
  raisedAt: Date;
  amountPaise: bigint | null;
  matches: boolean;
  /** The conditions that were not met (empty when it matches); null when the request's data could not be read. */
  failed: string[] | null;
  evidence: PolicyEvidence | null;
}

export interface PolicyPreview {
  type: PolicyType;
  fromDate: string;
  toDate: string;
  considered: number;
  matched: number;
  matchedAmountPaise: bigint;
  /** More requests than PREVIEW_MAX_REQUESTS were raised: only the newest were read. */
  truncated: boolean;
  rows: PolicyPreviewRow[];
}

const previewSchema = z.object({
  code: z.string().trim().toUpperCase().regex(POLICY_CODE_PATTERN).optional(),
  type: z.enum(POLICY_TYPES, 'Choose the policy type'),
  conditions: z.unknown(),
}).strict();

/**
 * policies.manage: "what this would have approved in the last 30 days" — read-only. Each request of the policy's kind
 * raised in the window is checked with the same evaluator as the hook, as of the day it was raised (the customer's KYC
 * flags and closed loans are read as they are today).
 */
export async function previewPolicy(db: DbOrTx, actor: Actor, input: unknown, now: Date = new Date()): Promise<PolicyPreview> {
  assertCan(actor, 'policies.manage');
  const p = parseInput(previewSchema, input);
  const conditions = parseConditions(p.type, p.conditions);
  const requestType = POLICY_REQUEST_TYPE[p.type]!;
  const toDate = todayIST(now);
  const fromDate = addDays(toDate, -(PREVIEW_DAYS - 1));
  const found = await db.select({
    id: requests.id, ref: requests.ref, type: requests.type, customerId: requests.customerId, amountPaise: requests.amountPaise,
    loanId: requests.loanId, appraisalId: requests.appraisalId, data: requests.data, raisedAt: requests.raisedAt, branchId: requests.branchId,
  }).from(requests)
    .where(and(eq(requests.type, requestType), gte(sql`${istDate(requests.raisedAt)}`, sql`${fromDate}::date`)))
    .orderBy(desc(requests.raisedAt)).limit(PREVIEW_MAX_REQUESTS + 1);
  const scoped = found.filter((r) => can(actor, 'policies.manage', { branchId: r.branchId }));
  const rows: PolicyPreviewRow[] = [];
  for (const r of scoped.slice(0, PREVIEW_MAX_REQUESTS)) {
    const check = await checkPolicy(db, r, { code: p.code ?? 'PREVIEW', version: 1, conditions }, todayIST(r.raisedAt), now);
    rows.push({
      requestId: r.id, ref: r.ref, raisedAt: r.raisedAt, amountPaise: r.amountPaise, matches: check.matches, evidence: check.evidence,
      failed: check.evidence ? check.evidence.checks.filter((c) => !c.passed).map((c) => c.condition) : null,
    });
  }
  const matchedRows = rows.filter((r) => r.matches);
  return {
    type: p.type, fromDate, toDate, considered: rows.length, matched: matchedRows.length,
    matchedAmountPaise: matchedRows.reduce((s, r) => s + (r.amountPaise ?? 0n), 0n), truncated: scoped.length > PREVIEW_MAX_REQUESTS, rows,
  };
}

export interface RequestPolicyDecision {
  action: 'APPROVE' | 'ROUTE_TO_ROLE';
  round: number;
  stepCode: string;
  policyCode: string;
  policyVersion: number;
  /** The evidence as stored (null when it is not in today's evidence shape). */
  evidence: PolicyEvidence | null;
  at: Date;
}

/** requests.view (in scope): what policies decided on a request — approvals with their evidence, and routes to the OH. */
export async function policyDecisionsForRequest(db: DbOrTx, actor: Actor, requestId: string): Promise<RequestPolicyDecision[]> {
  assertCan(actor, 'requests.view');
  const [r] = await db.select({ branchId: requests.branchId }).from(requests).where(eq(requests.id, requestId));
  if (!r || !can(actor, 'requests.view', { branchId: r.branchId })) return [];
  const [approved, routed] = await Promise.all([
    db.select({ round: approvals.round, stepCode: approvals.stepCode, policyCode: approvals.policyCode, policyVersion: approvals.policyVersion, evidence: approvals.evidence, at: approvals.decidedAt })
      .from(approvals).where(and(eq(approvals.requestId, requestId), isNotNull(approvals.policyCode))),
    db.select({ round: requestHistory.round, stepCode: requestHistory.toStep, details: requestHistory.details, at: requestHistory.at })
      .from(requestHistory).where(and(eq(requestHistory.requestId, requestId), eq(requestHistory.action, 'POLICY_ROUTED'))),
  ]);
  const parse = (e: unknown) => {
    const x = policyEvidenceSchema.safeParse(e);
    return x.success ? x.data : null;
  };
  return [
    ...approved.map((a) => ({ action: 'APPROVE' as const, round: a.round, stepCode: a.stepCode, policyCode: a.policyCode!, policyVersion: a.policyVersion!, evidence: parse(a.evidence), at: a.at })),
    ...routed.map((h) => {
      const d = h.details as { policyCode?: string; policyVersion?: number; evidence?: unknown };
      return { action: 'ROUTE_TO_ROLE' as const, round: h.round, stepCode: h.stepCode ?? '', policyCode: d.policyCode ?? '', policyVersion: d.policyVersion ?? 0, evidence: parse(d.evidence), at: h.at };
    }),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
}
