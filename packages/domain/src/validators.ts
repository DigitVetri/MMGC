import { z } from 'zod';

/** Largest paise amount accepted as text: 15 digits (just under ₹10 lakh crore), safely below 2^63. */
export const PAISE_MAX_DIGITS = 15;

/** A whole, non-negative paise amount as canonical text: digits only, no leading zeros, at most 15 digits. */
export const paiseString = z
  .string()
  .regex(/^(0|[1-9]\d*)$/, 'Enter a whole amount in paise, without leading zeros')
  .refine((v) => v.length <= PAISE_MAX_DIGITS, 'The amount is too large');

/** Like `paiseString`, but more than zero. */
export const positivePaiseString = paiseString.refine((v) => v !== '0', 'Enter an amount greater than zero');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a canonical 8-4-4-4-12 hex UUID (any version). Use before passing untrusted ids to a uuid column. */
export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}
