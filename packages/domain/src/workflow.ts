import { copilotDataSchema } from './ai-copilot';
import { FLAGGED_LOAN_RISK_FLAGS } from './customer';
import { z } from 'zod';
import { ROLES } from './org';
import { paiseString, positivePaiseString } from './validators';

/**
 * Request types (rows in request_types). 3a: GOLD_LOAN. Stage 3b (plan §2; chains seeded as placeholders until MMGC's
 * approval screenshots): LOAN_TOPUP, LOAN_PART_RELEASE, LOAN_RENEWAL, GOLD_PURCHASE, EMI_LOAN, PAYMENT_REVERSAL,
 * PAYMENT_BACKDATE, CREDIT_ADJUSTMENT, CREDIT_REFUND, IMPORTED_SCHEME_ASSIGN, OPENING_CORRECTION (2 Dec, product owner;
 * placeholder chain awaiting MMGC — client sheet Stage 3 Q46). Closing has no request (open question C-1).
 */
export const REQUEST_TYPES = [
  'GOLD_LOAN',
  'LOAN_TOPUP', 'LOAN_PART_RELEASE', 'LOAN_RENEWAL', 'GOLD_PURCHASE', 'EMI_LOAN', 'PAYMENT_REVERSAL', 'PAYMENT_BACKDATE',
  'CREDIT_ADJUSTMENT', 'CREDIT_REFUND', 'IMPORTED_SCHEME_ASSIGN', 'OPENING_CORRECTION',
  // Stage 5 (placeholder chains; completion SERVICE — approval only; amount limits from takeover.* settings).
  'TAKEOVER', 'TAKEOVER_FUNDING', 'TAKEOVER_EXCEPTION', 'TAKEOVER_LOSS', 'TAKEOVER_PAYMENT_CORRECTION',
  // Stage 6 · F: a waiver of interest / penal (completion SERVICE: posted with the payment).
  'WAIVER',
  // Stage 7 · A: adding an IPM member, or new limits / fee for one (subject IPM_MEMBER; completion SERVICE).
  'IPM_MEMBER_CHANGE',
  // Stage 7 · B: a pledge (about the pledge) and its release.
  'PLEDGE', 'PLEDGE_RELEASE',
  // Stage 7 · B2c: the amount changed at a renewal; some customers' gold released from a pledge.
  'PLEDGE_AMOUNT_CHANGE', 'PLEDGE_PART_RELEASE',
  // Stage 7 · D: accepting an investment when an MD must approve it (about the investor; completion SERVICE).
  'INVESTMENT_IN',
  // Stage 7 · D2: an investor payout run an MD approves (investments.payoutApproval; subject PAYOUT_RUN; completion SERVICE).
  'INVESTOR_PAYOUT_RUN',
] as const;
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
  // Stage 3b: a policy routed an MD approval step to the OH (REPEAT_CUSTOMER_GOLD_LOAN); details carry the evidence.
  'POLICY_ROUTED',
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
/**
 * Stage 5 adds the takeover limits (REQUIRED settings, refused while unset — workflow resolves each). The last is not a
 * money figure: takeover.lossApproval BOTH_MDS reads as 0 (a second MD for every loss) and ONE_MD as the largest amount
 * (never), so a placeholder chain can express the setting with an amount condition.
 */
export const STEP_LIMIT_SETTINGS = [
  'approval.limits.ohMaxPaise',
  'takeover.approvalLimits.ohMaxPaise', 'takeover.approvalLimits.oneMdMaxPaise', 'takeover.approvalLimits.fundedOhMaxPaise',
  'takeover.approvalLimits.fundedOneMdMaxPaise', 'takeover.approvalLimits.paymentCorrectionMaxPaise', 'takeover.collectionTolerance.ohMayAcceptUpToPaise',
  'takeover.lossApproval.secondMdAbovePaise',
  // Stage 6 · F: the OH approves a waiver up to this amount.
  'waivers.approvals.ohMaxPaise',
  'ipm.approvals.ohMaxPaise',
  'ipm.approvals.oneMdMaxPaise',
  'pledging.approvalLimits.pledge.ohMaxPaise', 'pledging.approvalLimits.pledge.oneMdMaxPaise',
  'pledging.approvalLimits.release.ohMaxPaise', 'pledging.approvalLimits.release.oneMdMaxPaise',
] as const;
export type StepLimitSetting = (typeof STEP_LIMIT_SETTINGS)[number];

/** Pseudo step code for "the person who raised the request" in differentFrom. */
export const RAISER = 'RAISER';
/**
 * Pseudo step code for "the appraiser of the request's appraisal" (appraisals.appraiser_staff_id) in differentFrom.
 * Every CHECK and APPROVE step must list it (the person who appraised never checks or approves that loan); the DB
 * repeats it (approvals_not_appraiser, raiser and appraiser filled from the request by trigger). Resolves to nobody for
 * requests without an appraisal.
 */
