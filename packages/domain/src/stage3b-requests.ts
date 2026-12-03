import { z } from 'zod';
import type { TakeoverRequestType } from './takeover';
import { isIsoDate } from './dates';
import { EMI_METHODS_3B } from './emi';
import { OPENING_ANCHORS } from './interest';
import { PAYOUT_MODES } from './payout';
import {
  CLOSING_RULES, EXCESS_CHOICES, OPENING_CORRECTION_INTEREST_RULES, PART_RELEASE_RULE, PAYMENT_MODES, RENEWAL_DAY_INTEREST, topUpRulesSchema,
} from './servicing-events';
import { PAYMENT_REFERENCE_PATTERN, paymentSplitSchema } from './servicing-payloads';
import { paiseString, positivePaiseString } from './validators';
import { APPRAISER_OF_RECORD, RAISER, chainDefinitionSchema, type ChainDefinition, type ChainStep, type RequestType } from './workflow';

/**
 * Stage 3b request types (plan §2): requests.data per type (validated by the workflow request-type registry on raise
 * and resubmit) and the placeholder approval chains seeded by migration 0025 (version 1 each; tested equal). The chains
 * are placeholders until MMGC's "MMGC Approvals" screenshots (as 3a); an MD edits them (workflow.manage).
 */

const uuid = z.uuid();
const isoDate = z.string().refine(isIsoDate, 'Enter a date as YYYY-MM-DD');
const reason = z.string().trim().min(3, 'Give a reason (at least 3 characters)').max(500, 'Keep the reason under 500 characters');
const checklist = z.array(
  z.object({ itemCode: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/), status: z.enum(['NOT_MARKED', 'WITH_US', 'WITH_CUSTOMER']), note: z.string().max(200).nullable() }).strict(),
);

/** Gold servicing types: at most one open (PENDING / RETURNED) per loan (DB partial UNIQUE requests_one_open_servicing_per_loan). */
export const SERVICING_REQUEST_TYPES = ['LOAN_TOPUP', 'LOAN_PART_RELEASE', 'LOAN_RENEWAL', 'GOLD_PURCHASE'] as const satisfies readonly RequestType[];

/**
 * LOAN_TOPUP (track B): the engine's topUpEligibility at submit (snapshot; re-checked on completion). MMGC 1.3: the
 * interest and penal due are taken from the top-up, so the payout is net of them (amount − settled = netPayout).
 */
export const topUpRequestDataSchema = z.object({
  loanId: uuid,
  /** The top-up (added to principal). */
  amountPaise: positivePaiseString,
  /** 3a eligibility of the lot at the latest approved rate, and the largest top-up (eligible − principal outstanding). */
  eligibleTotalPaise: paiseString,
  maxTopUpPaise: paiseString,
  /** Interest and penal due on the top-up date, settled from the top-up (MMGC 1.3). */
  settleInterestPaise: paiseString,
  settlePenalPaise: paiseString,
  /** What the customer receives: amount − settled interest − settled penal (> 0). */
  netPayoutPaise: positivePaiseString,
  newPrincipalPaise: positivePaiseString,
  /** LTV after the top-up against the re-valued gold, bps (policies read it). */
  ltvAfterBps: z.number().int().min(0),
  /** servicing.topUp at submit (TBC setting; copied into the TOP_UP event). */
  rules: topUpRulesSchema,
  rateDate: isoDate,
  goldRateIds: z.array(uuid).min(1),
  asOf: isoDate,
}).strict().superRefine((d, ctx) => {
  if (BigInt(d.amountPaise) - BigInt(d.settleInterestPaise) - BigInt(d.settlePenalPaise) !== BigInt(d.netPayoutPaise)) {
    ctx.addIssue({ code: 'custom', path: ['netPayoutPaise'], message: 'The payout must be the top-up less the interest and penal settled from it' });
  }
});
export type TopUpRequestData = z.output<typeof topUpRequestDataSchema>;

