// Stage 9 · F — advances, expense claims, exit (PDF §14 "Advances and staff loans — recorded, approved and recovered
// through payroll"; "Expense claims … approved, and paid with payroll"; "on exit, ERP access is removed the same moment";
// §17 "Staff exit — access is removed the moment a staff member is marked as leaving").
import { z } from 'zod';

const PAISE = z.string().regex(/^\d{1,13}$/, 'Enter an amount.');

/** staffLoans.limits (REQUIRED, MMGC's): the most one advance may be, over how many months, and how many may run at once. */
export const staffAdvanceLimitsSchema = z.object({ maxPaise: PAISE, maxMonths: z.number().int().min(1).max(60), maxOpen: z.number().int().min(1).max(5) }).strict();
export type StaffAdvanceLimits = z.infer<typeof staffAdvanceLimitsSchema>;

/** expenses.claims (REQUIRED, MMGC's): claim categories (with a most-per-claim, blank = no limit) and how old a bill may be. */
export const expenseClaimRulesSchema = z.object({
  categories: z.array(z.object({ code: z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,15}$/), name: z.string().trim().min(2).max(40), maxPaise: PAISE.nullable() }).strict()).min(1).max(20),
  withinDays: z.number().int().min(1).max(365),
}).strict().refine((v) => new Set(v.categories.map((c) => c.code)).size === v.categories.length, 'Each category needs its own code.');
export type ExpenseClaimRules = z.infer<typeof expenseClaimRulesSchema>;

/** The monthly recovery of an advance: the amount ÷ months, rounded up to the rupee; never more than what is left. */
export function advanceInstalment(amountPaise: bigint, months: number, remainingPaise: bigint): bigint {
  const per = ((amountPaise + BigInt(months) - 1n) / BigInt(months) + 99n) / 100n * 100n;
  return per < remainingPaise ? per : remainingPaise;
}

export const EXIT_KINDS = ['RESIGNATION', 'TERMINATION', 'ABSCONDING', 'RETIREMENT', 'DEATH'] as const;
export type ExitKind = (typeof EXIT_KINDS)[number];
// PDF §17: access is removed the moment a staff member is marked as leaving — for every kind of exit.

/** Each exit is cleared by these desks (the role that clears it). */
export const CLEARANCE_DESKS = { HEAD: 'OH', LOCKER: 'LOCKER', ACCOUNTS: 'ACCOUNTS', IT: 'IT_ADMIN', HR: 'HR_ADMIN' } as const;
export type ClearanceDesk = keyof typeof CLEARANCE_DESKS;

export const ADVANCE_PAYROLL_LABEL = 'Advance recovery';
export const CLAIMS_PAYROLL_LABEL = 'Expense claims';