export const APPRAISER_OF_RECORD = 'APPRAISER_OF_RECORD';
const RESERVED_STEP_CODES: readonly string[] = [RAISER, APPRAISER_OF_RECORD];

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
    /**
     * The decider must differ from the people who decided these earlier steps (same round), the raiser (RAISER) and the
     * appraiser of record (APPRAISER_OF_RECORD). Enforced by the service and by the DB trigger approvals_different_from.
     */
    differentFrom: z.array(z.union([z.literal(RAISER), z.literal(APPRAISER_OF_RECORD), stepCode])),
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
      if (RESERVED_STEP_CODES.includes(s.code)) ctx.addIssue({ code: 'custom', path: ['steps', i, 'code'], message: `“${s.code}” is a reserved name; choose another step code` });
      for (const ref of s.differentFrom) {
        if (!RESERVED_STEP_CODES.includes(ref) && !seen.has(ref)) {
          ctx.addIssue({ code: 'custom', path: ['steps', i, 'differentFrom'], message: `“${ref}” must be an earlier step` });
        }
      }
      if (!s.differentFrom.includes(RAISER)) {
        ctx.addIssue({ code: 'custom', path: ['steps', i, 'differentFrom'], message: 'The person who raised the request can never decide a step' });
      }
      if ((s.kind === 'CHECK' || s.kind === 'APPROVE') && !s.differentFrom.includes(APPRAISER_OF_RECORD)) {
        ctx.addIssue({ code: 'custom', path: ['steps', i, 'differentFrom'], message: 'The person who appraised the gold can never check or approve the request' });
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
 * Default GOLD_LOAN chain (spec §1), seeded as approval_chain_versions (GOLD_LOAN, 2) by migration 0017 (version 1,
 * seeded by 0016 without APPRAISER_OF_RECORD, stays in the append-only history; no request ever used it):
 * Operations raises → an Appraiser other than the one who appraised checks → OH approves up to
 * approval.limits.ohMaxPaise, MD above (neither may be the appraiser of record) → Accounts prepares the payout → a second
 * person checks → paid. Replace with MMGC's real chain when their screenshots arrive.
 */
export const DEFAULT_GOLD_LOAN_CHAIN: ChainDefinition = {
  schemaVersion: 1,
  steps: [
    {
      code: 'APPRAISER_CHECK', kind: 'CHECK', permission: 'requests.check', assigneeRole: 'APPRAISER', slaKey: 'appraisalCheck', when: null,
      differentFrom: [RAISER, APPRAISER_OF_RECORD],
    },
    {
      code: 'OH_APPROVAL', kind: 'APPROVE', permission: 'requests.approve.oh', assigneeRole: 'OH', slaKey: 'approvalOh',
      when: { field: 'amountPaise', op: 'LTE', setting: 'approval.limits.ohMaxPaise' }, differentFrom: [RAISER, APPRAISER_OF_RECORD, 'APPRAISER_CHECK'],
    },
    {
      code: 'MD_APPROVAL', kind: 'APPROVE', permission: 'requests.approve.md', assigneeRole: 'MD', slaKey: 'approvalMd',
      when: { field: 'amountPaise', op: 'GT', setting: 'approval.limits.ohMaxPaise' }, differentFrom: [RAISER, APPRAISER_OF_RECORD, 'APPRAISER_CHECK'],
    },
    { code: 'PAYOUT_PREPARE', kind: 'PAYOUT_PREPARE', permission: 'payout.prepare', assigneeRole: 'ACCOUNTS', slaKey: 'payoutPrepare', when: null, differentFrom: [RAISER] },
    {
      code: 'PAYOUT_CHECK', kind: 'PAYOUT_CHECK', permission: 'payout.check', assigneeRole: 'ACCOUNTS', slaKey: 'payoutCheck', when: null,
      differentFrom: [RAISER, 'PAYOUT_PREPARE'],
    },
  ],
};

/** The approval_chain_versions version that holds DEFAULT_GOLD_LOAN_CHAIN (tested against the seeded row). */
export const DEFAULT_GOLD_LOAN_CHAIN_VERSION = 2;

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
    /** Integration (decision 30 Nov): the customer's flags staff were warned about under the MD's WARN policy. */
    riskFlagsWarned: z.array(z.enum(FLAGGED_LOAN_RISK_FLAGS)).min(1).optional(),
    /** Stage 10 · B: uncleared document mismatches shown under kyc.mismatchAction = WARN_ONLY. */
    documentMismatches: z.array(z.string().max(60)).min(1).max(20).optional(),
    /** Stage 10 · C: what the case copilot found at submit and the reason given to go ahead with its warnings. */
    copilot: copilotDataSchema.optional(),
  })
  .strict();
export type GoldLoanRequestData = z.infer<typeof goldLoanRequestDataSchema>;