/**
 * LOAN_PART_RELEASE (track C): the jewels to release and the engine's partReleaseRequirement at submit (MMGC 1.4 — the
 * principal left stays within 3a's eligibility of the kept jewels at today's approved rate; the payment clears the dues
 * ahead of principal first, 1.1).
 */
export const partReleaseRequestDataSchema = z.object({
  loanId: uuid,
  lotId: uuid,
  jewelIds: z.array(uuid).min(1, 'Choose at least one jewel'),
  keptJewelIds: z.array(uuid).min(1, 'Keep at least one jewel (releasing every jewel is closing the loan)'),
  rule: z.literal(PART_RELEASE_RULE),
  keptEligiblePaise: paiseString,
  principalReductionPaise: paiseString,
  /** The payment the release needs (0 when the kept gold already covers the principal). */
  requiredPaymentPaise: paiseString,
  split: z.object({ interestPaise: paiseString, penalPaise: paiseString, principalPaise: paiseString }).strict(),
  principalAfterPaise: paiseString,
  ltvAfterBps: z.number().int().min(0).nullable(),
  remainingNetMg: z.number().int().min(1),
  rateDate: isoDate,
  goldRateIds: z.array(uuid).min(1),
  asOf: isoDate,
}).strict().superRefine((d, ctx) => {
  const kept = new Set(d.keptJewelIds);
  if (d.jewelIds.some((j) => kept.has(j)) || new Set(d.jewelIds).size !== d.jewelIds.length) {
    ctx.addIssue({ code: 'custom', path: ['jewelIds'], message: 'A jewel is either released or kept, once' });
  }
});
export type PartReleaseRequestData = z.output<typeof partReleaseRequestDataSchema>;

/**
 * LOAN_RENEWAL (track B): the same lot re-valued under the chosen scheme; the engine's renewalRequirement at submit.
 * MMGC 1.5: interest and penal are paid first (one PAYMENT with exactly `split`), never capitalised; 1.6: a new loan
 * number linked to the old loan.
 */
export const renewalRequestDataSchema = z.object({
  loanId: uuid,
  lotId: uuid,
  concernId: uuid,
  schemeId: uuid,
  schemeVersion: z.number().int().min(1),
  schemeChoiceReason: z.string().trim().min(3).max(500).nullable(),
  /** servicing.renewal.oldLoanClosingRules at submit (TBC setting). */
  oldLoanClosingRules: z.enum(CLOSING_RULES),
  /**
   * servicing.renewal.renewalDayInterest at submit (money review M-3, 2 Dec; TBC setting, no default): copied into the
   * new loan's RENEWAL IN payload at completion, so what was approved is what is charged.
   */
  renewalDayInterest: z.enum(RENEWAL_DAY_INTEREST),
  interestToPayPaise: paiseString,
  penalToPayPaise: paiseString,
  principalReductionPaise: paiseString,
  requiredPaymentPaise: paiseString,
  /** The new loan's principal (carried by RENEWAL OUT / IN). */
  carriedPrincipalPaise: positivePaiseString,
  eligiblePaise: paiseString,
  ltvAfterBps: z.number().int().min(0).nullable(),
  rateDate: isoDate,
  goldRateIds: z.array(uuid).min(1),
  asOf: isoDate,
}).strict().superRefine((d, ctx) => {
  if (BigInt(d.interestToPayPaise) + BigInt(d.penalToPayPaise) + BigInt(d.principalReductionPaise) !== BigInt(d.requiredPaymentPaise)) {
    ctx.addIssue({ code: 'custom', path: ['requiredPaymentPaise'], message: 'The payment must be the interest, penal and principal to repay' });
  }
});
export type RenewalRequestData = z.output<typeof renewalRequestDataSchema>;

/** GOLD_PURCHASE (track D): the purchase row holds the figures; the request carries its id (amount = net payable). */
export const goldPurchaseRequestDataSchema = z.object({
  purchaseId: uuid,
  /** Final review m-D1: purchase.deductionAccounting as it was at submit — the payout posts from this, never the live setting. */
  deductionAccounting: z.enum(['PRICE_REDUCTION', 'FEE_INCOME']).optional(),
}).strict();
export type GoldPurchaseRequestData = z.output<typeof goldPurchaseRequestDataSchema>;

