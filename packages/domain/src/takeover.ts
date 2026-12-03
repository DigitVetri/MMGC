// Stage 5 contracts (shared — controller only). Takeovers & takeover funding: enums, the status graph, the settings
// shapes, every service's input schema and the pure money / time rules (plan §3.2). Pure: no database. Money bigint
// paise; weights integer mg; rates bps; business dates IST 'YYYY-MM-DD'. Each function has hand-computed examples in
// takeover.test.ts (arithmetic in comments).
import { z } from 'zod';
import { valueGold, type ApprovedGoldRate, type GoldValuation } from './appraisal';
import { isIsoDate } from './dates';
import { MAX_WEIGHT_MG } from './grams-strict';
import { divHalfUp } from './money';
import { ROLES, type Role } from './org';
import { paiseString, positivePaiseString } from './validators';
import { APPRAISER_OF_RECORD, RAISER, chainDefinitionSchema, type ChainDefinition, type ChainStep } from './workflow';

// ---------------------------------------------------------------- enums (Postgres enums only grow at the end)

/** lenders.kind (SL 5#1). */
export const LENDER_KINDS = ['BANK', 'NBFC', 'PAWN_BROKER', 'PRIVATE_MONEYLENDER', 'OTHER'] as const;
export type LenderKind = (typeof LENDER_KINDS)[number];
/** NEW_UNCHECKED (added by staff) → ACTIVE (an OH / MD approved — not the adder) · INACTIVE. */
export const LENDER_STATUSES = ['NEW_UNCHECKED', 'ACTIVE', 'INACTIVE'] as const;
export type LenderStatus = (typeof LENDER_STATUSES)[number];
/** A lender's payment account: a bank account (IFSC + encrypted number) or a UPI id. No cheque, no DD (PO 2 Dec). */
export const LENDER_ACCOUNT_KINDS = ['BANK', 'UPI'] as const;
export type LenderAccountKind = (typeof LENDER_ACCOUNT_KINDS)[number];

/**
 * takeovers.status — forward only (TAKEOVER_STATUS_GRAPH; DB trigger repeats it). DRAFT (lines and receipts) →
 * SUBMITTED (settings snapshot copied, request raised) → APPROVED → PAYING (some lines paid) → PAID (every approved line
 * paid) → COLLECTED (runner's COLLECTION created the lot) → REAPPRAISED → CONVERTING (some conversions done) → CLOSED
 * (money at risk closed with the gold secured). CANCELLED before any payment; BACKED_OUT (customer backed out after
 * payment, gold held); IN_RECOVERY (approved loss — money at risk stays open, never closed by the loss).
 */
export const TAKEOVER_STATUSES = [
  'DRAFT', 'SUBMITTED', 'APPROVED', 'PAYING', 'PAID', 'COLLECTED', 'REAPPRAISED', 'CONVERTING', 'CLOSED', 'CANCELLED', 'BACKED_OUT', 'IN_RECOVERY',
] as const;
export type TakeoverStatus = (typeof TAKEOVER_STATUSES)[number];
/** Statuses after which nothing happens to the case (the one-open-per-customer index ignores them). */
export const TAKEOVER_TERMINAL_STATUSES = ['CLOSED', 'CANCELLED'] as const satisfies readonly TakeoverStatus[];
/** What the takeover is expected to become (DV 5.028) and the kind of each conversion. */
export const TAKEOVER_OUTCOMES = ['LOAN', 'SALE', 'FUNDING'] as const;
export type TakeoverOutcome = (typeof TAKEOVER_OUTCOMES)[number];
/**
 * takeover_conversions.kind: LOAN (3a booking), SALE (3b purchase), FUNDING (takeover funding) — and CUSTOMER_REPAID
 * (a back-out where the customer repays the amount paid + interest + charges and takes the gold back, SL 5#20).
 */
export const TAKEOVER_CONVERSION_KINDS = ['LOAN', 'SALE', 'FUNDING', 'CUSTOMER_REPAID'] as const;
export type TakeoverConversionKind = (typeof TAKEOVER_CONVERSION_KINDS)[number];
/** takeover_receipts.source: typed by staff, or read by the AI and then confirmed by a person (PDF §15). */
export const TAKEOVER_RECEIPT_SOURCES = ['MANUAL', 'AI'] as const;
export type TakeoverReceiptSource = (typeof TAKEOVER_RECEIPT_SOURCES)[number];

export const MONEY_AT_RISK_KINDS = ['TAKEOVER', 'FUNDED_TAKEOVER'] as const;
export type MoneyAtRiskKind = (typeof MONEY_AT_RISK_KINDS)[number];
/** OPEN → IN_RECOVERY (approved loss) / CLOSED (gold secured); IN_RECOVERY → CLOSED. */
export const MONEY_AT_RISK_STATUSES = ['OPEN', 'IN_RECOVERY', 'CLOSED'] as const;
export type MoneyAtRiskStatus = (typeof MONEY_AT_RISK_STATUSES)[number];
export const MONEY_AT_RISK_EVENT_KINDS = ['OPENED', 'AMOUNT_ADDED', 'ESCALATED', 'PART_CONVERTED', 'LOSS_APPROVED', 'CLOSED'] as const;
export type MoneyAtRiskEventKind = (typeof MONEY_AT_RISK_EVENT_KINDS)[number];

/** takeover_fundings.status — forward only. */
export const TAKEOVER_FUNDING_STATUSES = ['AWAITING', 'PART_REPAID', 'REPAID', 'LATE', 'CONVERTED_TO_LOAN', 'IN_RECOVERY'] as const;
export type TakeoverFundingStatus = (typeof TAKEOVER_FUNDING_STATUSES)[number];
/** How the new lender repays MMGC (into MMGC's bank, DV 5.164). No cheque, no DD. */
export const FUNDING_REPAYMENT_MODES = ['BANK', 'UPI'] as const;
export type FundingRepaymentMode = (typeof FUNDING_REPAYMENT_MODES)[number];
/** Takeovers already running at go-live (S5-Q4): recorded by Accounts, confirmed by the OH. */
export const TAKEOVER_OPENING_STATUSES = ['PENDING_CONFIRMATION', 'CONFIRMED', 'REJECTED'] as const;
export type TakeoverOpeningStatus = (typeof TAKEOVER_OPENING_STATUSES)[number];

/** Takeover references TKO000001 (counter `takeover.ref`). */
export const TAKEOVER_REF_COUNTER = 'takeover.ref';
export const TAKEOVER_REF_PATTERN = /^TKO[0-9]{6,}$/;
export function formatTakeoverRef(n: number): string {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('A takeover number must be a positive whole number');
  return `TKO${String(n).padStart(6, '0')}`;
}

/** The 3a workflow request types Stage 5 adds (rows in request_types; completion SERVICE — approval only). */
export const TAKEOVER_REQUEST_TYPES = ['TAKEOVER', 'TAKEOVER_FUNDING', 'TAKEOVER_EXCEPTION', 'TAKEOVER_LOSS', 'TAKEOVER_PAYMENT_CORRECTION'] as const;
export type TakeoverRequestType = (typeof TAKEOVER_REQUEST_TYPES)[number];

// ---------------------------------------------------------------- the status graph

/**
 * Allowed moves (the DB trigger takeovers_guard repeats this table — tested equal). SUBMITTED → DRAFT is the approver
 * sending the case back (request RETURNED, DV 5.075); the snapshot is copied again at the next submit.
 */
