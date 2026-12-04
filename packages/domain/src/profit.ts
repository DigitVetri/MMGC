// Stage 7 · F — profit per loan (PDF §11.5): contribution = income earned − cost of funds − staff cost − expected loss.
// Settings are REQUIRED (an MD sets them; nothing assumed). A term that cannot be worked out is "not set" and the
// contribution is incomplete — never counted as ₹0.
import { z } from 'zod';
import { LOAN_TYPES } from './org';

const paise = z.string().regex(/^(0|[1-9][0-9]{0,14})$/, 'Enter the amount');

/** profit.staffCost — a flat staff cost per loan, by loan type (blank = not set for that type). */
export const profitStaffCostSchema = z.object({
  method: z.literal('FLAT_PER_LOAN'),
  perLoanPaise: z.object(Object.fromEntries(LOAN_TYPES.map((t) => [t, paise.nullable()])) as Record<(typeof LOAN_TYPES)[number], z.ZodNullable<typeof paise>>).strict(),
}).strict();
export type ProfitStaffCost = z.infer<typeof profitStaffCostSchema>;

/** profit.expectedLossTable — expected loss as basis points of the amount lent, one per risk band (Stage 6 bands, in order). */
export const profitExpectedLossSchema = z.object({ bpsByBand: z.array(z.number().int().min(0).max(10000)).min(3).max(5) }).strict();
export type ProfitExpectedLoss = z.infer<typeof profitExpectedLossSchema>;

/** DigitalVetri's suggested loss values (DV 7.288) — only fill the form; nothing is saved until an MD saves. */
export const PROFIT_SUGGESTED_LOSS_BPS = [10, 50, 150, 400, 800] as const;

export type ProfitTerm = { paise: bigint; note: string } | { paise: null; note: string };
export interface LoanContribution {
  income: ProfitTerm; costOfFunds: ProfitTerm; staffCost: ProfitTerm; expectedLoss: ProfitTerm;
  /** null when any term is not set (incomplete). */
  contributionPaise: bigint | null;
  /** The sum of the terms that are known (shown with "incomplete"). */
  knownPaise: bigint;
}

export function contribution(terms: Pick<LoanContribution, 'income' | 'costOfFunds' | 'staffCost' | 'expectedLoss'>): LoanContribution {
  const all = [terms.income, terms.costOfFunds, terms.staffCost, terms.expectedLoss];
  const known = (terms.income.paise ?? 0n) - (terms.costOfFunds.paise ?? 0n) - (terms.staffCost.paise ?? 0n) - (terms.expectedLoss.paise ?? 0n);
  return { ...terms, contributionPaise: all.every((t) => t.paise !== null) ? known : null, knownPaise: known };
}

/** Cost of funds on the amount lent for the days it was out, at an annual rate (bps): principal × rate × days / 365, rounded to the paisa. */
export function costOfFundsPaise(principalPaise: bigint, rateBpsPerYear: number, days: number): bigint {
  if (days <= 0) return 0n;
  const num = principalPaise * BigInt(rateBpsPerYear) * BigInt(days);
  const den = 10000n * 365n;
  return (num + den / 2n) / den;
}

/** Expected loss = amount lent × the band's bps (rounded to the paisa). */
export function expectedLossPaise(principalPaise: bigint, bps: number): bigint {
  return (principalPaise * BigInt(bps) + 5000n) / 10000n;
}