/** EMI_LOAN (track E): a non-gold loan (UNSECURED / BIKE / CAR) under an EMI scheme version (amount = principal). */
export const emiLoanRequestDataSchema = z.object({
  concernId: uuid,
  loanType: z.enum(['UNSECURED', 'BIKE', 'CAR']),
  schemeId: uuid,
  schemeVersion: z.number().int().min(1),
  amountPaise: positivePaiseString,
  tenureMonths: z.number().int().min(1).max(360),
  /** The scheme's method at submit (answer 1.8: REDUCING only) — shown on the approval. */
  method: z.enum(EMI_METHODS_3B),
  /** BIKE / CAR: the vehicle recorded with the request (vehicles.request_id); null for UNSECURED. */
  vehicleId: uuid.nullable(),
  checklist,
}).strict().refine((d) => (d.loanType === 'UNSECURED') === (d.vehicleId === null), { message: 'A bike or car loan needs its vehicle record', path: ['vehicleId'] });
export type EmiLoanRequestData = z.output<typeof emiLoanRequestDataSchema>;

/** PAYMENT_REVERSAL (track A): an approved reversal of a payment (REVERSAL event + ledger reverse of its postings). */
export const paymentReversalRequestDataSchema = z.object({ paymentId: uuid, loanId: uuid, reason }).strict();
export type PaymentReversalRequestData = z.output<typeof paymentReversalRequestDataSchema>;

/** PAYMENT_BACKDATE (track A): a payment dated before today (IST), posted when approved (amount = the payment). */
export const paymentBackdateRequestDataSchema = z.object({
  loanId: uuid,
  businessDate: isoDate,
  amountPaise: positivePaiseString,
  mode: z.enum(PAYMENT_MODES),
  reference: z.string().trim().regex(PAYMENT_REFERENCE_PATTERN).nullable(),
  proofDocumentId: uuid.nullable(),
  /** The split quoted for that date (re-quoted at posting; a difference sends it back). */
  quotedSplit: paymentSplitSchema,
  /** The excess quoted (amount − split), and what the customer chose for it (MMGC 1.2; null when there is none). */
  excessPaise: paiseString,
  excessChoice: z.enum(EXCESS_CHOICES).nullable(),
  reason,
}).strict().superRefine((d, ctx) => {
  if ((d.mode === 'CASH') !== (d.reference === null)) ctx.addIssue({ code: 'custom', path: ['reference'], message: 'A UPI or bank payment needs its reference' });
  const q = d.quotedSplit;
  if (BigInt(q.interestPaise) + BigInt(q.penalPaise) + BigInt(q.principalPaise) + BigInt(q.feesPaise) + BigInt(d.excessPaise) !== BigInt(d.amountPaise)) {
    ctx.addIssue({ code: 'custom', path: ['quotedSplit'], message: 'The split and the excess must add up to the amount' });
  }
  if ((d.excessPaise === '0') !== (d.excessChoice === null)) {
    ctx.addIssue({ code: 'custom', path: ['excessChoice'], message: 'Ask the customer what happens to the extra money (credit or refund) when there is some' });
  }
});
export type PaymentBackdateRequestData = z.output<typeof paymentBackdateRequestDataSchema>;

/** CREDIT_ADJUSTMENT (track A): customer credit (one concern) applied to a loan of the same concern (A-7: no cross-concern). */
export const creditAdjustmentRequestDataSchema = z.object({
  concernId: uuid,
  toLoanId: uuid,
  amountPaise: positivePaiseString,
  reason,
}).strict();
export type CreditAdjustmentRequestData = z.output<typeof creditAdjustmentRequestDataSchema>;

