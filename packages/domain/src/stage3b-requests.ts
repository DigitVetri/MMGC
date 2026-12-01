import { z } from 'zod';
import { isIsoDate } from './dates';
import { EMI_CALC_METHODS } from './emi-config';
import { OPENING_ANCHORS } from './interest';
import { PAYOUT_MODES } from './payout';
import { PAYMENT_MODES, PAYMENT_REFERENCE_PATTERN, paymentSplitSchema } from './servicing-payloads';
import {
  PART_RELEASE_INTEREST_CLEARING, RENEWAL_UNPAID_INTEREST_RULES, TOPUP_INTEREST_CLEARING, partReleaseSettingSchema,
} from './servicing-settings';
import { paiseString, positivePaiseString } from './validators';
import { APPRAISER_OF_RECORD, RAISER, chainDefinitionSchema, type ChainDefinition, type ChainStep, type RequestType } from './workflow';

/**
 * Stage 3b request types (plan §2): requests.data per type (validated by the workflow request-type registry on raise
 * and resubmit) and the placeholder approval chains seeded by migration 0023 (version 1 each; tested equal). The chains
 * are placeholders until MMGC's "MMGC Approvals" screenshots (as 3a); an MD edits them (workflow.manage).
 */

const uuid = z.uuid();
const isoDate = z.string().refine(isIsoDate, 'Enter a date as YYYY-MM-DD');
const reason = z.string().trim().min(3, 'Give a reason (at least 3 characters)').max(500, 'Keep the reason under 500 characters');
const goldRateIds = z.record(z.string().regex(/^\d{3}$/), uuid);
const checklist = z.array(
  z.object({ itemCode: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/), status: z.enum(['NOT_MARKED', 'WITH_US', 'WITH_CUSTOMER']), note: z.string().max(200).nullable() }).strict(),
);

/** Gold servicing types: at most one open (PENDING / RETURNED) per loan (DB partial UNIQUE requests_one_open_servicing_per_loan). */
export const SERVICING_REQUEST_TYPES = ['LOAN_TOPUP', 'LOAN_PART_RELEASE', 'LOAN_RENEWAL', 'GOLD_PURCHASE'] as const satisfies readonly RequestType[];

/** LOAN_TOPUP (track B): the amount is the top-up; interest due handled per servicing.interestClearing.topUp (snapshot). */
export const topUpRequestDataSchema = z.object({
  loanId: uuid,
  amountPaise: positivePaiseString,
  /** 3a eligibility of the lot at the latest approved rate − outstanding (per the clearing rule), at submit. */
  eligiblePaise: paiseString,
  interestDuePaise: paiseString,
  interestClearing: z.enum(TOPUP_INTEREST_CLEARING),
  /** What the customer receives: amount − interest taken from it (DEDUCT_FROM_TOPUP), else amount. */
  netPayoutPaise: positivePaiseString,
  /** LTV after the top-up against the re-valued gold, bps (policies read it). */
  ltvAfterBps: z.number().int().min(0),
  rateDate: isoDate,
  goldRateIds,
  asOf: isoDate,
}).strict();
export type TopUpRequestData = z.output<typeof topUpRequestDataSchema>;

/** LOAN_PART_RELEASE (track C): the jewels to release and the payment the rule requires (snapshot of the rule). */
export const partReleaseRequestDataSchema = z.object({
  loanId: uuid,
  lotId: uuid,
  jewelIds: z.array(uuid).min(1, 'Choose at least one jewel'),
  rule: partReleaseSettingSchema,
  interestClearing: z.enum(PART_RELEASE_INTEREST_CLEARING),
  /** Principal the customer must pay for the release. */
  principalRequiredPaise: paiseString,
  /** Interest (and penal) added to the payment per the clearing rule. */
  interestRequiredPaise: paiseString,
  requiredPaymentPaise: paiseString,
  remainingNetMg: z.number().int().min(1),
  remainingValuePaise: positivePaiseString,
  rateDate: isoDate,
  goldRateIds,
  asOf: isoDate,
}).strict();
export type PartReleaseRequestData = z.output<typeof partReleaseRequestDataSchema>;

/** LOAN_RENEWAL (track B): same lot re-valued, new loan under the chosen scheme; unpaid interest per setting (1.5: MUST_PAY). */
export const renewalRequestDataSchema = z.object({
  loanId: uuid,
  lotId: uuid,
  concernId: uuid,
  schemeId: uuid,
  schemeVersion: z.number().int().min(1),
  schemeChoiceReason: z.string().trim().min(3).max(500).nullable(),
  newPrincipalPaise: positivePaiseString,
  unpaidInterestPaise: paiseString,
  unpaidInterest: z.enum(RENEWAL_UNPAID_INTEREST_RULES),
  eligiblePaise: paiseString,
  ltvBps: z.number().int().min(0),
  rateDate: isoDate,
  goldRateIds,
  asOf: isoDate,
}).strict();
export type RenewalRequestData = z.output<typeof renewalRequestDataSchema>;

/** GOLD_PURCHASE (track D): the purchase row holds the figures; the request carries its id (amount = net payable). */
export const goldPurchaseRequestDataSchema = z.object({ purchaseId: uuid }).strict();
export type GoldPurchaseRequestData = z.output<typeof goldPurchaseRequestDataSchema>;

/** EMI_LOAN (track E): a non-gold loan (UNSECURED / BIKE / CAR) under an EMI scheme version (amount = principal). */
export const emiLoanRequestDataSchema = z.object({
  concernId: uuid,
  loanType: z.enum(['UNSECURED', 'BIKE', 'CAR']),
  schemeId: uuid,
  schemeVersion: z.number().int().min(1),
  amountPaise: positivePaiseString,
  tenureMonths: z.number().int().min(1).max(360),
  /** The scheme's method at submit (answer 1.8: MMGC uses REDUCING) — shown on the approval. */
  method: z.enum(EMI_CALC_METHODS),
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
  reason,
}).strict().refine((d) => (d.mode === 'CASH') === (d.reference === null), { message: 'A UPI or bank payment needs its reference', path: ['reference'] });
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
  /** The payment whose excess the customer chose to have refunded (answer 1.2), else null (a later refund of credit). */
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
} as const satisfies Record<Exclude<RequestType, 'GOLD_LOAN'>, z.ZodType>;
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
 * IMPORTED_SCHEME_ASSIGN a second MD (A-12: raised by an MD, so RAISER excludes them).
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
};
export const DEFAULT_STAGE3B_CHAIN_VERSION = 1;
