// Stage 8 · C — the daily close (PDF §13.2 "At the end of every day the system prepares the close and shows only what does
// not match … The Accounts Head and the OH sign the close. A closed day is locked; any change to it needs MD approval").
import { z } from 'zod';

/** Notes and coins counted (DV 8.197): value in rupees. */
export const DENOMINATIONS = [
  { key: 'n500', rupees: 500 }, { key: 'n200', rupees: 200 }, { key: 'n100', rupees: 100 }, { key: 'n50', rupees: 50 }, { key: 'n20', rupees: 20 }, { key: 'n10', rupees: 10 },
  { key: 'c20', rupees: 20 }, { key: 'c10', rupees: 10 }, { key: 'c5', rupees: 5 }, { key: 'c2', rupees: 2 }, { key: 'c1', rupees: 1 },
] as const;
export type DenominationKey = (typeof DENOMINATIONS)[number]['key'];
export const denominationsSchema = z.object(Object.fromEntries(DENOMINATIONS.map((d) => [d.key, z.number().int().min(0).max(1_000_000)])) as Record<DenominationKey, z.ZodNumber>).strict();
export type Denominations = z.infer<typeof denominationsSchema>;

/** Total of a count in paise. */
export function denominationTotal(d: Denominations): bigint {
  return DENOMINATIONS.reduce((s, x) => s + BigInt(d[x.key]) * BigInt(x.rupees) * 100n, 0n);
}

export const DAY_CLOSE_STATUSES = ['PREPARED', 'ACCOUNTS_SIGNED', 'LOCKED', 'REOPENED'] as const;
export type DayCloseStatus = (typeof DAY_CLOSE_STATUSES)[number];
/** OK: matches. DIFFERENCE: needs an explanation before signing. PENDING: something still to do (a count). BLOCKING: cannot be signed. */
export const CLOSE_CHECK_STATES = ['OK', 'DIFFERENCE', 'PENDING', 'BLOCKING'] as const;
export type CloseCheckState = (typeof CLOSE_CHECK_STATES)[number];

export interface CloseCheck {
  /** CASH:<ledger account id>, PAYOUTS_WAITING, SUSPENSE, or a registered check's code. */
  code: string;
  kind: 'CASH' | 'PAYOUTS_WAITING' | 'SUSPENSE' | string;
  label: string;
  state: CloseCheckState;
  /** What the books say, what was found, and the difference (found − books), when the check has figures. */
  bookPaise: string | null; foundPaise: string | null; differencePaise: string | null;
  detail: string | null;
}

/**
 * cash.differences (REQUIRED, 8#11 — lean): a counted cash difference up to this amount may be signed with an explanation;
 * above it (or while unset) the close cannot be signed until the difference is dealt with.
 */
export const cashDifferencesSchema = z.object({ acceptUpToPaise: z.string().regex(/^(0|[1-9][0-9]{0,14})$/, 'Enter the amount') }).strict();
export type CashDifferences = z.infer<typeof cashDifferencesSchema>;