/** CREDIT_REFUND (track A): credit paid back by a two-person REFUND payout (A-8: own bank / UPI per decision Q5). */
export const creditRefundRequestDataSchema = z.object({
  concernId: uuid,
  amountPaise: positivePaiseString,
  /** The payment whose excess the customer chose to have refunded (answer 1.2: excessHandling REFUND), else null (a later refund of held credit). */
  paymentId: uuid.nullable(),
  mode: z.enum(PAYOUT_MODES),
  reason,
}).strict();
export type CreditRefundRequestData = z.output<typeof creditRefundRequestDataSchema>;

/**
 * IMPORTED_SCHEME_ASSIGN (track A; 3a money M-1): an MD assigns a scheme version and the opening anchor to an imported
 * loan; a second MD confirms (A-12 open: else the OH). Answer 5.1 settles the "import day in the sheet's interest"
 * question: it is included, so new interest starts the next day (no per-loan question any more).
 */
export const importedSchemeAssignRequestDataSchema = z.object({
  loanId: uuid,
  schemeId: uuid,
  schemeVersion: z.number().int().min(1),
  openingAnchor: z.enum(OPENING_ANCHORS),
  reason,
}).strict();
export type ImportedSchemeAssignRequestData = z.output<typeof importedSchemeAssignRequestDataSchema>;

/**
 * OPENING_CORRECTION (track A; spec §2.10, 3a money I-2; product owner 2 Dec 2026 — placeholder until MMGC answers, client
 * sheet Stage 3 Q46): an imported loan's opening balance was wrong. Raised by Accounts or an MD, approved by a different
 * MD; the completing service writes ONE ADJUSTMENT_OUT (UP: the sheet was too low) or ADJUSTMENT_IN (DOWN: too high)
 * with reason OPENING_CORRECTION, repeating `correctionInterest` (setting servicing.openingCorrection at submit — what
 * was approved is what is charged; the DB checks it, 0028). `principalPaise` corrects the principal (the engine computes
 * the interest on it since the import, I-3); `interestPaise` corrects only the sheet's own pending interest.
 */
export const OPENING_CORRECTION_DIRECTIONS = ['UP', 'DOWN'] as const;
export const openingCorrectionRequestDataSchema = z.object({
  loanId: uuid,
  direction: z.enum(OPENING_CORRECTION_DIRECTIONS, 'Choose whether the opening balance was too low (up) or too high (down)'),
  principalPaise: paiseString,
  interestPaise: paiseString,
  correctionInterest: z.enum(OPENING_CORRECTION_INTEREST_RULES),
  reason,
}).strict().refine((d) => d.principalPaise !== '0' || d.interestPaise !== '0', { message: 'A correction must change some money', path: ['principalPaise'] });
export type OpeningCorrectionRequestData = z.output<typeof openingCorrectionRequestDataSchema>;

/** requests.data schema per 3b type (GOLD_LOAN's is goldLoanRequestDataSchema). */
export const STAGE3B_REQUEST_DATA_SCHEMAS = {
  LOAN_TOPUP: topUpRequestDataSchema,
  LOAN_PART_RELEASE: partReleaseRequestDataSchema,
  LOAN_RENEWAL: renewalRequestDataSchema,
  GOLD_PURCHASE: goldPurchaseRequestDataSchema,
  EMI_LOAN: emiLoanRequestDataSchema,
  PAYMENT_REVERSAL: paymentReversalRequestDataSchema,
  PAYMENT_BACKDATE: paymentBackdateRequestDataSchema,
  CREDIT_ADJUSTMENT: creditAdjustmentRequestDataSchema,
  CREDIT_REFUND: creditRefundRequestDataSchema,
  IMPORTED_SCHEME_ASSIGN: importedSchemeAssignRequestDataSchema,
  OPENING_CORRECTION: openingCorrectionRequestDataSchema,
} as const satisfies Record<Exclude<RequestType, 'GOLD_LOAN' | TakeoverRequestType | 'WAIVER' | 'IPM_MEMBER_CHANGE' | 'PLEDGE' | 'PLEDGE_RELEASE' | 'PLEDGE_AMOUNT_CHANGE' | 'PLEDGE_PART_RELEASE' | 'INVESTMENT_IN' | 'INVESTOR_PAYOUT_RUN'>, z.ZodType>;
export type Stage3bRequestType = keyof typeof STAGE3B_REQUEST_DATA_SCHEMAS;

