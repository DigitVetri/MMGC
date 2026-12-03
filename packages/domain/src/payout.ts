import { z } from 'zod';

/** How the money is released (spec §2.4). BANK/UPI need a reference (DB CHECK); CASH is subject to cash.limits (DB trigger). */
export const PAYOUT_MODES = ['CASH', 'BANK', 'UPI'] as const;
export type PayoutMode = (typeof PAYOUT_MODES)[number];

/**
 * Why the money goes out. LOAN_DISBURSAL / TOPUP are loan payouts: a PAID one must name its loan (DB CHECK; a TOPUP
 * names its loan from the start). The others (3b purchase, Stage 5 takeovers, Stage 7 investors, refunds) may not.
 */
export const PAYOUT_PURPOSES = [
  'LOAN_DISBURSAL', 'TOPUP', 'GOLD_PURCHASE', 'TAKEOVER_LENDER', 'TAKEOVER_FUNDING', 'INVESTOR_PAYOUT', 'REFUND', 'OTHER',
] as const;
export type PayoutPurpose = (typeof PAYOUT_PURPOSES)[number];
export const LOAN_PAYOUT_PURPOSES = ['LOAN_DISBURSAL', 'TOPUP'] as const satisfies readonly PayoutPurpose[];

/** Who receives the money. CUSTOMER payouts name the customer (DB CHECK); the others carry a beneficiary name. */
export const PAYOUT_BENEFICIARY_TYPES = ['CUSTOMER', 'LENDER', 'INVESTOR', 'OTHER'] as const;
export type PayoutBeneficiaryType = (typeof PAYOUT_BENEFICIARY_TYPES)[number];

/** A UPI id (VPA) like name@bank. Saved on the customer (KYC vault, kind UPI_ID — decision Q5), never typed on a payout. */
export const UPI_ID_PATTERN = /^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9]{1,63}$/;

/** The form a UPI id is stored, hashed and compared in (UPI ids are case-insensitive). */
export const normaliseUpiId = (v: string): string => v.trim().toLowerCase();

/** The parts kept outside the vault: the last 4 characters of the name part and the handle (the bank / app). */
export function upiIdParts(upiId: string): { last4: string; handle: string } {
  const v = normaliseUpiId(upiId);
  const at = v.lastIndexOf('@');
  return { last4: v.slice(0, at).slice(-4), handle: v.slice(at + 1) };
}

/** How a UPI id is shown outside the vault (lists, payouts, audit): never the full id (it often holds the mobile number). */
export const maskUpiId = (last4: string, handle: string): string => `••${last4}@${handle}`;

/** PREPARED (by one Accounts person) → PAID (checked by a different person; loan booked in the same transaction) · CANCELLED. */
export const PAYOUT_STATUSES = ['PREPARED', 'PAID', 'CANCELLED'] as const;
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number];

/** loan_events.payload for DISBURSAL (written by bookGoldLoan). Principal is the event's principal_paise. */
export const disbursalPayloadSchema = z.union([
  z.object({
    requestId: z.uuid(),
    payoutId: z.uuid(),
    mode: z.enum(PAYOUT_MODES),
    ledgerTransactionId: z.uuid(),
  }).strict(),
  /** Stage 5 C: a loan booked from a takeover (no payout of its own: the lender payouts already paid the money). */
  z.object({ takeoverId: z.uuid(), appraisalId: z.uuid(), ledgerTransactionId: z.uuid() }).strict(),
]);
export type DisbursalPayload = z.infer<typeof disbursalPayloadSchema>;
