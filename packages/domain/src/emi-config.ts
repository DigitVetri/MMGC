import { emiSchemeConfigSchema, type EmiSchemeConfig } from './emi';
import type { LoanType } from './org';
import { SchemeConfigError, parseStoredSchemeConfig, type StoredSchemeConfig } from './scheme-v2';

/**
 * Stage 3b: parse-on-read of a scheme version's config by the loan type it lends (next to parseStoredSchemeConfig). The
 * EMI config itself (schemaVersion 3, kind EMI — every field required, no default) is the engine's emiSchemeConfigSchema
 * (emi.ts). The DB trigger loans_native_scheme repeats the rule: an EMI config only for non-gold loans.
 */

/** True for a stored config that claims to be an EMI config (schemaVersion 3, kind EMI). */
export const isEmiConfigShape = (raw: unknown): boolean =>
  typeof raw === 'object' && raw !== null && (raw as { schemaVersion?: unknown }).schemaVersion === 3 && (raw as { kind?: unknown }).kind === 'EMI';

/**
 * - GOLD: v1 / v2 interest configs (parseStoredSchemeConfig); an EMI config is refused (gold accrues interest).
 * - UNSECURED / BIKE / CAR: an EMI config (v3); a v1 / v2 row (only `emiMethod`) reads as NOT_BOOKABLE until an MD
 *   saves the scheme again as an EMI config.
 */
export type StoredLoanSchemeConfig =
  | { kind: 'INTEREST'; stored: StoredSchemeConfig }
  | { kind: 'EMI'; config: EmiSchemeConfig }
  | { kind: 'NOT_BOOKABLE'; reason: 'NON_GOLD_NEEDS_EMI_CONFIG' };

export function parseStoredLoanSchemeConfig(raw: unknown, loanType: LoanType): StoredLoanSchemeConfig {
  if (loanType === 'GOLD') {
    if (isEmiConfigShape(raw)) throw new SchemeConfigError('A gold scheme cannot use EMI settings. Ask an MD to save the scheme with interest settings.');
    return { kind: 'INTEREST', stored: parseStoredSchemeConfig(raw) };
  }
  if (!isEmiConfigShape(raw)) return { kind: 'NOT_BOOKABLE', reason: 'NON_GOLD_NEEDS_EMI_CONFIG' };
  const r = emiSchemeConfigSchema.safeParse(raw);
  if (!r.success) throw new SchemeConfigError('This scheme version’s EMI settings could not be read. Ask an MD to save the scheme again.');
  return { kind: 'EMI', config: r.data };
}

/** Plain-English refusal for a non-gold scheme version saved before EMI settings existed. */
export const EMI_CONFIG_NEEDED_MESSAGE = 'This scheme was set up before EMI settings existed. Ask an MD to open the scheme and save its EMI settings before loans use it.';