export const TAKEOVER_STATUS_GRAPH: Record<TakeoverStatus, readonly TakeoverStatus[]> = {
  DRAFT: ['SUBMITTED', 'CANCELLED'],
  SUBMITTED: ['DRAFT', 'APPROVED', 'CANCELLED'],
  APPROVED: ['PAYING', 'PAID', 'CANCELLED'],
  PAYING: ['PAID', 'BACKED_OUT', 'IN_RECOVERY'],
  PAID: ['COLLECTED', 'BACKED_OUT', 'IN_RECOVERY'],
  COLLECTED: ['REAPPRAISED', 'CONVERTING', 'BACKED_OUT', 'IN_RECOVERY'],
  REAPPRAISED: ['CONVERTING', 'CLOSED', 'BACKED_OUT', 'IN_RECOVERY'],
  CONVERTING: ['CLOSED', 'IN_RECOVERY'],
  BACKED_OUT: ['CLOSED', 'IN_RECOVERY'],
  IN_RECOVERY: ['CLOSED'],
  CLOSED: [],
  CANCELLED: [],
};
export function canMove(from: TakeoverStatus, to: TakeoverStatus): boolean {
  return TAKEOVER_STATUS_GRAPH[from].includes(to);
}
/** Funding status graph (forward only; DB trigger repeats it). */
export const TAKEOVER_FUNDING_STATUS_GRAPH: Record<TakeoverFundingStatus, readonly TakeoverFundingStatus[]> = {
  AWAITING: ['PART_REPAID', 'REPAID', 'LATE', 'CONVERTED_TO_LOAN', 'IN_RECOVERY'],
  PART_REPAID: ['REPAID', 'LATE', 'CONVERTED_TO_LOAN', 'IN_RECOVERY'],
  LATE: ['PART_REPAID', 'REPAID', 'CONVERTED_TO_LOAN', 'IN_RECOVERY'],
  REPAID: [],
  CONVERTED_TO_LOAN: [],
  IN_RECOVERY: ['REPAID'],
};

// ---------------------------------------------------------------- settings shapes (spec §7; registry in @mmgc/platform)

const paise = paiseString;
const positivePaise = positivePaiseString;
const bps = (max = 10_000) => z.number().int().min(0).max(max);
const positiveBps = (max = 10_000) => z.number().int().min(1).max(max);
const hours = z.number().int().min(1).max(24 * 90);
const days = z.number().int().min(1).max(3650);
const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Time like 14:00');
/** A money limit chosen explicitly: no limit, or at most this amount (SL 5#4 — "no limit" is a choice, never a default). */
export const moneyLimitSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('NO_LIMIT') }),
  z.object({ kind: z.literal('MAX'), paise: positivePaise }),
]);
export type MoneyLimit = z.infer<typeof moneyLimitSchema>;

/** SL 5#1. PRIVATE_MONEYLENDER may need an MD's approval per lender (instead of an OH's). */
export const takeoverLenderTypesSettingSchema = z.object({
  allowed: z.array(z.enum(LENDER_KINDS)).min(1, 'Choose at least one kind of lender')
    .refine((l) => new Set(l).size === l.length, { message: 'Each kind once' }),
  privateMoneylenderNeedsMd: z.boolean(),
});
/** SL 5#2. */
export const takeoverEligibilitySettingSchema = z.object({
  who: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('ANY_KYC_COMPLETE') }),
    z.object({ kind: z.literal('EXISTING_ONLY') }),
    z.object({ kind: z.literal('NEW_UP_TO'), maxPaise: positivePaise }),
  ]),
  overdueWithMmgc: z.enum(['NOT_ALLOWED', 'MD_APPROVAL']),
  loanInRelativeName: z.enum(['ALLOWED_WITH_KYC_AND_SIGNATURE', 'NOT_ALLOWED']),
});
/** SL 5#3: OH up to, one MD up to, above both MDs; funded takeovers SAME or their own limits; payment correction. */
const limitPair = z.object({ ohMaxPaise: positivePaise, oneMdMaxPaise: positivePaise })
  .refine((v) => BigInt(v.oneMdMaxPaise) >= BigInt(v.ohMaxPaise), { message: 'One MD\'s limit must be at least the OH\'s', path: ['oneMdMaxPaise'] });
