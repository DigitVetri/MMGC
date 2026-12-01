import { z } from 'zod';
import type { RequestType } from './workflow';
import { positivePaiseString } from './validators';

/**
 * Stage 3b auto-approval policies (PDF §12.1, §12.2; spec §2.8). One type per PDF case; the MD fills every number
 * (no defaults); MMGC starts with no policies. Policies never decide a PAYOUT_* step and never move gold.
 */
export const POLICY_TYPES = ['TOP_UP', 'RENEWAL', 'REPEAT_CUSTOMER_GOLD_LOAN', 'INTEREST_UPI_POSTING'] as const;
export type PolicyType = (typeof POLICY_TYPES)[number];

/**
 * Plan §5 conflict 1: INTEREST_UPI_POSTING needs the payment gateway (Stage 11) — registered, not selectable until then.
 */
export const SELECTABLE_POLICY_TYPES = ['TOP_UP', 'RENEWAL', 'REPEAT_CUSTOMER_GOLD_LOAN'] as const satisfies readonly PolicyType[];

/** The request type each policy is asked about (null: none in 3b). */
export const POLICY_REQUEST_TYPE: Record<PolicyType, RequestType | null> = {
  TOP_UP: 'LOAN_TOPUP',
  RENEWAL: 'LOAN_RENEWAL',
  REPEAT_CUSTOMER_GOLD_LOAN: 'GOLD_LOAN',
  INTEREST_UPI_POSTING: null,
};

/** What a matching policy does: APPROVE the non-payout steps, or ROUTE the MD step to the OH (REPEAT_CUSTOMER_GOLD_LOAN). */
export const POLICY_ACTIONS = ['APPROVE', 'ROUTE_TO_ROLE'] as const;
export type PolicyAction = (typeof POLICY_ACTIONS)[number];
export const POLICY_TYPE_ACTION: Record<PolicyType, PolicyAction> = {
  TOP_UP: 'APPROVE',
  RENEWAL: 'APPROVE',
  REPEAT_CUSTOMER_GOLD_LOAN: 'ROUTE_TO_ROLE',
  INTEREST_UPI_POSTING: 'APPROVE',
};

/** ACTIVE: evaluated · PAUSED: a new version written by any MD (instantly; reason required). */
export const POLICY_STATUSES = ['ACTIVE', 'PAUSED'] as const;
export type PolicyStatus = (typeof POLICY_STATUSES)[number];

export const POLICY_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,39}$/;

const months = z.number().int('Use whole months').min(1, 'At least 1 month').max(120, 'At most 120 months');
/** An explicit LTV % (MD-set; never ltv.bands — plan §5 conflict 15). Below this, in bps. */
const ltvBps = z.number().int('Use a whole number').min(1, 'More than 0').max(10_000, 'At most 100 %');

/**
 * Conditions per type (every number required, no default):
 * - TOP_UP (PDF §12.1): KYC verified, no overdue interest in the last N months, LTV after the top-up below X %, amount below ₹Y.
 * - RENEWAL: the same gold (always, a renewal re-values its own lot), clean repayment history over N months, LTV below X %.
 * - REPEAT_CUSTOMER_GOLD_LOAN: at least N earlier closed loans (F-3: across every concern), amount below ₹Y, LTV below X %
 *   → the MD step is routed to the OH (never an auto-approval).
 * - INTEREST_UPI_POSTING: registered for Stage 11 (no conditions yet; not selectable).
 * "No overdue" = no interest due left unpaid beyond its grace days in the window (F-2, as stated; confirm).
 */
export const policyConditionsSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('TOP_UP'),
    requireKycVerified: z.literal(true),
    noOverdueMonths: months,
    maxLtvAfterBps: ltvBps,
    maxAmountPaise: positivePaiseString,
  }).strict(),
  z.object({
    type: z.literal('RENEWAL'),
    cleanHistoryMonths: months,
    maxLtvBps: ltvBps,
  }).strict(),
  z.object({
    type: z.literal('REPEAT_CUSTOMER_GOLD_LOAN'),
    minClosedLoans: z.number().int('Use a whole number').min(1, 'At least 1').max(1000),
    maxAmountPaise: positivePaiseString,
    maxLtvBps: ltvBps,
  }).strict(),
  z.object({ type: z.literal('INTEREST_UPI_POSTING') }).strict(),
], 'Choose the policy type');
export type PolicyConditions = z.output<typeof policyConditionsSchema>;

/**
 * The evidence stored on the approvals row (and request history) for an auto-approval or a route: the policy version
 * and the exact data the decision used (figures as canonical strings / numbers; no personal data).
 */
export const policyEvidenceSchema = z.object({
  policyCode: z.string().regex(POLICY_CODE_PATTERN),
  policyVersion: z.number().int().min(1),
  type: z.enum(POLICY_TYPES),
  evaluatedAt: z.string(),
  /** Each condition checked: the rule, the threshold and the value seen. */
  checks: z.array(z.object({
    condition: z.string().min(1),
    threshold: z.union([z.string(), z.number(), z.boolean()]),
    actual: z.union([z.string(), z.number(), z.boolean(), z.null()]),
    passed: z.boolean(),
  }).strict()).min(1),
}).strict();
export type PolicyEvidence = z.output<typeof policyEvidenceSchema>;
