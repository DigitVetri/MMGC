import { z } from 'zod';
import { isIsoDate } from './dates';
import { paiseString } from './validators';

/**
 * Gold: jewels, gold lots, appraisal (Stage 3a spec §2.2; decisions 28 Nov 2026 — no sealed packets or QR labels:
 * the gold of a loan is a gold lot with a reference total weight and reference photos, re-weighed at every hand-over).
 */

/** How the purity was tested (PDF §9.2). */
export const PURITY_TEST_METHODS = ['TOUCHSTONE', 'XRF', 'ACID', 'OTHER'] as const;
export type PurityTestMethod = (typeof PURITY_TEST_METHODS)[number];

/** DRAFT: jewels being added · COMPLETED: valued at today's approved rate · USED: a request/loan uses it (locked) · CANCELLED. */
export const APPRAISAL_STATUSES = ['DRAFT', 'COMPLETED', 'USED', 'CANCELLED'] as const;
export type AppraisalStatus = (typeof APPRAISAL_STATUSES)[number];

/** Whose gold the lot is: a loan's, MMGC's own stock (3b purchase), or a pledge lot (Stage 7). */
/** Stage 5 appends TAKEOVER: gold collected from another lender, held for the takeover until it is converted. */
export const GOLD_LOT_OWNER_KINDS = ['LOAN', 'STOCK', 'PLEDGE', 'TAKEOVER'] as const;
export type GoldLotOwnerKind = (typeof GOLD_LOT_OWNER_KINDS)[number];

/** Lot status (Stage 4 spec §2.1). Frozen is a separate flag (a lot can be frozen in any status). */
export const GOLD_LOT_STATUSES = ['UNDER_LOAN', 'IN_TRANSIT', 'PLEDGED_OUT', 'FOR_SALE', 'RELEASED'] as const;
export type GoldLotStatus = (typeof GOLD_LOT_STATUSES)[number];

/** Where the lot is now. Stage 4 adds lockers/institutions as rows; location_ref names the one. */
/** Stage 5 appends EXTERNAL_LENDER: a funded takeover's gold handed to the new lender (RELEASE_TO_LENDER, lot RELEASED). */
/** Stage 6 · E2 appends EXTERNAL_BUYER: recovered gold handed to its buyer (RELEASE_TO_BUYER, lot RELEASED). */
export const GOLD_LOT_LOCATIONS = ['COUNTER', 'LOCKER', 'STAFF', 'INSTITUTION', 'CUSTOMER', 'EXTERNAL_LENDER', 'EXTERNAL_BUYER'] as const;
export type GoldLotLocation = (typeof GOLD_LOT_LOCATIONS)[number];

/** Gold lot numbers: LOT000001 (counter `gold.lot`). */
export const GOLD_LOT_NO_PATTERN = /^LOT[0-9]{6,}$/;
export const formatGoldLotNo = (n: number): string => {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('Lot number must be a positive whole number');
  return `LOT${String(n).padStart(6, '0')}`;
};

/** BIS HUID: 6 characters, capital letters and digits. */
export const HUID_PATTERN = /^[A-Z0-9]{6}$/;
export const normaliseHuid = (v: string): string => v.replace(/\s+/g, '').toUpperCase();
export const isValidHuid = (v: string): boolean => HUID_PATTERN.test(v);

/** Jewel category codes (labels live in setting `appraisal.jewelCategories`). */
export const JEWEL_CATEGORY_PATTERN = /^[A-Z][A-Z0-9_]{1,29}$/;

/** Net weight = gross − stone (mg). Throws when the stone is not lighter than the jewel. */
export function netWeightMg(grossMg: number, stoneMg: number): number {
  if (!Number.isSafeInteger(grossMg) || !Number.isSafeInteger(stoneMg) || grossMg <= 0 || stoneMg < 0) {
    throw new RangeError('Weights must be whole milligrams; gross more than 0 and stone 0 or more');
  }
  if (stoneMg >= grossMg) throw new RangeError('The stone weight must be less than the gross weight');
  return grossMg - stoneMg;
}