export const takeoverApprovalLimitsSettingSchema = z.object({
  takeover: limitPair,
  funded: z.discriminatedUnion('kind', [z.object({ kind: z.literal('SAME') }), z.object({ kind: z.literal('OWN'), limits: limitPair })]),
  /** Accounts Head + OH up to this; an MD above (SL 5#3, payment correction). */
  paymentCorrection: z.object({ accountsHeadAndOhMaxPaise: positivePaise }),
});
/** SL 5#4 (each limit chosen explicitly). */
export const takeoverMoneyLimitsSettingSchema = z.object({
  perCaseMin: moneyLimitSchema,
  perCaseMax: moneyLimitSchema,
  perCustomerOpen: moneyLimitSchema,
  allOpen: moneyLimitSchema,
  allFunded: moneyLimitSchema,
  perNewLender: moneyLimitSchema,
  /** Money MMGC keeps aside and never uses for takeovers (Stage 7 enforces against balances; Stage 5 shows it). */
  reserveNeverUsedPaise: paise,
});
/** SL 5#7. */
export const takeoverBranchCashSettingSchema = z.enum(['NOT_USED', 'ALLOWED']);
/** SL 5#8. */
export const takeoverLoanTermsSettingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('NORMAL_SCHEMES') }),
  z.object({ kind: z.literal('TAKEOVER_SCHEMES_ONLY'), schemeIds: z.array(z.uuid()).min(1, 'Choose at least one scheme') }),
  z.object({ kind: z.literal('LTV_CAP'), ltvCapBps: positiveBps(20_000) }),
]);
/** SL 5#9 — percentages in bps (95 % = 9500). */
export const takeoverEstimateSettingSchema = z.object({
  countPercentBps: positiveBps(),
  stoneDeductionBps: bps(9_999),
  purityBasis: z.enum(['LOWEST_ON_RATE_LIST', 'PURITY_916']),
  minCoverBps: positiveBps(100_000),
});
export type TakeoverEstimateSetting = z.infer<typeof takeoverEstimateSettingSchema>;
/** SL 5#10. */
export const takeoverShortfallSettingSchema = z.object({
  gap: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('CUSTOMER_PAYS_BEFORE_PAYMENT') }),
    z.object({ kind: z.literal('CUSTOMER_PAYS_WITHIN_DAYS'), days }),
    z.object({ kind: z.literal('MD_EXCEPTION') }),
    z.object({ kind: z.literal('REFUSE_OR_SALE') }),
  ]),
  extraCash: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('AFTER_REAPPRAISAL_ONLY') }),
    z.object({ kind: z.literal('SAME_DAY_UP_TO_PERCENT'), percentBps: positiveBps() }),
  ]),
});
/** SL 5#11 (GST: S8-Q5, the CA). */
export const takeoverFeeSettingSchema = z.object({
  fee: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('NONE') }),
    z.object({ kind: z.literal('FIXED'), paise: positivePaise }),
    z.object({ kind: z.literal('PERCENT'), bps: positiveBps(), minimumPaise: paise }),
  ]),
  gstBps: bps(),
  takenFrom: z.enum(['NEW_LOAN_PAYOUT', 'PAID_SEPARATELY']),
  refundIfCancelledBeforePayment: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('FULL') }),
    z.object({ kind: z.literal('NONE') }),
    z.object({ kind: z.literal('LESS'), paise: positivePaise }),
  ]),
});
export type TakeoverFeeSetting = z.infer<typeof takeoverFeeSettingSchema>;
/** SL 5#12 — how the days between paying the lender and booking the loan are charged. */
export const takeoverGapDaysRuleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('LOAN_DATED_FROM_PAYMENT_DAY') }),
  z.object({ kind: z.literal('NONE') }),
  z.object({ kind: z.literal('SEPARATE_MONTHLY_RATE'), bpsPerMonth: positiveBps(1_000) }),
]);
export type TakeoverGapDaysRule = z.infer<typeof takeoverGapDaysRuleSchema>;
export const takeoverGapDaysInterestSettingSchema = z.object({ rule: takeoverGapDaysRuleSchema, sameOnSale: z.boolean() });
/** SL 5#13. */
export const takeoverLenderChargesSettingSchema = z.object({
  bearer: z.enum(['CUSTOMER_ADDED', 'CUSTOMER_PAYS_SEPARATELY', 'MMGC_ABSORBS']),
  bufferPaise: paise,
});
/** SL 5#14 — the lower of the two applies (decided overnight, spec §15 item 6). */
export const takeoverOverpayToleranceSettingSchema = z.object({
  maxPaise: paise,
  maxBps: bps(),
  lenderRefund: z.enum(['REDUCES_CUSTOMER_AMOUNT', 'PAID_TO_CUSTOMER']),
});
/** SL 5#15 — no cheque, no DD (PO); CASH needs its cap (never above cash.limits — service). */
export const takeoverPaymentModesSettingSchema = z.object({
  modes: z.array(z.enum(['BANK', 'UPI', 'CASH'])).min(1, 'Choose at least one way to pay').refine((l) => new Set(l).size === l.length, { message: 'Each mode once' }),
  cashMaxPaise: positivePaise.nullable(),
}).refine((v) => v.modes.includes('CASH') === (v.cashMaxPaise !== null), { message: 'Set the cash cap exactly when cash is allowed', path: ['cashMaxPaise'] });
/** SL 5#16. */
export const takeoverCollectionSettingSchema = z.object({
  collectorRoles: z.array(z.enum(ROLES)).min(1, 'Choose who may collect gold from a lender'),
  namedStaffIds: z.array(z.uuid()),
  customerGoesAlong: z.enum(['WHEN_LENDER_REQUIRES', 'ALWAYS']),
});
/** SL 5#17. */
export const takeoverTransitSafetySettingSchema = z.object({ twoStaffAbovePaise: positivePaise, runnerCashMaxPaise: paise });
/** SL 5#18 — the collection compares with the receipt gross at the lower of mg and % (bps of the reference). */
export const takeoverCollectionToleranceSettingSchema = z.object({
  mg: z.number().int().min(0).max(100_000),
  bps: bps(),
  portableScaleAtLender: z.boolean(),
  ohMayAcceptUpToPaise: paise,
});
export type TakeoverCollectionToleranceSetting = z.infer<typeof takeoverCollectionToleranceSettingSchema>;
/** SL 5#19 (replaces sla.hours.takeoverOpen). Each step after the one before. */
export const takeoverEscalationSettingSchema = z.object({
  completeWithinHours: hours,
  ownerAfterHours: hours,
  departmentHeadAfterHours: hours,
  ohAfterHours: hours,
  mdsAfterHours: hours,
}).refine((v) => v.ownerAfterHours < v.departmentHeadAfterHours && v.departmentHeadAfterHours < v.ohAfterHours && v.ohAfterHours < v.mdsAfterHours, {
  message: 'Each step must come after the one before (owner, department head, OH, MDs)',
});
export type TakeoverEscalationSetting = z.infer<typeof takeoverEscalationSettingSchema>;
/** SL 5#20, S5-Q1. */
export const takeoverBackOutSettingSchema = z.object({
  interestBpsPerMonth: bps(1_000),
  charges: z.discriminatedUnion('kind', [z.object({ kind: z.literal('NONE') }), z.object({ kind: z.literal('FIXED'), paise: positivePaise })]),
  unpaid: z.discriminatedUnion('kind', [z.object({ kind: z.literal('SALE_AFTER_DAYS'), days }), z.object({ kind: z.literal('COURT_ORDER_ONLY') })]),
  lenderReturnsMoney: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('NOTHING') }),
    z.object({ kind: z.literal('INTEREST_FOR_DAYS'), bpsPerMonth: positiveBps(1_000) }),
    z.object({ kind: z.literal('FIXED'), paise: positivePaise }),
  ]),
});
/** SL 5#21. */
export const takeoverLossApprovalSettingSchema = z.enum(['ONE_MD', 'BOTH_MDS']);
/** SL 5#24. */
export const takeoverAiReadReceiptsSettingSchema = z.boolean();
/** SL 5#31, S5-Q5 (staff incentives are Stage 9; the partner's figure is computed, paid in Stage 8 / 9). */
export const takeoverReferralCommissionSettingSchema = z.object({
  partners: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('NONE') }),
    z.object({ kind: z.literal('FIXED'), paise: positivePaise }),
    z.object({ kind: z.literal('PERCENT'), bps: positiveBps() }),
  ]),
});
/** S5-Q3 (decided overnight: off until the lawyer confirms). */
export const takeoverFundingEnabledSettingSchema = z.boolean();
/** SL 5#26. */
export const takeoverFundingChargeSettingSchema = z.object({
  charge: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('NONE') }),
    z.object({ kind: z.literal('FIXED'), paise: positivePaise }),
    z.object({ kind: z.literal('PERCENT'), bps: positiveBps() }),
    z.object({ kind: z.literal('MONTHLY_INTEREST'), bpsPerMonth: positiveBps(1_000) }),
  ]),
  gstBps: bps(),
});
export type TakeoverFundingChargeSetting = z.infer<typeof takeoverFundingChargeSettingSchema>;
/** PO (v6 stage5 Q5): who pays the funding charge. */
export const takeoverFundingChargePayerSettingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('CUSTOMER') }),
  z.object({ kind: z.literal('NEW_LENDER') }),
  z.object({ kind: z.literal('SHARED'), customerShareBps: positiveBps(9_999) }),
  z.object({ kind: z.literal('NONE') }),
]);
export type TakeoverFundingChargePayer = z.infer<typeof takeoverFundingChargePayerSettingSchema>;
/** SL 5#27. */
export const takeoverFundingCommitmentSettingSchema = z.object({
  required: z.discriminatedUnion('kind', [z.object({ kind: z.literal('ALWAYS') }), z.object({ kind: z.literal('ABOVE'), paise: positivePaise })]),
  handOver: z.enum(['AFTER_PAYMENT_IN_BANK', 'AGAINST_TRANSFER_PROOF']),
});
/** SL 5#28. */
export const takeoverFundingLateHandlingSettingSchema = z.object({
  afterDaysLate: days,
  action: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('CONVERT_TO_GOLD_LOAN') }),
    z.object({ kind: z.literal('CUSTOMER_REPAYS_WITHIN_DAYS'), days }),
    z.object({ kind: z.literal('MD_DECIDES') }),
  ]),
  excessRefundWithinDays: days,
});

