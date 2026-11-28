import { z } from 'zod';

/** How the money is released (spec §2.4). BANK/UPI need a reference (DB CHECK); CASH is subject to cash.limits (DB trigger). */
export const PAYOUT_MODES = ['CASH', 'BANK', 'UPI'] as const;
export type PayoutMode = (typeof PAYOUT_MODES)[number];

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