const isoDate = z.string().refine(isIsoDate, 'Enter a date as YYYY-MM-DD');
const uuid = z.uuid();

/**
 * appraisals.valuation (jsonb): the metal value at the approved gold rate of `rateDate`, per purity.
 * Paise are canonical strings (paiseString). Written by completeAppraisal (track B), read by journey/PDFs.
 */
export const appraisalValuationSchema = z.object({
  rateDate: isoDate,
  byPurity: z.array(
    z.object({
      purityPpt: z.number().int().min(1).max(999),
      netMg: z.number().int().min(0),
      goldRateId: uuid,
      ratePaisePerGram: paiseString,
      valuePaise: paiseString,
    }),
  ),
  totalNetMg: z.number().int().min(0),
  metalValuePaise: paiseString,
});
export type AppraisalValuationSnapshot = z.infer<typeof appraisalValuationSchema>;

/** Why a scheme is not eligible (i18n `appraisal.ineligible.<code>`). */
export const INELIGIBLE_REASONS = [
  'SCHEME_INACTIVE', 'NOT_BOOKABLE', 'NO_RATE_FOR_PURITY', 'BELOW_MIN_AMOUNT', 'ABOVE_MAX_AMOUNT', 'LTV_EXCEEDED', 'WRONG_LOAN_TYPE',
] as const;
export type IneligibleReason = (typeof INELIGIBLE_REASONS)[number];

/**
 * How the recommended ("best fit") scheme is chosen — setting `appraisal.bestFitRule`, required, no default (the PDF
 * does not say): until an MD sets it, completeAppraisal stores `bestFit: null` and the journey shows no recommendation.
 * HIGHEST_ELIGIBLE_AMOUNT = the largest eligible amount; LOWEST_RATE = the lowest interest rate (yearly-equivalent);
 * HIGHEST_AMOUNT_WITHIN_SAFE_BAND = the largest amount whose LTV stays below the first limit of ltv.bands.
 * The reason code shown is the rule (i18n `appraisal.bestFit.<rule>`).
 */
export const BEST_FIT_RULES = ['HIGHEST_ELIGIBLE_AMOUNT', 'LOWEST_RATE', 'HIGHEST_AMOUNT_WITHIN_SAFE_BAND'] as const;
export type BestFitRule = (typeof BEST_FIT_RULES)[number];

/** appraisals.eligibility (jsonb): per active scheme version, frozen at completion, plus the best-fit recommendation. */
export const appraisalEligibilitySchema = z.object({
  schemes: z.array(
    z.object({
      schemeId: uuid,
      schemeVersion: z.number().int().min(1),
      code: z.string(),
      name: z.string(),
      eligible: z.boolean(),
      reasons: z.array(z.enum(INELIGIBLE_REASONS)),
      /** Largest amount this scheme allows for this gold (0 when not eligible). */
      eligiblePaise: paiseString,
      /** LTV at the eligible amount, bps (null when the metal value is 0). */
      ltvBps: z.number().int().min(0).nullable(),
      maxLtvBps: z.number().int().min(0).nullable(),
      /** The scheme's rate and its period (for LOWEST_RATE and the screen). */
      rateBps: z.number().int().min(0),
      interestBasis: z.enum(['MONTHLY_RATE', 'ANNUAL_RATE']),
    }),
  ),
  /** The rule bestFit was chosen by (null with bestFit null when appraisal.bestFitRule was not set yet). */
  bestFitRule: z.enum(BEST_FIT_RULES).nullable(),
  bestFit: z
    .object({
      schemeId: uuid,
      schemeVersion: z.number().int().min(1),
      /** i18n `appraisal.bestFit.<code>` with params; code = the bestFitRule. */
      reason: z.object({ code: z.enum(BEST_FIT_RULES), params: z.record(z.string(), z.union([z.string(), z.number()])) }),
    })
    .nullable(),
}).refine((e) => e.bestFit === null || e.bestFitRule !== null, { message: 'A best fit names the rule it was chosen by', path: ['bestFitRule'] });
export type AppraisalEligibilitySnapshot = z.infer<typeof appraisalEligibilitySchema>;
