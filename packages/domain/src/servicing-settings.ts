import { z } from 'zod';
import { UPI_ID_PATTERN } from './payout';
import { CLOSING_RULES, OPENING_CORRECTION_INTEREST_RULES, RENEWAL_DAY_INTEREST, RENEWAL_SCHEME_CHOICES } from './servicing-events';
import { paiseString, positivePaiseString } from './validators';

/**
 * Stage 3b settings (plan §2 "Settings"; the question-sheet answers of 1 Dec 2026 — the product owner's provisional
 * answers, which MMGC has still to confirm). Every money rule is an MD setting registered with `required(...)` in
 * @mmgc/platform (no default: the feature refuses with a plain message until an MD saves it). A rule answered
 * provisionally (1.2–1.6) is built in, not a setting (see below); a rule still to be confirmed (TBC) is a required setting
 * with no default. The renewal rules are one key each so each can be saved when MMGC answers it.
 */

/** payments.backdate — a payment dated before today (IST) needs an approved PAYMENT_BACKDATE request, at most this many days back (A-4 open). */
export const backdateSettingSchema = z.object({
  maxDaysBack: z.number().int('Use whole days').min(1, 'At least 1 day').max(90, 'At most 90 days'),
}).strict();
export type BackdateSetting = z.output<typeof backdateSettingSchema>;

/** payments.upiVpa — MMGC's UPI id for the plain UPI QR on receipts (A-10 open). Unset: the QR is hidden with a hint. */
export const upiVpaSettingSchema = z.string().trim().regex(UPI_ID_PATTERN, 'Enter a UPI id like mmgc@bank');

/*
 * Answered provisionally on 1 Dec 2026 (the product owner's answers 1.2–1.6, waiting for MMGC's confirmation), so NOT
 * settings — the engine (contracts part 2) implements only that rule; if MMGC answers differently it is changed in code:
 * - 1.2 overpayment: the customer chooses credit or a refund at every payment (EXCESS_CHOICES; never defaulted);
 * - 1.3 top-up: the interest and penal due are taken from the new amount (topUpEligibility; payout net of them);
 *   part release: a payment is allocated interest → penal → principal (1.1), so the required payment clears the dues
 *   ahead of principal (partReleaseRequirement);
 * - 1.4 part release: what is left stays within 3a's eligibility of the kept jewels (PART_RELEASE_RULE);
 * - 1.5 renewal: unpaid interest and penal are paid first, never capitalised (renewalRequirement);
 * - 1.6 renewal: a new loan number (new sub-head) linked to the old loan (loans.renewed_from_loan_id).
 * Still MMGC's to answer (TBC): servicing.topUp (topUpRulesSchema, servicing-events.ts), servicing.renewal.scheme,
 * servicing.renewal.oldLoanClosingRules, and (money review, 2 Dec) servicing.renewal.renewalDayInterest and
 * servicing.openingCorrection (below).
 */

/**
 * The provisional servicing rules, for the Settings page's read-only list: each in plain words, marked "Set
 * provisionally on 1 Dec 2026 — waiting for MMGC's confirmation" (2 Dec 2026: these are the product owner's answers,
 * never to be labelled as MMGC's decisions), never editable, no setting row. `key` names the message
 * settings.provisional.rules.<key>; `replaces` lists the setting keys the plan had for the rule (none exists in the registry).
 */
export const PROVISIONAL_SERVICING_RULES = [
  { answer: '1.2', key: 'overpayment', setOn: '2026-12-01', replaces: ['payments.overpayment'] },
  { answer: '1.3', key: 'interestClearing', setOn: '2026-12-01', replaces: ['servicing.interestClearing.topUp', 'servicing.interestClearing.partRelease'] },
  { answer: '1.4', key: 'partRelease', setOn: '2026-12-01', replaces: ['servicing.partRelease'] },
  { answer: '1.5', key: 'renewalInterest', setOn: '2026-12-01', replaces: ['servicing.renewal.unpaidInterest'] },
  { answer: '1.6', key: 'renewalNumbering', setOn: '2026-12-01', replaces: ['servicing.renewal.numbering'] },
] as const;
export type ProvisionalServicingRule = (typeof PROVISIONAL_SERVICING_RULES)[number];