/** DigitalVetri defaults (seeded, editable — not money): DV ids in the comments. */
export const takeoverOperationsSettingSchema = z.object({
  /** DV 5.072: an approval lapses if no lender is paid within this many days. */
  approvalValidityDays: days,
  /** DV 5.083: no lender payment after this time (IST). */
  paymentCutoff: hhmm,
  /** DV 5.084: Accounts confirm with the lender that the money arrived before the runner sets out. */
  lenderConfirmationBeforeRunner: z.boolean(),
  /** DV 5.139: a payment / collection may be dated up to this many days back, with the OH's approval. */
  backdateMaxDays: z.number().int().min(0).max(7),
  /** DV 5.116: re-appraise within this many working hours of the gold reaching MMGC. */
  reappraisalWithinWorkingHours: hours,
  /** DV 5.117: a different appraiser from the estimate, where staffing allows. */
  differentAppraiserWherePossible: z.boolean(),
  /** DV 5.109: once at the MDs, the alert repeats every this many hours. */
  mdRepeatHours: hours,
  /** DV 5.110: the watch counts every hour of every day (true) — working hours only is not built. */
  everyHourEveryDay: z.literal(true),
  /** DV 5.100: lender delay after payment — MDs after hours, lawyer's letter after days. */
  lenderDelay: z.object({ mdsAfterHours: hours, lawyerLetterAfterDays: days }),
  /** DV 5.113: the age groups of the tile — under a, a–b, b–c, over c (hours). */
  ageGroupHours: z.tuple([hours, hours, hours]).refine(([a, b, c]) => a < b && b < c, { message: 'Each group must be longer than the one before' }),
});
export type TakeoverOperationsSetting = z.infer<typeof takeoverOperationsSettingSchema>;
const listEntry = z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/), label: z.string().trim().min(1).max(80), needsNote: z.boolean() });
const listOf = z.array(listEntry).min(1).refine((l) => new Set(l.map((e) => e.code)).size === l.length, { message: 'Each code once' });
/** DV 5.141–5.143: switch reasons, drop reasons, extra fields recorded on every takeover. */
export const takeoverListsSettingSchema = z.object({
  switchReasons: listOf,
  dropReasons: listOf,
  extraFields: z.array(z.enum(['SWITCH_REASON', 'LENDER_LOAN_PER_GRAM'])),
});
/** DV 5.159–5.161: funding repayment late — OH after h, MDs after h, repeat every h. */
export const takeoverFundingAlertsSettingSchema = z.object({ ohAfterHoursLate: hours, mdsAfterHoursLate: hours, repeatEveryHours: hours })
  .refine((v) => v.ohAfterHoursLate < v.mdsAfterHoursLate, { message: 'The MDs are told after the OH' });

/** The seeded DigitalVetri defaults (cited ids). */
export const TAKEOVER_OPERATIONS_DV: TakeoverOperationsSetting = {
  approvalValidityDays: 1, // DV 5.072
  paymentCutoff: '14:00', // DV 5.083
  lenderConfirmationBeforeRunner: true, // DV 5.084
  backdateMaxDays: 1, // DV 5.139
  reappraisalWithinWorkingHours: 4, // DV 5.116
  differentAppraiserWherePossible: true, // DV 5.117
  mdRepeatHours: 6, // DV 5.109
  everyHourEveryDay: true, // DV 5.110
  lenderDelay: { mdsAfterHours: 4, lawyerLetterAfterDays: 3 }, // DV 5.100
  ageGroupHours: [6, 24, 72], // DV 5.113: under 6 h / 6–24 h / 1–3 days / over 3 days
};
export const TAKEOVER_LISTS_DV: z.infer<typeof takeoverListsSettingSchema> = {
  // DV 5.142
  switchReasons: [
    { code: 'LOWER_INTEREST', label: 'Lower interest', needsNote: false },
    { code: 'MORE_PER_GRAM', label: 'More money per gram', needsNote: false },
    { code: 'AUCTION_THREAT', label: 'Lender threatening auction', needsNote: false },
    { code: 'BETTER_SERVICE', label: 'Better service', needsNote: false },
    { code: 'OTHER', label: 'Other', needsNote: true },
  ],
  // DV 5.143
  dropReasons: [
    { code: 'CUSTOMER_BACKED_OUT', label: 'Customer backed out', needsNote: false },
    { code: 'LENDER_REFUSED', label: 'Lender refused', needsNote: false },
    { code: 'GOLD_VALUE_TOO_LOW', label: 'Gold value too low', needsNote: false },
    { code: 'KYC_NOT_COMPLETED', label: 'KYC not completed', needsNote: false },
    { code: 'OTHER', label: 'Other', needsNote: true },
  ],
  // DV 5.141
  extraFields: ['SWITCH_REASON', 'LENDER_LOAN_PER_GRAM'],
};
export const TAKEOVER_FUNDING_ALERTS_DV = { ohAfterHoursLate: 4, mdsAfterHoursLate: 24, repeatEveryHours: 6 }; // DV 5.159, 5.160, 5.161

/**
 * The settings that change a running case's money, copied into takeovers.settings_snapshot at submit (plan §0): a later
 * change by an MD never changes a submitted case. Services read these from the snapshot, never from live settings.
 */
export const takeoverSettingsSnapshotSchema = z.object({
  estimate: takeoverEstimateSettingSchema,
  fee: takeoverFeeSettingSchema,
  gapDaysInterest: takeoverGapDaysInterestSettingSchema,
  lenderCharges: takeoverLenderChargesSettingSchema,
  overpayTolerance: takeoverOverpayToleranceSettingSchema,
  backOut: takeoverBackOutSettingSchema,
  shortfall: takeoverShortfallSettingSchema,
  loanTerms: takeoverLoanTermsSettingSchema,
  /** Funded takeovers only (null otherwise). */
  funding: z.object({
    charge: takeoverFundingChargeSettingSchema,
    chargePayer: takeoverFundingChargePayerSettingSchema,
    commitment: takeoverFundingCommitmentSettingSchema,
    lateHandling: takeoverFundingLateHandlingSettingSchema,
  }).nullable(),
  /** When it was copied (ISO timestamp) — for the explain view. */
  copiedAt: z.string().min(1),
});
export type TakeoverSettingsSnapshot = z.infer<typeof takeoverSettingsSnapshotSchema>;

// ---------------------------------------------------------------- service input schemas (track A–E services parse with these)

const uuid = z.uuid();
const trimmed = (max: number) => z.string().trim().min(1).max(max);
const note = z.string().trim().min(3, 'Write a short reason (3 characters or more)').max(500);
const isoDate = z.string().refine(isIsoDate, 'Date like 2026-12-03');
const mg = z.number().int().min(1).max(MAX_WEIGHT_MG);
const ifsc = z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC like SBIN0001234');

// A — lenders, accounts, raise, receipts, estimate, enquiries
export const addLenderInputSchema = z.object({
  kind: z.enum(LENDER_KINDS), name: trimmed(120), branchName: z.string().trim().max(120).nullable(), town: z.string().trim().max(80).nullable(),
  contactPhone: z.string().trim().max(20).nullable(), isSource: z.boolean(), isNewLender: z.boolean(), usualReleaseHours: z.number().int().min(0).max(720).nullable(),
}).refine((v) => v.isSource || v.isNewLender, { message: 'A lender is a lender customers come from, a new lender, or both' });
export const approveLenderInputSchema = z.object({ lenderId: uuid, version: z.number().int().min(1) });
export const updateLenderInputSchema = z.object({
  lenderId: uuid, version: z.number().int().min(1), contactPhone: z.string().trim().max(20).nullable().optional(),
  usualReleaseHours: z.number().int().min(0).max(720).nullable().optional(), isSource: z.boolean().optional(), isNewLender: z.boolean().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
});
export const setLenderWarningInputSchema = z.object({ lenderId: uuid, version: z.number().int().min(1), doNotTakeOver: z.boolean(), reason: z.string().trim().max(500).nullable() })
  .refine((v) => !v.doNotTakeOver || (v.reason ?? '').length >= 3, { message: 'Say why customers of this lender should not be taken over', path: ['reason'] });
