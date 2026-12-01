import { z } from 'zod';
import { isIsoDate } from './dates';
import { EXCESS_DISPOSITIONS, PART_RELEASE_INTEREST_CLEARING, RENEWAL_UNPAID_INTEREST_RULES, TOPUP_INTEREST_CLEARING, TOPUP_MINIMUM_DAYS_RULES, TOPUP_TENURE_RULES } from './servicing-settings';
import { paiseString, positivePaiseString } from './validators';

/**
 * Stage 3b contract types (contracts part 1): payments, customer credit and the loan_events payloads of the servicing
 * kinds. The servicing engine (contracts part 2, branch s3b-engine) reads these payloads; where it defines its own,
 * the merge reconciles them here (one schema per payload). Paise are canonical strings in jsonb.
 */

const uuid = z.uuid();
const isoDate = z.string().refine(isIsoDate, 'Enter a date as YYYY-MM-DD');

/** How a counter payment was received (spec §2.1). UPI / BANK need a reference (UTR / bank ref) — DB CHECK. */
export const PAYMENT_MODES = ['CASH', 'UPI', 'BANK'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

/** Receipt numbers per concern (counter `receipt.<CONCERN>`): GRC-R000001. */
export const RECEIPT_NO_PATTERN = /^[A-Z]{2,6}-R[0-9]{6,}$/;
export const formatReceiptNo = (concernCode: string, n: number): string => {
  if (!/^[A-Z]{2,6}$/.test(concernCode)) throw new RangeError('Concern code like GRC');
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('Receipt number must be a positive whole number');
  return `${concernCode}-R${String(n).padStart(6, '0')}`;
};
export const receiptCounterKey = (concernCode: string): string => `receipt.${concernCode}`;

/** A payment reference (UTR / bank ref) as stored and compared: trimmed, upper case (UNIQUE upper(reference) among live payments). */
export const normalisePaymentReference = (v: string): string => v.trim().toUpperCase();
export const PAYMENT_REFERENCE_PATTERN = /^[A-Za-z0-9/_-]{6,40}$/;

/** Where a payment's money went, per bucket (the engine's allocation; fees are EMI late / bounce / foreclosure charges). */
export const paymentSplitSchema = z.object({
  interestPaise: paiseString,
  penalPaise: paiseString,
  principalPaise: paiseString,
  feesPaise: paiseString,
}).strict();
export type PaymentSplit = z.output<typeof paymentSplitSchema>;

/** Why a customer credit entry exists (customer_credit_entries.source). Each (source, source id) once. */
export const CREDIT_ENTRY_SOURCES = ['PAYMENT_EXCESS', 'ADJUSTMENT', 'REFUND', 'REVERSAL'] as const;
export type CreditEntrySource = (typeof CREDIT_ENTRY_SOURCES)[number];

/** loan_events.payload for PAYMENT. principal_paise = principal repaid; interest_paise = interest + penal repaid. */
export const paymentEventPayloadSchema = z.object({
  paymentId: uuid,
  receiptNo: z.string().regex(RECEIPT_NO_PATTERN),
  mode: z.enum(PAYMENT_MODES),
  split: paymentSplitSchema,
  /** Paid above everything owed (0 when none). */
  excessPaise: paiseString,
  /** null when there was no excess (or payments.overpayment = REFUSE_EXCESS). */
  excessDisposition: z.enum(EXCESS_DISPOSITIONS).nullable(),
  /** The approved PAYMENT_BACKDATE request when the payment is dated before the day it was taken. */
  backdateRequestId: uuid.nullable(),
}).strict();
export type PaymentEventPayload = z.output<typeof paymentEventPayloadSchema>;

/** Gold-rate ids a re-valuation used, per purity ("916" → gold_rates.id). */
const goldRateIds = z.record(z.string().regex(/^\d{3}$/), uuid);

/** loan_events.payload for TOP_UP. principal_paise = the top-up added to principal (> 0). */
export const topUpEventPayloadSchema = z.object({
  requestId: uuid,
  payoutId: uuid,
  /** Interest due taken from the top-up (DEDUCT_FROM_TOPUP), else 0. */
  interestDeductedPaise: paiseString,
  interestClearing: z.enum(TOPUP_INTEREST_CLEARING),
  tenure: z.enum(TOPUP_TENURE_RULES),
  minimumDaysOnTopUp: z.enum(TOPUP_MINIMUM_DAYS_RULES),
  rateDate: isoDate,
  goldRateIds,
}).strict();
export type TopUpEventPayload = z.output<typeof topUpEventPayloadSchema>;

/** loan_events.payload for PART_RELEASE (no principal change by itself; its money is a PAYMENT). */
export const partReleaseEventPayloadSchema = z.object({
  requestId: uuid,
  jewelIds: z.array(uuid).min(1),
  /** The Stage 4 gold_lot_changes row (kind PART_RELEASE) that took the jewels out of the lot's reference. */
  lotChangeId: uuid,
  interestClearing: z.enum(PART_RELEASE_INTEREST_CLEARING),
  paymentIds: z.array(uuid),
}).strict();
export type PartReleaseEventPayload = z.output<typeof partReleaseEventPayloadSchema>;

/** loan_events.payload for RENEWAL, on both loans (the old one ends; the new one starts with its own DISBURSAL-like opening). */
export const renewalEventPayloadSchema = z.object({
  role: z.enum(['OLD_LOAN', 'NEW_LOAN']),
  otherLoanId: uuid,
  requestId: uuid,
  unpaidInterestPaise: paiseString,
  unpaidInterest: z.enum(RENEWAL_UNPAID_INTEREST_RULES),
}).strict();
export type RenewalEventPayload = z.output<typeof renewalEventPayloadSchema>;

/** Why a loan is closed (C's closeLoanInTx). */
export const CLOSURE_REASONS = ['CLOSURE', 'RENEWAL', 'PURCHASE'] as const;
export type ClosureReason = (typeof CLOSURE_REASONS)[number];

/** loan_events.payload for CLOSURE (ends accrual; the lot is released only at the RETURN_TO_CUSTOMER hand-back, Stage 4). */
export const closureEventPayloadSchema = z.object({
  reason: z.enum(CLOSURE_REASONS),
  /** The payments that settled it (none for a renewal / purchase settled inside its own transaction by other events). */
  paymentIds: z.array(uuid),
  requestId: uuid.nullable(),
}).strict();
export type ClosureEventPayload = z.output<typeof closureEventPayloadSchema>;

/**
 * loan_events.payload for REVERSAL: the reversed event is left out of the derivation from then on (re-derive, never
 * patch). One REVERSAL per reversed event (DB partial UNIQUE on payload->>'reversesEventId'); never of a REVERSAL,
 * DISBURSAL or OPENING_BALANCE (DB trigger).
 */
export const reversalEventPayloadSchema = z.object({
  reversesEventId: uuid,
  requestId: uuid,
  reason: z.string().trim().min(3).max(500),
}).strict();
export type ReversalEventPayload = z.output<typeof reversalEventPayloadSchema>;

/**
 * loan_events.payload for ADJUSTMENT_IN / ADJUSTMENT_OUT: customer credit applied to the loan as a payment (IN, with
 * its split), or a correction of an imported opening balance (3a money I-2: a new event, never an edit).
 */
export const adjustmentEventPayloadSchema = z.object({
  purpose: z.enum(['CREDIT_APPLIED', 'OPENING_CORRECTION']),
  requestId: uuid,
  creditEntryId: uuid.nullable(),
  split: paymentSplitSchema.nullable(),
  reason: z.string().trim().min(3).max(500),
}).strict();
export type AdjustmentEventPayload = z.output<typeof adjustmentEventPayloadSchema>;

/** EMI charges (FEE_CHARGE; EMI loans only — refused for gold). The amount is the event's interest_paise column. */
export const FEE_CHARGE_KINDS = ['LATE', 'BOUNCE', 'FORECLOSURE'] as const;
export type FeeChargeKind = (typeof FEE_CHARGE_KINDS)[number];
export const feeChargeEventPayloadSchema = z.object({
  fee: z.enum(FEE_CHARGE_KINDS),
  scheduleVersion: z.number().int().min(1).nullable(),
  instalmentNo: z.number().int().min(1).nullable(),
  /** Paise of the charge (also the event's interest_paise). */
  amountPaise: positivePaiseString,
}).strict();
export type FeeChargeEventPayload = z.output<typeof feeChargeEventPayloadSchema>;
