import { z } from 'zod';
import { EXCESS_HANDLING, FEE_KINDS, PAYMENT_MODES } from './servicing-events';
import { paiseString, positivePaiseString } from './validators';

/**
 * Stage 3b contract types (contracts part 1) for payments and customer credit. The loan_events payloads of the servicing
 * kinds are the engine's (servicing-events.ts — one schema per payload; adopted verbatim from contracts part 2, branch
 * s3b-engine); this file adds what the engine does not cover: receipt numbers, references, credit sources, the bucket
 * split a quote / back-date request carries for every loan type, and the PAYMENT payload of a non-gold (EMI) loan.
 * Paise are canonical strings in jsonb.
 */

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

/**
 * A payment split over every bucket any loan type has (gold: interest / penal / principal, fees 0; EMI: fees /
 * interest / principal, penal 0). Used where a figure is quoted before the loan type's own payload is written (a
 * back-date request's quoted split). The gold PAYMENT payload uses the engine's `splitSchema` (no fees bucket).
 */
export const paymentSplitSchema = z.object({
  interestPaise: paiseString,
  penalPaise: paiseString,
  principalPaise: paiseString,
  feesPaise: paiseString,
}).strict();
export type PaymentSplit = z.output<typeof paymentSplitSchema>;

/** An EMI charge kind (FEE_CHARGE payload feeKind). */
export type FeeKind = (typeof FEE_KINDS)[number];

/** Why a customer credit entry exists (customer_credit_entries.source). Each (source, source id) once. */
// Stage 6 · E2: RECOVERY_SURPLUS — what a recovery sale fetched above the dues, held for the customer (refunded like credit).
export const CREDIT_ENTRY_SOURCES = ['PAYMENT_EXCESS', 'ADJUSTMENT', 'REFUND', 'REVERSAL', 'RECOVERY_SURPLUS'] as const;
export type CreditEntrySource = (typeof CREDIT_ENTRY_SOURCES)[number];

const sum = (...xs: string[]) => xs.reduce((t, x) => t + BigInt(x), 0n);

/** The buckets of an EMI loan's payment (config.allocationOrder orders them). */
export const emiSplitSchema = z.object({
  feesPaise: paiseString,
  interestPaise: paiseString,
  principalPaise: paiseString,
}).strict();
export type EmiSplit = z.output<typeof emiSplitSchema>;

/**
 * loan_events.payload for PAYMENT on a non-gold (EMI) loan — the gold engine never reads these loans. Same rules as the
 * gold PAYMENT (paymentPayloadSchema): split + excess = amount; the excess (MMGC 1.2: the customer chooses credit or a
 * refund) is not part of the loan. Columns, as for gold: principal_paise = split.principalPaise, interest_paise =
 * split.interestPaise (fees stay in the payload; the DB trigger loan_events_columns checks the same paths).
 */
export const emiPaymentPayloadSchema = z.object({
  paymentId: z.uuid(),
  mode: z.enum(PAYMENT_MODES),
  amountPaise: positivePaiseString,
  split: emiSplitSchema,
  excessPaise: paiseString,
  excessHandling: z.enum(EXCESS_HANDLING),
}).strict().superRefine((p, ctx) => {
  if (sum(p.split.feesPaise, p.split.interestPaise, p.split.principalPaise, p.excessPaise) !== BigInt(p.amountPaise)) {
    ctx.addIssue({ code: 'custom', path: ['split'], message: 'The split and the excess must add up to the amount paid' });
  }
  if ((p.excessPaise === '0') !== (p.excessHandling === 'NONE')) {
    ctx.addIssue({ code: 'custom', path: ['excessHandling'], message: 'Say what happens to the extra money (credit or refund) when there is some, and only then' });
  }
});
export type EmiPaymentPayload = z.output<typeof emiPaymentPayloadSchema>;