export const recordLenderAccountInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('BANK'), lenderId: uuid, holderName: trimmed(120), ifsc, accountNumber: z.string().trim().regex(/^[0-9]{6,20}$/, 'Account number: 6 to 20 digits'), bankName: trimmed(80), proofFileKey: z.string().min(1) }),
  z.object({ kind: z.literal('UPI'), lenderId: uuid, holderName: trimmed(120), upiId: z.string().trim().min(5).max(128), proofFileKey: z.string().min(1) }),
]);
export const verifyLenderAccountInputSchema = z.object({ accountId: uuid });
export const retireLenderAccountInputSchema = z.object({ accountId: uuid, reason: note });
export const startTakeoverInputSchema = z.object({
  customerId: uuid, branchId: uuid, concernId: uuid, expectedOutcome: z.enum(TAKEOVER_OUTCOMES), referralPartnerId: uuid.nullable(),
  switchReasonCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/).nullable(), switchReasonNote: z.string().trim().max(500).nullable(),
});
export const addLenderLoanInputSchema = z.object({
  takeoverId: uuid, lenderId: uuid, lenderLoanNo: trimmed(40).nullable(), loanDate: isoDate.nullable(), rateBpsPerMonth: z.number().int().min(0).max(1_000).nullable(),
  grossMg: mg.nullable(), netMg: mg.nullable(), itemCount: z.number().int().min(1).max(500).nullable(), closingPaise: positivePaise.nullable(),
  lenderChargesPaise: paise, jewels: z.array(z.object({ description: trimmed(120), itemCount: z.number().int().min(1).max(500), grossMg: mg.nullable() })).max(200),
});
/** The AI's suggestion for one receipt (fields + 0–1 confidences); nothing is saved until a person confirms. */
export const lenderReceiptAiFieldsSchema = z.object({
  lenderName: z.string().nullable(), lenderLoanNo: z.string().nullable(), loanDate: z.string().nullable(), grossMg: z.number().int().nullable(),
  netMg: z.number().int().nullable(), itemCount: z.number().int().nullable(), closingPaise: z.string().nullable(),
  jewels: z.array(z.object({ description: z.string(), itemCount: z.number().int(), grossMg: z.number().int().nullable() })),
});
export const lenderReceiptConfidencesSchema = z.record(z.string(), z.number().min(0).max(1));
export const confirmReceiptInputSchema = z.object({
  receiptId: uuid, lenderLoanNo: trimmed(40), loanDate: isoDate, grossMg: mg, netMg: mg.nullable(), itemCount: z.number().int().min(1).max(500),
  closingPaise: positivePaise, rateBpsPerMonth: z.number().int().min(0).max(1_000).nullable(),
});
export const submitTakeoverInputSchema = z.object({ takeoverId: uuid, version: z.number().int().min(1) });
export const cancelTakeoverInputSchema = z.object({ takeoverId: uuid, version: z.number().int().min(1), reason: note });
export const recordEnquiryInputSchema = z.object({
  customerId: uuid.nullable(), branchId: uuid, lenderId: uuid.nullable(), lenderName: z.string().trim().max(120).nullable(), amountPaise: positivePaise.nullable(),
  dropReasonCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/), note: z.string().trim().max(500).nullable(),
}).refine((v) => v.lenderId !== null || (v.lenderName ?? '').length > 0, { message: 'Choose the lender or type its name' });
// B — approval summary, lender payouts, money at risk
export const prepareLenderPayoutInputSchema = z.object({
  lenderLoanId: uuid, mode: z.enum(['BANK', 'UPI', 'CASH']), sourceAccountId: uuid, lenderAccountId: uuid.nullable(), amountPaise: positivePaise, reference: z.string().trim().max(64).nullable(),
  /** DV 5.139: the day the money left, when earlier than today (up to takeover.operations.backdateMaxDays back; an OH approves it). */
  paidOn: isoDate.nullable().default(null),
});
export const checkLenderPayoutInputSchema = z.object({ payoutId: uuid, version: z.number().int().min(1) });
export const cancelLenderPayoutInputSchema = z.object({ payoutId: uuid, version: z.number().int().min(1), reason: note });
export const setBankAccountUnavailableInputSchema = z.object({ accountId: uuid, unavailable: z.boolean(), reason: z.string().trim().max(500).nullable() })
  .refine((v) => !v.unavailable || (v.reason ?? '').length >= 3, { message: 'Say why this account cannot be used', path: ['reason'] });
export const recordLenderConfirmationInputSchema = z.object({ lenderLoanId: uuid, note: z.string().trim().max(500).nullable() });
export const recordTransferFailureInputSchema = z.object({ payoutId: uuid, reason: note });
export const requestPaymentCorrectionInputSchema = z.object({ payoutId: uuid, correctAmountPaise: paise, reason: note });
// C — collection, re-appraisal, conversion, exceptions
export const startCollectionInputSchema = z.object({ takeoverId: uuid, runnerStaffId: uuid, secondStaffId: uuid.nullable() });
export const recordCollectionInputSchema = z.object({
  takeoverId: uuid, weighedGrossMg: mg, photoKeys: z.array(z.string().min(1)).min(1), weighedOutside: z.boolean(),
  clientActionId: uuid.nullable(), deviceRecordedAt: z.string().nullable(),
});
export const acceptCollectionDifferenceInputSchema = z.object({ takeoverId: uuid, reason: note });
export const startReappraisalInputSchema = z.object({ takeoverId: uuid, appraiserStaffId: uuid });
export const quoteConversionInputSchema = z.object({
  takeoverId: uuid, parts: z.array(z.object({ kind: z.enum(TAKEOVER_OUTCOMES), appraisalId: uuid.nullable(), jewelIds: z.array(uuid).min(1), schemeId: uuid.nullable(), extraCashPaise: paise })).min(1),
});
export const convertToLoanInputSchema = z.object({
  takeoverId: uuid, appraisalId: uuid, jewelIds: z.array(uuid).min(1), schemeId: uuid, schemeVersion: z.number().int().min(1), extraCashPaise: paise,
  /** A part conversion (not every jewel left): the part of the amount paid this loan carries. The last one carries the rest (null). */
  receivablePaise: positivePaise.nullable().default(null),
});
export const confirmConversionInputSchema = z.object({ conversionDraftId: uuid });
export const convertToSaleInputSchema = z.object({ takeoverId: uuid, appraisalId: uuid, jewelIds: z.array(uuid).min(1) });
export const requestShortfallExceptionInputSchema = z.object({ takeoverId: uuid, shortfallPaise: positivePaise, reason: note });
export const recordBackOutInputSchema = z.object({ takeoverId: uuid, reason: note });
export const requestTakeoverLossInputSchema = z.object({ takeoverId: uuid, cause: z.enum(['FAKE_GOLD', 'AUCTIONED_BY_LENDER', 'CUSTOMER_ABSCONDED', 'OTHER']), reason: note });
// D — funding
export const startFundingInputSchema = z.object({ takeoverId: uuid, newLenderId: uuid, expectedPaise: positivePaise, expectedOn: isoDate });
export const recordCommitmentInputSchema = z.object({ fundingId: uuid, documentId: uuid });
export const recordFundingRepaymentInputSchema = z.object({
  fundingId: uuid, amountPaise: positivePaise, mode: z.enum(FUNDING_REPAYMENT_MODES), utr: z.string().trim().min(6).max(64), proofDocumentId: uuid, businessDate: isoDate,
});
export const handOverToNewLenderInputSchema = z.object({ fundingId: uuid, weighedGrossMg: mg, photoKeys: z.array(z.string().min(1)).min(1), receiverStaffId: uuid });
export const decideLateFundingInputSchema = z.object({ fundingId: uuid, action: z.enum(['CONVERT_TO_GOLD_LOAN', 'CUSTOMER_REPAYS', 'RECOVERY']), note });
export const refundFundingExcessInputSchema = z.object({ fundingId: uuid });
// E — openings
export const recordOpeningTakeoverInputSchema = z.object({
  customerId: uuid, branchId: uuid, concernId: uuid, paidOn: isoDate, goldPlace: z.enum(['AT_LENDER', 'WITH_MMGC']),
  lines: z.array(z.object({ lenderId: uuid, lenderLoanNo: trimmed(40), paidPaise: positivePaise, grossMg: mg.nullable() })).min(1),
});
export const confirmOpeningTakeoverInputSchema = z.object({
  openingId: uuid, version: z.number().int().min(1),
  /** Gold already WITH_MMGC: where it is kept (an active counter / locker of the branch) and the confirming OH's photos of it. */
  locationId: uuid.nullable().default(null), photoKeys: z.array(z.string().min(1)).max(8).default([]),
});

