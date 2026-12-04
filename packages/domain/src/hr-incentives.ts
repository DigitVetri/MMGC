// Stage 9 · E — incentives (PDF §14 "Incentives — calculated automatically from the loans each staff member brought or
// processed, and added to payroll after approval") and performance ("measured from real work: cases handled, turnaround
// time, collection results, quality (returned cases)"). The rules are MMGC's, set by an MD per role.
import { z } from 'zod';
import { ROLES } from './org';

export const INCENTIVE_SOURCES = ['GOLD_LOAN', 'TOP_UP', 'RENEWAL', 'GOLD_PURCHASE', 'EMI_LOAN'] as const;
export type IncentiveSource = (typeof INCENTIVE_SOURCES)[number];
/** The request type a credit comes from. A credit counts once its request is COMPLETED (the loan booked / paid out). */
export const INCENTIVE_SOURCE_REQUEST: Record<IncentiveSource, string> = {
  GOLD_LOAN: 'GOLD_LOAN', TOP_UP: 'LOAN_TOPUP', RENEWAL: 'LOAN_RENEWAL', GOLD_PURCHASE: 'GOLD_PURCHASE', EMI_LOAN: 'EMI_LOAN',
};

const PAISE = z.string().regex(/^\d{1,13}$/, 'Enter an amount.');
/** incentives.rules (REQUIRED, the MD's): for each role and source, a fixed amount per case and / or a share of the
 *  amount (basis points); per person per month, nothing below the minimum and nothing above the cap. */
export const incentiveRulesSchema = z.object({
  rules: z.array(z.object({ role: z.enum(ROLES), source: z.enum(INCENTIVE_SOURCES), perCasePaise: PAISE, bps: z.number().int().min(0).max(1_000) }).strict()).max(60),
  minimumPaise: PAISE,
  capPaise: PAISE.nullable(),
}).strict().refine((v) => new Set(v.rules.map((r) => `${r.role}:${r.source}`)).size === v.rules.length, 'One rule per role and source.');
export type IncentiveRules = z.infer<typeof incentiveRulesSchema>;

export interface IncentiveCredit { source: IncentiveSource; amountPaise: bigint; ref: string }
export interface IncentiveResult { lines: { ref: string; source: IncentiveSource; paise: bigint }[]; raw: bigint; total: bigint; note: 'BELOW_MINIMUM' | 'CAPPED' | null }

/** One person's month: each credit by the best-paying rule among their roles; then the minimum and the cap. */
export function computeIncentive(roles: readonly string[], credits: readonly IncentiveCredit[], rules: IncentiveRules): IncentiveResult {
  const lines: IncentiveResult['lines'] = [];
  for (const c of credits) {
    let best = 0n;
    for (const r of rules.rules) {
      if (r.source !== c.source || !roles.includes(r.role)) continue;
      const p = BigInt(r.perCasePaise) + (c.amountPaise * BigInt(r.bps) + 5_000n) / 10_000n;
      if (p > best) best = p;
    }
    if (best > 0n) lines.push({ ref: c.ref, source: c.source, paise: best });
  }
  const raw = lines.reduce((s, l) => s + l.paise, 0n);
  if (raw === 0n) return { lines, raw, total: 0n, note: null };
  if (raw < BigInt(rules.minimumPaise)) return { lines, raw, total: 0n, note: 'BELOW_MINIMUM' };
  if (rules.capPaise !== null && raw > BigInt(rules.capPaise)) return { lines, raw, total: BigInt(rules.capPaise), note: 'CAPPED' };
  return { lines, raw, total: raw, note: null };
}

/** The payroll adjustment label an approved incentive appears under (payroll replaces it on every prepare). */
export const INCENTIVE_PAYROLL_LABEL = 'Incentive (approved)';
