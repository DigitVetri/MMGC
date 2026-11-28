import { z } from 'zod';
import { ROLES } from './org';
import { paiseString, positivePaiseString } from './validators';

/** Request types (rows in request_types). 3a: GOLD_LOAN; 3b adds servicing types. */
export const REQUEST_TYPES = ['GOLD_LOAN'] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];
export const REQUEST_TYPE_PATTERN = /^[A-Z][A-Z0-9_]{1,39}$/;

/**
 * PENDING: waiting on `current_step` · RETURNED: sent back to the raiser with a reason (resubmit → PENDING, next round) ·
 * COMPLETED: every step done (gold loan: paid and booked) · REJECTED · CANCELLED (by the raiser before any decision).
 */
export const REQUEST_STATUSES = ['PENDING', 'RETURNED', 'COMPLETED', 'REJECTED', 'CANCELLED'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** request_history.action (append-only). */
export const REQUEST_ACTIONS = [
  'SUBMITTED', 'APPROVED', 'RETURNED', 'REJECTED', 'RESUBMITTED', 'REASSIGNED', 'ESCALATED', 'STEP_SKIPPED', 'POLICY_APPROVED',
  'CANCELLED', 'COMPLETED',
] as const;
export type RequestAction = (typeof REQUEST_ACTIONS)[number];

/** CHECK / APPROVE are decided with decideStep; PAYOUT_* only through preparePayout / checkPayout. */
export const STEP_KINDS = ['CHECK', 'APPROVE', 'PAYOUT_PREPARE', 'PAYOUT_CHECK'] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export const STEP_DECISIONS = ['APPROVED', 'RETURNED', 'REJECTED'] as const;
export type StepDecision = (typeof STEP_DECISIONS)[number];

/** Permissions a chain step may require (each is in @mmgc/platform PERMISSIONS — tested there). */
export const STEP_PERMISSIONS = ['requests.check', 'requests.approve.oh', 'requests.approve.md', 'payout.prepare', 'payout.check'] as const;
export type StepPermission = (typeof STEP_PERMISSIONS)[number];

/** Keys of setting `sla.hours` a step's deadline comes from. */
export const SLA_STEP_KEYS = ['appraisalCheck', 'approvalOh', 'approvalMd', 'payoutPrepare', 'payoutCheck'] as const;
export type SlaStepKey = (typeof SLA_STEP_KEYS)[number];

/** Settings a step condition can compare the request amount with. */
export const STEP_LIMIT_SETTINGS = ['approval.limits.ohMaxPaise'] as const;
export type StepLimitSetting = (typeof STEP_LIMIT_SETTINGS)[number];

/** Pseudo step code for "the person who raised the request" in differentFrom. */
export const RAISER = 'RAISER';

const stepCode = z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/, 'Step code like OH_APPROVAL');

export const chainStepSchema = z
  .object({
    code: stepCode,
    kind: z.enum(STEP_KINDS),
    permission: z.enum(STEP_PERMISSIONS),
    /** Who the step is assigned to (anyone with this role in the request's branch, or all-branch). */
    assigneeRole: z.enum(ROLES),
    slaKey: z.enum(SLA_STEP_KEYS),
    /** The step runs only when the condition holds (null = always). Skipped steps write STEP_SKIPPED history. */
    when: z
      .object({ field: z.literal('amountPaise'), op: z.enum(['LTE', 'GT']), setting: z.enum(STEP_LIMIT_SETTINGS) })
      .strict()
      .nullable(),
    /** The decider must differ from the people who decided these earlier steps (and from the raiser if RAISER is listed). */
    differentFrom: z.array(z.union([z.literal(RAISER), stepCode])),
  })
  .strict();
export type ChainStep = z.infer<typeof chainStepSchema>;

