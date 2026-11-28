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

/** A UPI id (VPA) like name@bank — the DB CHECK payouts_beneficiary_upi repeats it. */
export const UPI_ID_PATTERN = /^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9]{1,63}$/;

/** PREPARED (by one Accounts person) → PAID (checked by a different person; loan booked in the same transaction) · CANCELLED. */
export const PAYOUT_STATUSES = ['PREPARED', 'PAID', 'CANCELLED'] as const;
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number];

/** loan_events.payload for DISBURSAL (written by bookGoldLoan). Principal is the event's principal_paise. */
export const disbursalPayloadSchema = z
  .object({
    requestId: z.uuid(),
    payoutId: z.uuid(),
    mode: z.enum(PAYOUT_MODES),
    ledgerTransactionId: z.uuid(),
  })
  .strict();
export type DisbursalPayload = z.infer<typeof disbursalPayloadSchema>;