// ---------------------------------------------------------------- pure money / time rules (plan §3.2)

const assertPaise = (v: bigint, what: string) => {
  if (v < 0n) throw new RangeError(`${what} cannot be negative`);
};

/** One lender line as the estimate and money at risk see it. */
export interface TakeoverLineFigures {
  grossMg: number;
  closingPaise: bigint;
  lenderChargesPaise: bigint;
  bufferPaise: bigint;
}

export interface TakeoverEstimate {
  /** Σ receipt gross of the lines. */
  receiptGrossMg: number;
  /** Receipt gross × count % (floor). */
  countedGrossMg: number;
  /** Counted gross − stones (stone % of the counted gross, rounded half up). */
  countedNetMg: number;
  /** The purity the estimate values at (the lowest purity on the day's rate list, or 916). */
  purityPpt: number;
  /** valueGold of the counted net at that purity — the one valuation (3a); feed it to eligibilityForSchemes. */
  valuation: GoldValuation;
  /** Σ closing + charges + buffer (the payment). */
  paymentPaise: bigint;
  /** value ÷ payment in bps (floor); null when the payment is 0. */
  coverBps: number | null;
  /** coverBps ≥ the setting's minimum. */
  covers: boolean;
}

/**
 * The estimate (spec §4.3): receipt gross × count % − stones, valued at the day's approved rate at the purity basis
 * through 3a valueGold. `rates` are the approved rates of the day (every purity on the rate list); the basis
 * LOWEST_ON_RATE_LIST takes the lowest purity among them, PURITY_916 the 916 rate (missing → GoldRateMissingError).
 */
export function takeoverEstimate(
  lines: readonly TakeoverLineFigures[], rates: readonly ApprovedGoldRate[], setting: TakeoverEstimateSetting,
): TakeoverEstimate {
  if (lines.length === 0) throw new RangeError('Add at least one lender loan');
  const receiptGrossMg = lines.reduce((a, l) => {
    if (!Number.isSafeInteger(l.grossMg) || l.grossMg <= 0) throw new RangeError('Each receipt needs its gross weight in mg');
    return a + l.grossMg;
  }, 0);
  const countedGrossMg = Math.floor((receiptGrossMg * setting.countPercentBps) / 10_000);
  const stoneMg = Number(divHalfUp(BigInt(countedGrossMg) * BigInt(setting.stoneDeductionBps), 10_000n));
  const countedNetMg = countedGrossMg - stoneMg;
  if (countedNetMg <= 0) throw new RangeError('Nothing is left to value after the count and stone deductions');
  if (rates.length === 0) throw new RangeError('There is no approved gold rate for today');
  const purityPpt = setting.purityBasis === 'PURITY_916' ? 916 : Math.min(...rates.map((r) => r.purity));
  const valuation = valueGold([{ netMg: countedNetMg, purityPpt }], rates.filter((r) => r.purity === purityPpt));
  const paymentPaise = moneyAtRiskAmount(lines);
  const coverBps = paymentPaise === 0n ? null : Number((valuation.metalValuePaise * 10_000n) / paymentPaise);
  return { receiptGrossMg, countedGrossMg, countedNetMg, purityPpt, valuation, paymentPaise, coverBps, covers: coverBps === null || coverBps >= setting.minCoverBps };
}

/** Money that will be at risk (spec §4.3): Σ closing + lender charges + buffer over the lines. */
export function moneyAtRiskAmount(lines: readonly Pick<TakeoverLineFigures, 'closingPaise' | 'lenderChargesPaise' | 'bufferPaise'>[]): bigint {
  return lines.reduce((a, l) => {
    assertPaise(l.closingPaise, 'A closing amount'); assertPaise(l.lenderChargesPaise, 'Lender charges'); assertPaise(l.bufferPaise, 'A buffer');
    return a + l.closingPaise + l.lenderChargesPaise + l.bufferPaise;
  }, 0n);
}

/** Age groups (DV 5.113: [6, 24, 72] h → under 6 h / 6–24 h / 1–3 days / over 3 days). Index 0–3; boundary goes up. */
export function ageGroup(openedAt: Date, now: Date, groupHours: readonly [number, number, number]): 0 | 1 | 2 | 3 {
  const h = (now.getTime() - openedAt.getTime()) / 3_600_000;
  if (h < groupHours[0]) return 0;
  if (h < groupHours[1]) return 1;
  if (h < groupHours[2]) return 2;
  return 3;
}

/** Escalation levels: 1 owner · 2 department head · 3 OH · 4 MDs; level 4 repeats (every `mdRepeatHours`). */
export const TAKEOVER_ESCALATION_LEVELS = ['OWNER', 'DEPARTMENT_HEAD', 'OH', 'MDS'] as const;
export type TakeoverEscalationLevel = (typeof TAKEOVER_ESCALATION_LEVELS)[number];

/**
 * The escalation the watch must raise now, or null. Each level once, in order (a watch that missed hours raises only
 * the highest level due — it never floods); at the MD level a repeat is due every `mdRepeatHours` after the last one.
 * `lastLevel` 0 = none yet; `lastEscalatedAt` = when the last level (or repeat) was raised.
 */
