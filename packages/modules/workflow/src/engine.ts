// Owner: 3a track C. Pure helpers of the workflow engine (no database): step conditions, SLA, escalation levels.
import type { ChainDefinition, ChainStep, StepLimitSetting } from '@mmgc/domain';
import type { PolicyRoute } from './types';
import { ValidationError } from '@mmgc/platform';

/** What a step condition (`when`) is evaluated against. Limits are read with getSettingStrict by the caller. */
export interface StepContext {
  amountPaise: bigint | null;
  limits: Partial<Record<StepLimitSetting, bigint>>;
}

/** Whether a chain step runs for this request. Fails closed when the condition cannot be evaluated. */
export function stepApplies(step: ChainStep, ctx: StepContext): boolean {
  if (!step.when) return true;
  if (ctx.amountPaise === null) throw new ValidationError('This request needs an amount before it can go to the approval chain.');
  const limit = ctx.limits[step.when.setting];
  if (limit === undefined) throw new Error(`The approval limit ${step.when.setting} was not read`);
  return step.when.op === 'LTE' ? ctx.amountPaise <= limit : ctx.amountPaise > limit;
}

/** The first step at or after `fromIndex` whose condition holds, and the steps skipped on the way. */
export function nextApplicableStep(
  chain: ChainDefinition,
  fromIndex: number,
  ctx: StepContext,
): { step: ChainStep | null; index: number; skipped: ChainStep[] } {
  const skipped: ChainStep[] = [];
  for (let i = fromIndex; i < chain.steps.length; i++) {
    const s = chain.steps[i]!;
    if (stepApplies(s, ctx)) return { step: s, index: i, skipped };
    skipped.push(s);
  }
  return { step: null, index: chain.steps.length, skipped };
}

/** The limit settings a chain's conditions read. */
export const chainLimitSettings = (chain: ChainDefinition): StepLimitSetting[] =>
  [...new Set(chain.steps.flatMap((s) => (s.when ? [s.when.setting] : [])))];

const HOUR_MS = 3_600_000;
export const slaDueAt = (start: Date, hours: number): Date => new Date(start.getTime() + hours * HOUR_MS);

export interface EscalationThresholds {
  personAfterHours: number;
  departmentHeadAfterHours: number;
  ohAfterHours: number;
}

/** The escalation level (0 none · 1 person · 2 department head · 3 OH) a step due at `dueAt` has reached at `now`. */
export function escalationTarget(dueAt: Date, now: Date, th: EscalationThresholds): 0 | 1 | 2 | 3 {
  const late = now.getTime() - dueAt.getTime();
  if (late >= th.ohAfterHours * HOUR_MS) return 3;
  if (late >= th.departmentHeadAfterHours * HOUR_MS) return 2;
  if (late >= th.personAfterHours * HOUR_MS && late >= 0) return 1;
  return 0;
}

const ACRONYMS = new Set(['MD', 'OH', 'KYC', 'LTV', 'IT', 'HR', 'UPI', 'CID']);

/** "APPRAISER_CHECK" → "Appraiser check" (chain steps carry codes, not labels). */
export function stepLabel(code: string): string {
  return code
    .split('_')
    .filter(Boolean)
    .map((w, i) => (ACRONYMS.has(w) ? w : i === 0 ? w[0]! + w.slice(1).toLowerCase() : w.toLowerCase()))
    .join(' ');
}

/** My-actions dedupe key of a step (contract §0). Escalation items of the step use this key plus a suffix. */
export const stepPendingKey = (requestId: string, round: number, stepCode: string) => `workflow.step:${requestId}:${round}:${stepCode}`;

/** i18n params of a step's My-actions item: the step code (the message picks its label) and a readable fallback for custom codes. */
export const stepParams = (ref: string, stepCode: string, customer: string) => ({ ref, step: stepCode, stepName: stepLabel(stepCode), customer });

/**
 * Stage 3b: the permission that decides `step` of a request — the step's own, or requests.approve.oh when a policy routed
 * this round's step to the OH (requests.policy_route, PolicyDecision ROUTE_TO_ROLE).
 */
export function decidingPermission(r: { round: number; policyRoute: unknown }, step: ChainStep): ChainStep['permission'] {
  const route = r.policyRoute as PolicyRoute | null;
  return route && route.round === r.round && route.stepCode === step.code && route.role === 'OH' ? 'requests.approve.oh' : step.permission;
}
