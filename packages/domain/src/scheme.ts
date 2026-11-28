import { z } from 'zod';
import { ROUNDING_MODES } from './money';
import type { LoanType } from './org';
import { positivePaiseString } from './validators';

export const INTEREST_METHODS = ['MONTHLY', 'DAILY'] as const;
export const MONTH_COUNTING = ['CALENDAR', 'DAYS_30'] as const;
export const PART_MONTH = ['ROUND_UP', 'PRO_RATA'] as const;
export const PENAL_BASIS = ['OVERDUE_INTEREST', 'OUTSTANDING_PRINCIPAL'] as const;
export const EMI_METHODS = ['FLAT', 'REDUCING'] as const;

const bps = z.number().int().min(0).max(100_000);

/**
 * Every interest rule is a setting. rateBps is per month for MONTHLY schemes
 * and per year for DAILY schemes; penalRateBps uses the same period.
 */
export const schemeConfigSchema = z.object({
  interestMethod: z.enum(INTEREST_METHODS),
  rateBps: bps.refine((v) => v > 0, 'Interest rate must be more than 0'),
  monthCounting: z.enum(MONTH_COUNTING),
  partMonth: z.enum(PART_MONTH),
  minimumDays: z.number().int().min(0).max(366),
  graceDays: z.number().int().min(0).max(366),
  penalRateBps: bps,
  penalBasis: z.enum(PENAL_BASIS),
  rounding: z.enum(ROUNDING_MODES),
  tenureMonths: z.number().int().min(1).max(120),
  maxLtvBps: bps.max(10_000).nullable(),
  /** Loan amount offered per gram of gold, by purity ("916" -> paise). Not the market gold rate. */
  loanPerGramPaise: z.record(z.string().regex(/^\d{3}$/, 'Purity must be 3 digits like 916'), positivePaiseString),
  emiMethod: z.enum(EMI_METHODS).nullable(),
});
export type SchemeConfig = z.infer<typeof schemeConfigSchema>;

/** Adds the rules that depend on the loan type. */
export function schemeConfigFor(loanType: LoanType) {
  return schemeConfigSchema.superRefine((c, ctx) => {
    if (loanType === 'GOLD') {
      if (Object.keys(c.loanPerGramPaise).length === 0) {
        ctx.addIssue({ code: 'custom', path: ['loanPerGramPaise'], message: 'Add a loan amount per gram for at least one purity' });
      }
      if (c.maxLtvBps === null || c.maxLtvBps === 0) {
        ctx.addIssue({ code: 'custom', path: ['maxLtvBps'], message: 'Set the maximum loan-to-value for gold' });
      }
    } else if (c.emiMethod === null) {
      ctx.addIssue({ code: 'custom', path: ['emiMethod'], message: 'Choose how the EMI is calculated' });
    }
  });
}
