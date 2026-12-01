import { z } from 'zod';
import { UPI_ID_PATTERN } from './payout';
import { paiseString, positivePaiseString } from './validators';

/**
 * Stage 3b settings (plan §2 "Settings"; MMGC answers 1 Dec 2026). Every money rule is an MD setting registered with
 * `required(...)` in @mmgc/platform (no default: the feature refuses with a plain message until an MD saves it). Where
 * MMGC answered, the answer is the value the seed / bootstrap configuration saves — never a code default. Where an
 * object setting was answered only in part, it is split into one key per rule so the answered part can be saved.
 */

/**
 * payments.overpayment — what happens to money paid above everything owed. Answer 1.2: the customer chooses at the
 * counter every time, credit (kept on the customer, used by an approved adjustment) or a refund (two-person payout):
 * CUSTOMER_CHOOSES_CREDIT_OR_REFUND. REFUSE_EXCESS takes only what is owed; HOLD_AS_CUSTOMER_CREDIT always holds it.
 */
export const OVERPAYMENT_RULES = ['REFUSE_EXCESS', 'HOLD_AS_CUSTOMER_CREDIT', 'CUSTOMER_CHOOSES_CREDIT_OR_REFUND'] as const;
export type OverpaymentRule = (typeof OVERPAYMENT_RULES)[number];
export const overpaymentSettingSchema = z.enum(OVERPAYMENT_RULES, 'Choose what happens to an amount paid above what is owed');

/** What the counter does with an excess under CUSTOMER_CHOOSES_CREDIT_OR_REFUND (asked every time, no default). */
export const EXCESS_DISPOSITIONS = ['CREDIT', 'REFUND'] as const;
export type ExcessDisposition = (typeof EXCESS_DISPOSITIONS)[number];

/** payments.backdate — a payment dated before today (IST) needs an approved PAYMENT_BACKDATE request, at most this many days back (A-4 open). */
export const backdateSettingSchema = z.object({
  maxDaysBack: z.number().int('Use whole days').min(1, 'At least 1 day').max(90, 'At most 90 days'),
}).strict();
export type BackdateSetting = z.output<typeof backdateSettingSchema>;

/** payments.upiVpa — MMGC's UPI id for the plain UPI QR on receipts (A-10 open). Unset: the QR is hidden with a hint. */
export const upiVpaSettingSchema = z.string().trim().regex(UPI_ID_PATTERN, 'Enter a UPI id like mmgc@bank');

/** servicing.interestClearing.topUp — answer 1.3: interest due may be taken from the new amount (DEDUCT_FROM_TOPUP). */
export const TOPUP_INTEREST_CLEARING = ['MUST_PAY_FIRST', 'DEDUCT_FROM_TOPUP', 'NOT_REQUIRED'] as const;
export type TopUpInterestClearing = (typeof TOPUP_INTEREST_CLEARING)[number];
export const topUpInterestClearingSettingSchema = z.enum(TOPUP_INTEREST_CLEARING, 'Choose what happens to unpaid interest at a top-up');

/** servicing.interestClearing.partRelease — not answered (1.3 refers part release to 1.4, which does not say): TBC. */
export const PART_RELEASE_INTEREST_CLEARING = ['MUST_PAY_FIRST', 'ADD_TO_RELEASE_PAYMENT', 'NOT_REQUIRED'] as const;
export type PartReleaseInterestClearing = (typeof PART_RELEASE_INTEREST_CLEARING)[number];
export const partReleaseInterestClearingSettingSchema = z.enum(PART_RELEASE_INTEREST_CLEARING, 'Choose what happens to unpaid interest at a part release');

/**
 * servicing.partRelease — how the payment for a part release is worked out. Answer 1.4: the remaining gold stays within
 * the scheme's maximum LTV at today's approved rate, using 3a's eligibility = REMAINING_ELIGIBLE_COVERS_OUTSTANDING.
 * REMAINING_LTV_AT_MOST carries its own explicit LTV (never ltv.bands).
 */