export function escalationLevelDue(
  openedAt: Date, now: Date, ladder: Pick<TakeoverEscalationSetting, 'ownerAfterHours' | 'departmentHeadAfterHours' | 'ohAfterHours' | 'mdsAfterHours'>,
  lastLevel: number, lastEscalatedAt: Date | null, mdRepeatHours: number,
): { level: 1 | 2 | 3 | 4; repeat: boolean } | null {
  const h = (now.getTime() - openedAt.getTime()) / 3_600_000;
  const thresholds = [ladder.ownerAfterHours, ladder.departmentHeadAfterHours, ladder.ohAfterHours, ladder.mdsAfterHours];
  let due = 0;
  for (let i = 0; i < thresholds.length; i++) if (h >= thresholds[i]!) due = i + 1;
  if (due > lastLevel) return { level: due as 1 | 2 | 3 | 4, repeat: false };
  if (lastLevel === 4 && lastEscalatedAt && (now.getTime() - lastEscalatedAt.getTime()) / 3_600_000 >= mdRepeatHours) return { level: 4, repeat: true };
  return null;
}

/**
 * May Accounts pay this day's closing figure (SL 5#14)? Up to the approved amount always; above it by at most the
 * LOWER of maxPaise and maxBps of the approved amount (half-up). Returns the allowance and the verdict.
 */
export function overpayAllowed(approvedPaise: bigint, dayFigurePaise: bigint, tolerance: { maxPaise: string; maxBps: number }): { allowed: boolean; excessPaise: bigint; allowancePaise: bigint } {
  assertPaise(approvedPaise, 'The approved amount'); assertPaise(dayFigurePaise, 'The day\'s figure');
  const byPercent = divHalfUp(approvedPaise * BigInt(tolerance.maxBps), 10_000n);
  const byRupees = BigInt(tolerance.maxPaise);
  const allowancePaise = byPercent < byRupees ? byPercent : byRupees;
  const excessPaise = dayFigurePaise > approvedPaise ? dayFigurePaise - approvedPaise : 0n;
  return { allowed: excessPaise <= allowancePaise, excessPaise, allowancePaise };
}

/** Days from `from` to `to` (IST dates, to exclusive of from: 1 Dec → 3 Dec = 2). */
export function daysBetween(from: string, to: string): number {
  if (!isIsoDate(from) || !isIsoDate(to)) throw new RangeError('Dates like 2026-12-03');
  const d = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (d < 0) throw new RangeError('The end date is before the start date');
  return d;
}

/**
 * Gap-days interest (SL 5#12) for `paidPaise` from the lender payment date to the booking date:
 * LOAN_DATED_FROM_PAYMENT_DAY → 0 here (the loan itself starts on the payment day: `disbursalDate` = from);
 * NONE → 0 (loan from booking); SEPARATE_MONTHLY_RATE → paid × bps/10000 × days/30, half up (a 30-day month — the
 * simplest; the rate is MMGC's setting). Returns the charge and the loan's disbursal date.
 */
export function gapDaysInterest(paidPaise: bigint, from: string, to: string, rule: TakeoverGapDaysRule): { interestPaise: bigint; days: number; disbursalDate: string } {
  assertPaise(paidPaise, 'The amount paid');
  const days = daysBetween(from, to);
  switch (rule.kind) {
    case 'LOAN_DATED_FROM_PAYMENT_DAY': return { interestPaise: 0n, days, disbursalDate: from };
    case 'NONE': return { interestPaise: 0n, days, disbursalDate: to };
    case 'SEPARATE_MONTHLY_RATE':
      return { interestPaise: divHalfUp(paidPaise * BigInt(rule.bpsPerMonth) * BigInt(days), 10_000n * 30n), days, disbursalDate: to };
  }
}

/** The takeover fee (SL 5#11) on the amount paid to lenders, and its GST (half up). */
export function takeoverFee(paidPaise: bigint, setting: Pick<TakeoverFeeSetting, 'fee' | 'gstBps'>): { feePaise: bigint; gstPaise: bigint } {
  assertPaise(paidPaise, 'The amount paid');
  let feePaise: bigint;
  switch (setting.fee.kind) {
    case 'NONE': feePaise = 0n; break;
    case 'FIXED': feePaise = BigInt(setting.fee.paise); break;
    case 'PERCENT': {
      const p = divHalfUp(paidPaise * BigInt(setting.fee.bps), 10_000n);
      const min = BigInt(setting.fee.minimumPaise);
      feePaise = p < min ? min : p;
      break;
    }
  }
  return { feePaise, gstPaise: divHalfUp(feePaise * BigInt(setting.gstBps), 10_000n) };
}

/**
 * The funding charge (SL 5#26) and who pays it (PO). MONTHLY_INTEREST charges per started 30 days held (`days`).
 * SHARED: the customer's share is half up; the new lender pays the rest (the two always add up).
 */
export function fundingChargeSplit(
  fundedPaise: bigint, days: number, charge: TakeoverFundingChargeSetting, payer: TakeoverFundingChargePayer,
): { chargePaise: bigint; gstPaise: bigint; customerPaise: bigint; newLenderPaise: bigint } {
  assertPaise(fundedPaise, 'The funded amount');
  if (!Number.isSafeInteger(days) || days < 0) throw new RangeError('Days must be a whole number');
  let chargePaise: bigint;
  switch (charge.charge.kind) {
    case 'NONE': chargePaise = 0n; break;
    case 'FIXED': chargePaise = BigInt(charge.charge.paise); break;
    case 'PERCENT': chargePaise = divHalfUp(fundedPaise * BigInt(charge.charge.bps), 10_000n); break;
    case 'MONTHLY_INTEREST': {
      const months = BigInt(Math.max(1, Math.ceil(days / 30)));
      chargePaise = divHalfUp(fundedPaise * BigInt(charge.charge.bpsPerMonth) * months, 10_000n);
      break;
    }
  }
  if (payer.kind === 'NONE') chargePaise = 0n;
  const gstPaise = divHalfUp(chargePaise * BigInt(charge.gstBps), 10_000n);
  const total = chargePaise + gstPaise;
  const customerPaise = payer.kind === 'CUSTOMER' ? total : payer.kind === 'SHARED' ? divHalfUp(total * BigInt(payer.customerShareBps), 10_000n) : 0n;
  return { chargePaise, gstPaise, customerPaise, newLenderPaise: total - customerPaise };
}

/**
 * Funding late level (DV 5.159–5.161): 0 not late · 1 OH (after ohAfterHoursLate) · 2 MDs (after mdsAfterHoursLate);
 * returns the level due now (above lastLevel) or a repeat every repeatEveryHours at level 2; null = nothing to raise.
 */
export function fundingLateLevel(
  expectedAt: Date, now: Date, alerts: { ohAfterHoursLate: number; mdsAfterHoursLate: number; repeatEveryHours: number }, lastLevel: number, lastAlertAt: Date | null,
): { level: 1 | 2; repeat: boolean } | null {
  const late = (now.getTime() - expectedAt.getTime()) / 3_600_000;
  let due = 0;
  if (late >= alerts.ohAfterHoursLate) due = 1;
  if (late >= alerts.mdsAfterHoursLate) due = 2;
  if (due > lastLevel) return { level: due as 1 | 2, repeat: false };
  if (due >= 1 && lastAlertAt && (now.getTime() - lastAlertAt.getTime()) / 3_600_000 >= alerts.repeatEveryHours) return { level: lastLevel as 1 | 2, repeat: true };
  return null;
}

/**
 * The collection tolerance (SL 5#18): the LOWER of the mg figure and bps of the reference gross (floor — never more
 * generous than the setting). The kernel compares the COLLECTION with this (toleranceOverrideMg).
 */
