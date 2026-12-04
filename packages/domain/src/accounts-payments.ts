// Stage 8 · A — the payments desk (PDF §13.1 "every payment is prepared by one Accounts Executive and checked by another").
import { z } from 'zod';

const paise = z.string().regex(/^(0|[1-9][0-9]{0,14})$/, 'Enter the amount');

/**
 * payments.checkerThresholds (REQUIRED, 8#1) — above this amount only the Accounts Head (an Accounts person marked head
 * of the department) may check a payout. Unset: the 3a two-person rule only (any second Accounts person or the OH).
 */
export const paymentsCheckerThresholdsSchema = z.object({ headChecksAbovePaise: paise }).strict();
export type PaymentsCheckerThresholds = z.infer<typeof paymentsCheckerThresholdsSchema>;

/** Whether this payout needs the Accounts Head as checker (strictly above the threshold: = limit is not above). */
export function needsAccountsHead(amountPaise: bigint, t: PaymentsCheckerThresholds | null): boolean {
  return t !== null && amountPaise > BigInt(t.headChecksAbovePaise);
}

/** payout-unchecked-watch (DV 8.097): a prepared payout unchecked this many minutes goes to the Accounts Head, then the OH. */
export const PAYOUT_UNCHECKED_MINUTES = { head: 60, oh: 120 } as const;