/** approval_chain_versions.definition (jsonb). Versioned, append-only, edited by MDs (workflow.manage). */
export const chainDefinitionSchema = z
  .object({
    schemaVersion: z.literal(1),
    steps: z.array(chainStepSchema).min(1, 'Add at least one step'),
  })
  .strict()
  .superRefine((d, ctx) => {
    const seen = new Set<string>();
    d.steps.forEach((s, i) => {
      if (seen.has(s.code)) ctx.addIssue({ code: 'custom', path: ['steps', i, 'code'], message: 'Each step needs a different code' });
      for (const ref of s.differentFrom) {
        if (ref !== RAISER && !seen.has(ref)) {
          ctx.addIssue({ code: 'custom', path: ['steps', i, 'differentFrom'], message: `“${ref}” must be an earlier step` });
        }
      }
      if (!s.differentFrom.includes(RAISER)) {
        ctx.addIssue({ code: 'custom', path: ['steps', i, 'differentFrom'], message: 'The person who raised the request can never decide a step' });
      }
      seen.add(s.code);
    });
    const kinds = d.steps.map((s) => s.kind);
    const prep = kinds.indexOf('PAYOUT_PREPARE');
    const check = kinds.indexOf('PAYOUT_CHECK');
    if ((prep === -1) !== (check === -1) || (prep !== -1 && check !== prep + 1)) {
      ctx.addIssue({ code: 'custom', path: ['steps'], message: 'A payout needs a prepare step followed directly by a check step' });
    }
    if (check !== -1) {
      const s = d.steps[check]!;
      if (!s.differentFrom.includes(d.steps[prep]!.code)) {
        ctx.addIssue({ code: 'custom', path: ['steps', check, 'differentFrom'], message: 'The payout check must be done by a different person than the preparer' });
      }
      if (check !== d.steps.length - 1) ctx.addIssue({ code: 'custom', path: ['steps'], message: 'The payout check must be the last step' });
    }
  });
export type ChainDefinition = z.infer<typeof chainDefinitionSchema>;

/**
 * Default GOLD_LOAN chain (spec §1), seeded as approval_chain_versions (GOLD_LOAN, 1) by the 3a migration:
 * Operations raises → Appraiser checks → OH approves up to approval.limits.ohMaxPaise, MD above → Accounts prepares
 * the payout → a second person checks → paid. Replace with MMGC's real chain when their screenshots arrive.
 */
export const DEFAULT_GOLD_LOAN_CHAIN: ChainDefinition = {
  schemaVersion: 1,
  steps: [
    { code: 'APPRAISER_CHECK', kind: 'CHECK', permission: 'requests.check', assigneeRole: 'APPRAISER', slaKey: 'appraisalCheck', when: null, differentFrom: [RAISER] },
    {
      code: 'OH_APPROVAL', kind: 'APPROVE', permission: 'requests.approve.oh', assigneeRole: 'OH', slaKey: 'approvalOh',
      when: { field: 'amountPaise', op: 'LTE', setting: 'approval.limits.ohMaxPaise' }, differentFrom: [RAISER, 'APPRAISER_CHECK'],
    },
    {
      code: 'MD_APPROVAL', kind: 'APPROVE', permission: 'requests.approve.md', assigneeRole: 'MD', slaKey: 'approvalMd',
      when: { field: 'amountPaise', op: 'GT', setting: 'approval.limits.ohMaxPaise' }, differentFrom: [RAISER, 'APPRAISER_CHECK'],
    },
    { code: 'PAYOUT_PREPARE', kind: 'PAYOUT_PREPARE', permission: 'payout.prepare', assigneeRole: 'ACCOUNTS', slaKey: 'payoutPrepare', when: null, differentFrom: [RAISER] },
    {
      code: 'PAYOUT_CHECK', kind: 'PAYOUT_CHECK', permission: 'payout.check', assigneeRole: 'ACCOUNTS', slaKey: 'payoutCheck', when: null,
      differentFrom: [RAISER, 'PAYOUT_PREPARE'],
    },
  ],
};

/** Escalation ladder levels written to requests.escalation_level (spec §2.3: person → department head → OH). */
export const ESCALATION_LEVELS = ['NONE', 'PERSON', 'DEPARTMENT_HEAD', 'OH'] as const;
export type EscalationLevel = (typeof ESCALATION_LEVELS)[number];

/**
 * requests.data for GOLD_LOAN (written by the journey, track F; read by C/D/E).
 * The document checklist lives here until booking (customer_checklist_items has no request link); booking copies it
 * to customer_checklist_items with the new loan_id.
 */
export const goldLoanRequestDataSchema = z
  .object({
    appraisalId: z.uuid(),
    concernId: z.uuid(),
    schemeId: z.uuid(),
    schemeVersion: z.number().int().min(1),
    /** Required when the chosen scheme is not the appraisal's best fit. */
    schemeChoiceReason: z.string().trim().min(3).max(500).nullable(),
    amountPaise: positivePaiseString,
    /** Eligible amount under the chosen scheme at submit time (amount ≤ eligible). */
    eligiblePaise: paiseString,
    checklist: z.array(
      z.object({ itemCode: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/), status: z.enum(['NOT_MARKED', 'WITH_US', 'WITH_CUSTOMER']), note: z.string().max(200).nullable() }).strict(),
    ),
  })
  .strict();
export type GoldLoanRequestData = z.infer<typeof goldLoanRequestDataSchema>;
