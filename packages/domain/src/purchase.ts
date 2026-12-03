import { z } from 'zod';
import { PURCHASE_DEDUCTION_CODES } from './servicing-settings';
import { paiseString } from './validators';

/**
 * Stage 3b gold purchase "for sale" (PDF §7.5; spec §2.6; track D). Jewels appraised (a fresh 3a appraisal) or the
 * customer's own loan lot (D-1 open: both built), valued at the latest approved rate minus the MD's deductions (each
 * shown), any outstanding loan netted with C's closing quote, consent form signed + photographed + confirmed by a
 * second person, MD approval, a two-person payout of the net, the lot to stock (TO_STOCK, FOR_SALE).
 */

/** Purchase refs PUR000001 (counter `purchase.ref`). */
export const PURCHASE_REF_PATTERN = /^PUR[0-9]{6,}$/;
export const formatPurchaseRef = (n: number): string => {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('Purchase number must be a positive whole number');
  return `PUR${String(n).padStart(6, '0')}`;
};

/** Where the gold comes from. */
/** Stage 5 appends TAKEOVER_LOT: a takeover's lot sold to MMGC (settlement = the takeover receivable, + gap interest if sameOnSale). */
export const PURCHASE_SOURCES = ['FRESH_APPRAISAL', 'LOAN_LOT', 'TAKEOVER_LOT'] as const;
export type PurchaseSource = (typeof PURCHASE_SOURCES)[number];

/**
 * DRAFT (quoted) → CONSENT_UPLOADED (signed form photo on file) → CONSENT_CONFIRMED (a second person confirmed it) →
 * SUBMITTED (GOLD_PURCHASE request raised; MD approval, payout) → COMPLETED (paid; gold in stock) · CANCELLED.
 */
export const PURCHASE_STATUSES = ['DRAFT', 'CONSENT_UPLOADED', 'CONSENT_CONFIRMED', 'SUBMITTED', 'COMPLETED', 'CANCELLED'] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];

/** One deduction line as applied (gold_purchases.deduction_lines snapshot): the setting's rule and the paise it took. */
export const purchaseDeductionLineSchema = z.object({
  code: z.enum(PURCHASE_DEDUCTION_CODES),
  kind: z.enum(['PERCENT_OF_VALUE', 'FIXED']),
  /** PERCENT_OF_VALUE only. */
  bps: z.number().int().min(0).max(10_000).nullable(),
  amountPaise: paiseString,
}).strict();
export type PurchaseDeductionLine = z.output<typeof purchaseDeductionLineSchema>;
export const purchaseDeductionLinesSchema = z.array(purchaseDeductionLineSchema).length(PURCHASE_DEDUCTION_CODES.length)
  .refine((l) => new Set(l.map((x) => x.code)).size === l.length, 'Each deduction once');