export const PART_RELEASE_RULES = [
  'REMAINING_LTV_AT_MOST', 'REMAINING_ELIGIBLE_COVERS_OUTSTANDING', 'PROPORTIONAL_BY_NET_WEIGHT', 'PROPORTIONAL_BY_VALUE',
] as const;
export type PartReleaseRuleKind = (typeof PART_RELEASE_RULES)[number];
export const partReleaseSettingSchema = z.discriminatedUnion('rule', [
  z.object({ rule: z.literal('REMAINING_LTV_AT_MOST'), ltvBps: z.number().int('Use a whole number').min(1, 'More than 0').max(10_000, 'At most 100 %') }).strict(),
  z.object({ rule: z.literal('REMAINING_ELIGIBLE_COVERS_OUTSTANDING') }).strict(),
  z.object({ rule: z.literal('PROPORTIONAL_BY_NET_WEIGHT') }).strict(),
  z.object({ rule: z.literal('PROPORTIONAL_BY_VALUE') }).strict(),
], 'Choose how the part-release payment is worked out');
export type PartReleaseRule = z.output<typeof partReleaseSettingSchema>;

/** servicing.topUp — B-2 open: keep the maturity or restart the tenure; whether minimum days apply to the topped-up amount. */
export const TOPUP_TENURE_RULES = ['KEEP_MATURITY', 'RESTART_FROM_TOPUP'] as const;
export type TopUpTenureRule = (typeof TOPUP_TENURE_RULES)[number];
export const TOPUP_MINIMUM_DAYS_RULES = ['APPLY', 'NOT_APPLY'] as const;
export type TopUpMinimumDaysRule = (typeof TOPUP_MINIMUM_DAYS_RULES)[number];
export const topUpSettingSchema = z.object({
  tenure: z.enum(TOPUP_TENURE_RULES, 'Choose whether a top-up keeps the maturity date'),
  minimumDaysOnTopUp: z.enum(TOPUP_MINIMUM_DAYS_RULES, 'Choose whether the minimum days apply to the top-up'),
}).strict();
export type TopUpSetting = z.output<typeof topUpSettingSchema>;

/** servicing.renewal.unpaidInterest — answer 1.5: unpaid interest must be paid before renewal (MUST_PAY), never capitalised. */
export const RENEWAL_UNPAID_INTEREST_RULES = ['MUST_PAY', 'CAPITALISE'] as const;
export type RenewalUnpaidInterestRule = (typeof RENEWAL_UNPAID_INTEREST_RULES)[number];
export const renewalUnpaidInterestSettingSchema = z.enum(RENEWAL_UNPAID_INTEREST_RULES, 'Choose what happens to unpaid interest at renewal');

/** servicing.renewal.numbering — answer 1.6: a new loan number linked to the old loan (NEW_SUB_HEAD). */
export const RENEWAL_NUMBERING_RULES = ['NEW_SUB_HEAD', 'SAME_NUMBER_WITH_SUFFIX'] as const;
export type RenewalNumberingRule = (typeof RENEWAL_NUMBERING_RULES)[number];
export const renewalNumberingSettingSchema = z.enum(RENEWAL_NUMBERING_RULES, 'Choose how a renewed loan is numbered');

/** servicing.renewal.scheme — B-6 open: any active scheme, or the same scheme's latest version. */
export const RENEWAL_SCHEME_RULES = ['ANY_ACTIVE', 'SAME_SCHEME_LATEST_VERSION'] as const;
export type RenewalSchemeRule = (typeof RENEWAL_SCHEME_RULES)[number];
export const renewalSchemeSettingSchema = z.enum(RENEWAL_SCHEME_RULES, 'Choose which schemes a renewal may use');

/**
 * purchase.deductions — answer 1.7: the four deduction TYPES are fixed (stone / non-gold weight, purity adjustment,
 * melting loss, testing charges); each amount is TBC: an MD sets every line as a % of the value or a fixed amount (0
 * must be saved on purpose). Shown line by line on the purchase.
 */