export function collectionToleranceMg(referenceGrossMg: number, setting: Pick<TakeoverCollectionToleranceSetting, 'mg' | 'bps'>): number {
  if (!Number.isSafeInteger(referenceGrossMg) || referenceGrossMg <= 0) throw new RangeError('The reference weight must be whole milligrams');
  const byPercent = Math.floor((referenceGrossMg * setting.bps) / 10_000);
  return Math.min(setting.mg, byPercent);
}

/** Approver tier for an amount under a limit pair (SL 5#3): OH ≤ oh, ONE_MD ≤ oneMd, else BOTH_MDS. */
export function approverTier(amountPaise: bigint, limits: { ohMaxPaise: string; oneMdMaxPaise: string }): 'OH' | 'ONE_MD' | 'BOTH_MDS' {
  if (amountPaise <= BigInt(limits.ohMaxPaise)) return 'OH';
  if (amountPaise <= BigInt(limits.oneMdMaxPaise)) return 'ONE_MD';
  return 'BOTH_MDS';
}

/** The roles of an approver tier (placeholder chains seeded by 0031 follow this). */
export const APPROVER_TIER_ROLES: Record<'OH' | 'ONE_MD' | 'BOTH_MDS', readonly Role[]> = { OH: ['OH'], ONE_MD: ['MD'], BOTH_MDS: ['MD', 'MD'] };

// ---------------------------------------------------------------- request data and placeholder chains (plan §3.1 seeds)

const reason = z.string().trim().min(3, 'Write a short reason (3 characters or more)').max(500);
/** requests.data per Stage 5 type (strict; the request's amount_paise repeats amountPaise — registry). */
export const takeoverRequestDataSchema = z.object({ takeoverId: z.uuid(), amountPaise: positivePaiseString }).strict();
export const takeoverExceptionRequestDataSchema = z.object({
  takeoverId: z.uuid(), kind: z.enum(['COLLECTION_DIFFERENCE', 'SHORTFALL', 'OVERPAY']), amountPaise: positivePaiseString, reason,
  /** OVERPAY (SL 5#14): the lender loan whose closing figure on the day is above what Settings let Accounts pay, and that figure. */
  lenderLoanId: z.uuid().optional(), dayFigurePaise: positivePaiseString.optional(),
}).strict().refine((d) => (d.kind === 'OVERPAY') === (d.lenderLoanId !== undefined && d.dayFigurePaise !== undefined), { message: 'An overpay names its lender loan and the day\'s figure' });
export const takeoverLossRequestDataSchema = z.object({
  takeoverId: z.uuid(), cause: z.enum(['FAKE_GOLD', 'AUCTIONED_BY_LENDER', 'CUSTOMER_ABSCONDED', 'OTHER']), amountPaise: positivePaiseString, reason,
}).strict();
export const takeoverPaymentCorrectionRequestDataSchema = z.object({
  takeoverId: z.uuid(), payoutId: z.uuid(), correctAmountPaise: paiseString, amountPaise: positivePaiseString, reason,
}).strict();
export const STAGE5_REQUEST_DATA_SCHEMAS = {
  TAKEOVER: takeoverRequestDataSchema,
  TAKEOVER_FUNDING: takeoverRequestDataSchema,
  TAKEOVER_EXCEPTION: takeoverExceptionRequestDataSchema,
  TAKEOVER_LOSS: takeoverLossRequestDataSchema,
  TAKEOVER_PAYMENT_CORRECTION: takeoverPaymentCorrectionRequestDataSchema,
} as const satisfies Record<TakeoverRequestType, z.ZodType>;

const approve = (code: string, role: 'OH' | 'MD', when: ChainStep['when'], extra: string[] = []): ChainStep => ({
  code, kind: 'APPROVE', permission: role === 'OH' ? 'requests.approve.oh' : 'requests.approve.md', assigneeRole: role,
  slaKey: role === 'OH' ? 'approvalOh' : 'approvalMd', when, differentFrom: [RAISER, APPRAISER_OF_RECORD, ...extra],
});
const lte = (setting: ChainStep['when'] extends infer W ? W extends { setting: infer S } ? S : never : never) => ({ field: 'amountPaise' as const, op: 'LTE' as const, setting });
const gt = (setting: ChainStep['when'] extends infer W ? W extends { setting: infer S } ? S : never : never) => ({ field: 'amountPaise' as const, op: 'GT' as const, setting });
const chain5 = (steps: ChainStep[]): ChainDefinition => chainDefinitionSchema.parse({ schemaVersion: 1, steps });

/**
 * Seeded placeholder chains (migration 0031 inserts exactly these — tested equal). No payout steps: the request
 * completes at approval (completion SERVICE) and the lender payouts run per line. No policy ever approves a takeover.
 */
export const DEFAULT_STAGE5_CHAINS: Record<TakeoverRequestType, ChainDefinition> = {
  TAKEOVER: chain5([
    approve('OH_APPROVAL', 'OH', lte('takeover.approvalLimits.ohMaxPaise')),
    approve('MD_APPROVAL', 'MD', gt('takeover.approvalLimits.ohMaxPaise')),
    approve('SECOND_MD_APPROVAL', 'MD', gt('takeover.approvalLimits.oneMdMaxPaise'), ['MD_APPROVAL']),
  ]),
  TAKEOVER_FUNDING: chain5([
    approve('OH_APPROVAL', 'OH', lte('takeover.approvalLimits.fundedOhMaxPaise')),
    approve('MD_APPROVAL', 'MD', gt('takeover.approvalLimits.fundedOhMaxPaise')),
    approve('SECOND_MD_APPROVAL', 'MD', gt('takeover.approvalLimits.fundedOneMdMaxPaise'), ['MD_APPROVAL']),
  ]),
  TAKEOVER_EXCEPTION: chain5([
    approve('OH_APPROVAL', 'OH', lte('takeover.collectionTolerance.ohMayAcceptUpToPaise')),
    approve('MD_APPROVAL', 'MD', gt('takeover.collectionTolerance.ohMayAcceptUpToPaise')),
  ]),
  TAKEOVER_LOSS: chain5([
    approve('MD_APPROVAL', 'MD', null),
    approve('SECOND_MD_APPROVAL', 'MD', gt('takeover.lossApproval.secondMdAbovePaise'), ['MD_APPROVAL']),
  ]),
  TAKEOVER_PAYMENT_CORRECTION: chain5([
    approve('OH_APPROVAL', 'OH', lte('takeover.approvalLimits.paymentCorrectionMaxPaise')),
    approve('MD_APPROVAL', 'MD', gt('takeover.approvalLimits.paymentCorrectionMaxPaise')),
  ]),
};
/** takeover.lossApproval as a chain limit: BOTH_MDS → 0 (always a second MD), ONE_MD → the largest amount (never). */
export const LOSS_APPROVAL_NEVER_PAISE = 999_999_999_999_999n;
export const lossSecondMdAbovePaise = (rule: 'ONE_MD' | 'BOTH_MDS'): bigint => (rule === 'BOTH_MDS' ? 0n : LOSS_APPROVAL_NEVER_PAISE);

/** Stage 5 tracks (A lenders / receipts / raise, B payouts / money at risk, C collection / conversion, D funding, E reports). */
export const STAGE5_TRACKS = ['a', 'b', 'c', 'd', 'e'] as const;
export type Stage5Track = (typeof STAGE5_TRACKS)[number];
/** Contract stubs: the owning track replaces the body and keeps the signature exactly (s5-contracts-report.md appendix). */
export function notImplemented5(track: Stage5Track, fn: string): never {
  throw new Error(`not implemented: s5-${track} (${fn})`);
}
