// Stage 10 · C — case copilot (PDF §15 row 3: "Reviews every request before it is submitted: missing documents, weight
// differences, risky loan-to-value, unusual amounts … fewer returned cases for the OH"). Rules only suggest: a WARN goes
// ahead with a reason; a STOP is something the request cannot go ahead with.
import { z } from 'zod';

/** ai.copilot (DV 10.087–10.107 defaults). */
export const aiCopilotSchema = z.object({
  ltvNearMaxBps: z.number().int().min(0).max(5_000),
  unusualMultiple: z.number().int().min(2).max(20),
  firstLoanAbovePaise: z.string().regex(/^\d{1,13}$/),
  recentCount: z.number().int().min(1).max(50),
  recentDays: z.number().int().min(1).max(365),
  otherOverdueDays: z.number().int().min(1).max(365),
}).strict();
export type AiCopilot = z.infer<typeof aiCopilotSchema>;

export const COPILOT_CHECKS = ['ID_EXPIRED', 'LTV_NEAR_MAX', 'UNUSUAL_AMOUNT', 'FIRST_LOAN_LARGE', 'MANY_RECENT', 'OTHER_LOAN_OVERDUE', 'DOCUMENT_MISMATCH'] as const;
export type CopilotCheck = (typeof COPILOT_CHECKS)[number];
export interface CopilotFinding { code: CopilotCheck; level: 'STOP' | 'WARN'; text: string }

export const copilotDataSchema = z.object({
  findings: z.array(z.object({ code: z.enum(COPILOT_CHECKS), level: z.enum(['STOP', 'WARN']), text: z.string().max(300) }).strict()).max(20),
  reason: z.string().trim().min(5).max(500).nullable(),
}).strict();

export interface CopilotFacts {
  amountPaise: bigint; loanLtvBps: number | null; maxLtvBps: number | null;
  /** The customer's loans in the last 12 months (count and average principal). */
  pastCount: number; pastAvgPaise: bigint | null; everLoans: number;
  recentRequests: number; otherOverdueDays: number; expiredIds: string[]; mismatches: string[] | null;
}

const rs = (p: bigint) => `₹${(Number(p) / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const pct = (bps: number) => `${(bps / 100).toFixed(2)} %`;

/** The built-in checks as pure rules (each a worked example in the tests). */
export function copilotFindings(f: CopilotFacts, c: AiCopilot): CopilotFinding[] {
  const out: CopilotFinding[] = [];
  if (f.expiredIds.length) out.push({ code: 'ID_EXPIRED', level: 'STOP', text: `Identity document expired: ${f.expiredIds.join(', ')}. Upload the current one first.` });
  if (f.loanLtvBps !== null && f.maxLtvBps !== null && f.loanLtvBps >= f.maxLtvBps - c.ltvNearMaxBps) {
    out.push({ code: 'LTV_NEAR_MAX', level: 'WARN', text: `Loan-to-value ${pct(f.loanLtvBps)} is within ${pct(c.ltvNearMaxBps)} of the scheme maximum ${pct(f.maxLtvBps)}.` });
  }
  if (f.pastAvgPaise !== null && f.pastCount > 0 && f.amountPaise > f.pastAvgPaise * BigInt(c.unusualMultiple)) {
    out.push({ code: 'UNUSUAL_AMOUNT', level: 'WARN', text: `${rs(f.amountPaise)} is more than ${c.unusualMultiple} × this customer's 12-month average (${rs(f.pastAvgPaise)}).` });
  }
  if (f.everLoans === 0 && f.amountPaise > BigInt(c.firstLoanAbovePaise)) {
    out.push({ code: 'FIRST_LOAN_LARGE', level: 'WARN', text: `First loan for this customer, above ${rs(BigInt(c.firstLoanAbovePaise))}.` });
  }
  if (f.recentRequests >= c.recentCount) {
    out.push({ code: 'MANY_RECENT', level: 'WARN', text: `${f.recentRequests} loans or top-ups in the last ${c.recentDays} days.` });
  }
  if (f.otherOverdueDays > c.otherOverdueDays) {
    out.push({ code: 'OTHER_LOAN_OVERDUE', level: 'WARN', text: `Another loan of this customer is ${f.otherOverdueDays} days overdue.` });
  }
  if (f.mismatches?.length) out.push({ code: 'DOCUMENT_MISMATCH', level: 'WARN', text: `Documents do not match: ${f.mismatches.join(', ')}.` });
  return out;
}