export const PURCHASE_DEDUCTION_CODES = ['STONE_WEIGHT', 'PURITY_ADJUSTMENT', 'MELTING_LOSS', 'TESTING_CHARGE'] as const;
export type PurchaseDeductionCode = (typeof PURCHASE_DEDUCTION_CODES)[number];
export const purchaseDeductionValueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('PERCENT_OF_VALUE'), bps: z.number().int('Use a whole number of basis points').min(0, 'Use 0 or more').max(10_000, 'At most 100 %') }).strict(),
  z.object({ kind: z.literal('FIXED'), paise: paiseString }).strict(),
], 'Choose a percentage of the value or a fixed amount');
export type PurchaseDeductionValue = z.output<typeof purchaseDeductionValueSchema>;
export const purchaseDeductionsSettingSchema = z.object({
  STONE_WEIGHT: purchaseDeductionValueSchema,
  PURITY_ADJUSTMENT: purchaseDeductionValueSchema,
  MELTING_LOSS: purchaseDeductionValueSchema,
  TESTING_CHARGE: purchaseDeductionValueSchema,
}).strict();
export type PurchaseDeductionsSetting = z.output<typeof purchaseDeductionsSettingSchema>;

/** purchase.shortfall — D-4 open: the loan owed is more than the gold's net value. */
export const PURCHASE_SHORTFALL_RULES = ['REFUSE', 'CUSTOMER_PAYS_DIFFERENCE'] as const;
export type PurchaseShortfallRule = (typeof PURCHASE_SHORTFALL_RULES)[number];
export const purchaseShortfallSettingSchema = z.enum(PURCHASE_SHORTFALL_RULES, 'Choose what happens when the loan is more than the gold is worth');

/** purchase.deductionAccounting — D-6 open (CA): deductions lower the stock cost, or are fee income. */
export const PURCHASE_DEDUCTION_ACCOUNTING = ['PRICE_REDUCTION', 'FEE_INCOME'] as const;
export type PurchaseDeductionAccounting = (typeof PURCHASE_DEDUCTION_ACCOUNTING)[number];
export const purchaseDeductionAccountingSettingSchema = z.enum(PURCHASE_DEDUCTION_ACCOUNTING, 'Choose how deductions are booked');

/** ledger.interestRecognition — A-11 open (CA): interest income recognised on settlement only, or also at month end. */
export const INTEREST_RECOGNITION_RULES = ['ON_SETTLEMENT_ONLY', 'ON_SETTLEMENT_AND_MONTH_END'] as const;
export type InterestRecognitionRule = (typeof INTEREST_RECOGNITION_RULES)[number];
export const interestRecognitionSettingSchema = z.enum(INTEREST_RECOGNITION_RULES, 'Choose when interest income is recorded');

// ---- Operational placeholders (not money): defaults until MMGC sets them (plan §2; open-questions §7). ----
/** servicing.renewalOfferDaysBeforeMaturity — list a loan in "renewals due" this many days before maturity. Placeholder 7. */
export const renewalOfferDaysSettingSchema = z.number().int('Use whole days').min(0, 'Use 0 or more').max(90, 'At most 90 days');
/** servicing.topUpListMinPaise — the "top-up eligible" list hides amounts below this. Placeholder ₹1,000. */
export const topUpListMinSettingSchema = positivePaiseString;
/** vehicles.insuranceReminderDays — the insurance expiry reminder (through Stage 2 document expiry). Placeholder 30. */
export const insuranceReminderDaysSettingSchema = z.number().int('Use whole days').min(1, 'At least 1 day').max(120, 'At most 120 days');
/** policies.dailyReportTime — IST "HH:MM" of the daily auto-approval report (F-4 open). Placeholder 08:00. */
export const dailyReportTimeSettingSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 08:00');