// ---------------------------------------------------------------------------------------------------------------------
// Placeholder chains (plan §2 "Request types + seeded chains"). Every CHECK / APPROVE step lists RAISER and
// APPRAISER_OF_RECORD (resolves to nobody without an appraisal); a payout is prepare → check, last.

const ohUpToLimit: ChainStep = {
  code: 'OH_APPROVAL', kind: 'APPROVE', permission: 'requests.approve.oh', assigneeRole: 'OH', slaKey: 'approvalOh',
  when: { field: 'amountPaise', op: 'LTE', setting: 'approval.limits.ohMaxPaise' }, differentFrom: [RAISER, APPRAISER_OF_RECORD],
};
const mdAboveLimit: ChainStep = {
  code: 'MD_APPROVAL', kind: 'APPROVE', permission: 'requests.approve.md', assigneeRole: 'MD', slaKey: 'approvalMd',
  when: { field: 'amountPaise', op: 'GT', setting: 'approval.limits.ohMaxPaise' }, differentFrom: [RAISER, APPRAISER_OF_RECORD],
};
const ohAlways: ChainStep = { ...ohUpToLimit, when: null };
const mdAlways: ChainStep = { ...mdAboveLimit, when: null };
const payout: ChainStep[] = [
  { code: 'PAYOUT_PREPARE', kind: 'PAYOUT_PREPARE', permission: 'payout.prepare', assigneeRole: 'ACCOUNTS', slaKey: 'payoutPrepare', when: null, differentFrom: [RAISER] },
  { code: 'PAYOUT_CHECK', kind: 'PAYOUT_CHECK', permission: 'payout.check', assigneeRole: 'ACCOUNTS', slaKey: 'payoutCheck', when: null, differentFrom: [RAISER, 'PAYOUT_PREPARE'] },
];
const chain = (steps: ChainStep[]): ChainDefinition => chainDefinitionSchema.parse({ schemaVersion: 1, steps });

/**
 * Seeded (request type, version 1) chains — placeholders:
 * LOAN_TOPUP OH ≤ limit / MD > limit → payout · LOAN_PART_RELEASE OH (C-1) · LOAN_RENEWAL OH ≤ / MD > (no payout: a
 * larger new principal is a separate top-up) · GOLD_PURCHASE MD (D-3: one MD) → payout · EMI_LOAN OH ≤ / MD > → payout ·
 * PAYMENT_REVERSAL MD (A-6) · PAYMENT_BACKDATE OH · CREDIT_ADJUSTMENT OH · CREDIT_REFUND OH → payout ·
 * IMPORTED_SCHEME_ASSIGN a second MD (A-12: raised by an MD, so RAISER excludes them) · OPENING_CORRECTION an MD other
 * than the raiser (2 Dec, product owner; awaiting MMGC — client sheet Stage 3 Q46).
 */
export const DEFAULT_STAGE3B_CHAINS: Record<Stage3bRequestType, ChainDefinition> = {
  LOAN_TOPUP: chain([ohUpToLimit, mdAboveLimit, ...payout]),
  LOAN_PART_RELEASE: chain([ohAlways]),
  LOAN_RENEWAL: chain([ohUpToLimit, mdAboveLimit]),
  GOLD_PURCHASE: chain([mdAlways, ...payout]),
  EMI_LOAN: chain([ohUpToLimit, mdAboveLimit, ...payout]),
  PAYMENT_REVERSAL: chain([mdAlways]),
  PAYMENT_BACKDATE: chain([ohAlways]),
  CREDIT_ADJUSTMENT: chain([ohAlways]),
  CREDIT_REFUND: chain([ohAlways, ...payout]),
  IMPORTED_SCHEME_ASSIGN: chain([{ ...mdAlways, code: 'MD_CONFIRM' }]),
  OPENING_CORRECTION: chain([mdAlways]),
};
export const DEFAULT_STAGE3B_CHAIN_VERSION = 1;