/** servicing.renewal.scheme — B-6 open: any active scheme, or the same scheme's latest version (engine RENEWAL_SCHEME_CHOICES). */
export const renewalSchemeSettingSchema = z.enum(RENEWAL_SCHEME_CHOICES, 'Choose which schemes a renewal may use');
export type RenewalSchemeRule = (typeof RENEWAL_SCHEME_CHOICES)[number];

/**
 * servicing.renewal.oldLoanClosingRules — TBC: does the old loan's settlement on a renewal follow the closing rules
 * (minimum days, closing-only part months)? The engine's renewalRequirement takes it as a required input.
 */
export const renewalOldLoanClosingRulesSettingSchema = z.enum(CLOSING_RULES, 'Choose whether the closing rules apply to the old loan on a renewal');

/**
 * servicing.renewal.renewalDayInterest — money review M-3 (2 Dec; TBC, required, no default): under BOTH_DAYS_CHARGED
 * the old loan charges the renewal day, so a new loan starting that day charges it twice unless it starts the next day.
 * OLD_LOAN_ONLY | BOTH_LOANS (engine RENEWAL_DAY_INTEREST); track B copies it into the RENEWAL IN payload
 * (`renewalDayInterest`) so the new loan re-derives the same figures after an MD changes the setting.
 */
export const renewalDayInterestSettingSchema = z.enum(RENEWAL_DAY_INTEREST, 'Choose whether the renewal day is charged on the old loan only or on both loans');

/**
 * servicing.openingCorrection — money review I-3 (2 Dec; TBC, required, no default): when the interest on a corrected
 * imported opening principal (from the day after the import, MMGC 5.1, to the correction) falls due. The engine always
 * computes it (PDF §10.2); CATCH_UP_DUE_ON_CORRECTION_DATE | REDERIVED_FROM_IMPORT (engine
 * OPENING_CORRECTION_INTEREST_RULES). Track A copies it into every OPENING_CORRECTION adjustment (`correctionInterest`).
 */
export const openingCorrectionSettingSchema = z.enum(OPENING_CORRECTION_INTEREST_RULES, 'Choose how interest on a corrected opening balance is charged');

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

/**
 * purchase.rateBasis — D-5 open (controller, 2 Dec 2026): the rate a gold purchase is valued at. APPROVED_GOLD_RATE = the
 * daily approved gold rate the loans use (PDF §7.5 "the latest approved rate"); SEPARATE_BUYING_RATE = a buying rate of
 * its own, which needs a daily rate entry the system does not have yet — a purchase is refused under it until MMGC says
 * how that rate is set (NEEDS_CONTEXT in the D report). Required, no default.
 */
export const PURCHASE_RATE_BASES = ['APPROVED_GOLD_RATE', 'SEPARATE_BUYING_RATE'] as const;
export type PurchaseRateBasis = (typeof PURCHASE_RATE_BASES)[number];
export const purchaseRateBasisSettingSchema = z.enum(PURCHASE_RATE_BASES, 'Choose the rate gold is bought at');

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

/**
 * closing.roundingTolerancePaise — H (3b integration; C decided overnight a ₹1 limit, which is a money rule not in the
 * PDF, so it is an MD setting: required, no default). At a closing, a difference left on the loan's interest receivable
 * after the settling payment (statement vs receivable rounding) of at most this many paise is cleared to the ROUNDING
 * account; anything more refuses the closing for Accounts to check. '0' = any difference refuses. Never income.
 * Bounded at ₹10 (an engineering guard: a rounding difference is paise, never rupees).
 */
export const closingRoundingToleranceSettingSchema = z.string('Enter an amount in paise')
  .regex(/^\d{1,4}$/, 'Enter a whole number of paise (0 or more)')
  .refine((v) => BigInt(v) <= 1000n, 'At most ₹10 (1000 paise)');
