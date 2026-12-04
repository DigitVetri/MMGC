// Stage 10 · B — cross-document mismatches and risk signals (PDF §15 rows 2 and 8: "Compares name, date of birth, address
// and account holder across all of a customer's documents"; "Highlights customers likely to fall overdue and unusual
// patterns such as reused payment proofs or custody moves at odd hours"; §8.3 "Only mismatches between documents reach
// Compliance"). Signals only flag; a person decides.
import { z } from 'zod';

/** kyc.mismatchAction (REQUIRED, MMGC's): what an uncleared document mismatch does to a new gold loan. */
export const kycMismatchActionSchema = z.object({ mode: z.enum(['BLOCK_UNTIL_CLEARED', 'WARN_ONLY']) }).strict();
/** ai.riskSignals (REQUIRED, the MD's): whether risk signals run at all. */
export const aiRiskSignalsSchema = z.object({ enabled: z.boolean() }).strict();
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** ai.riskSignalRules (DV 10.167–10.177): the odd-hours window, how many top-ups in 90 days is unusual, call-early days. */
export const aiRiskSignalRulesSchema = z.object({ oddFrom: HHMM, oddTo: HHMM, topUpsIn90Days: z.number().int().min(1).max(50), callEarlyDays: z.number().int().min(1).max(30) }).strict();

export const RISK_SIGNAL_KINDS = ['CALL_EARLY', 'SHARED_PHONE', 'SHARED_BANK', 'MANY_TOPUPS', 'ODD_HOURS_CUSTODY', 'ODD_HOURS_PAYMENT'] as const;
export type RiskSignalKind = (typeof RISK_SIGNAL_KINDS)[number];
/** Who sees and dismisses each signal (DV 10.185): the collection team calls early; Compliance looks at shared details and
 *  top-ups; the OH looks at odd hours. MDs see everything. */
export const RISK_SIGNAL_ROUTE: Record<RiskSignalKind, 'COLLECTION' | 'COMPLIANCE' | 'OH'> = {
  CALL_EARLY: 'COLLECTION', SHARED_PHONE: 'COMPLIANCE', SHARED_BANK: 'COMPLIANCE', MANY_TOPUPS: 'COMPLIANCE', ODD_HOURS_CUSTODY: 'OH', ODD_HOURS_PAYMENT: 'OH',
};

export const CALL_EARLY_FACTORS = ['ON_LIST_BEFORE', 'BROKEN_PROMISE', 'RISK_BAND', 'NO_RECENT_PAYMENT'] as const;
export type CallEarlyFactor = (typeof CALL_EARLY_FACTORS)[number];
/** DV 10.168: equal weights; a loan due soon is listed when at least `min` factors hold (each factor is shown). */
export function callEarlyScore(present: Partial<Record<CallEarlyFactor, boolean>>, min = 2): { score: number; factors: CallEarlyFactor[]; list: boolean } {
  const factors = CALL_EARLY_FACTORS.filter((f) => present[f]);
  return { score: factors.length, factors, list: factors.length >= min };
}

/** Is an IST time (HH:MM) inside the odd-hours window (which may run past midnight)? */
export function isOddHour(hhmm: string, from: string, to: string): boolean {
  return from <= to ? hhmm >= from && hhmm < to : hhmm >= from || hhmm < to;
}
