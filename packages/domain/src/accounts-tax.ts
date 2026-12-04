// Stage 8 · E — TDS on vendor payments and unusual-pattern flags (PDF §13.3: "TDS deducted at the configured rate";
// "flags for unusual patterns such as repeated cash just under limits"; "The exact rules are set with MMGC's chartered
// accountant").
import { z } from 'zod';

const paise = z.string().regex(/^(0|[1-9][0-9]{0,14})$/, 'Enter the amount');
const bps = z.number().int().min(0).max(10_000);

/**
 * tds.payments (REQUIRED, 8#13 — set with the CA): the TDS sections MMGC deducts on vendor payments. A payment is taxed
 * when it is above the single-bill threshold, or when the vendor's payments this financial year (April–March) including
 * it go above the yearly threshold; at the PAN rate, or the no-PAN rate when the vendor has no PAN. Rounded to the rupee.
 */
export const tdsSectionSchema = z.object({
  code: z.string().trim().min(2).max(12), label: z.string().trim().min(2).max(80), rateBps: bps, noPanRateBps: bps,
  singleBillAbovePaise: paise.nullable(), yearlyAbovePaise: paise.nullable(),
}).strict();
export const tdsPaymentsSchema = z.object({ sections: z.array(tdsSectionSchema).min(1).max(20) }).strict()
  .refine((v) => new Set(v.sections.map((s) => s.code.toUpperCase())).size === v.sections.length, { message: 'Each section once' });
export type TdsSection = z.infer<typeof tdsSectionSchema>;
export type TdsPayments = z.infer<typeof tdsPaymentsSchema>;

/** TDS on one payment (paise, rounded to the nearest rupee). */
export function tdsForPayment(amountPaise: bigint, s: TdsSection, o: { fyPaidBeforePaise: bigint; hasPan: boolean }): bigint {
  const single = s.singleBillAbovePaise === null ? null : BigInt(s.singleBillAbovePaise);
  const yearly = s.yearlyAbovePaise === null ? null : BigInt(s.yearlyAbovePaise);
  const taxed = (single === null && yearly === null) || (single !== null && amountPaise > single) || (yearly !== null && o.fyPaidBeforePaise + amountPaise > yearly);
  if (!taxed) return 0n;
  const raw = amountPaise * BigInt(o.hasPan ? s.rateBps : s.noPanRateBps);
  const rupees = (raw + 500_000n) / 1_000_000n; // ÷ 10,000 (bps) ÷ 100 (to rupees), half up
  return rupees * 100n;
}

/** compliance.flagRules (internal default, DV 8.227): repeated cash just under the limit. */
export const complianceFlagRulesSchema = z.object({
  structuring: z.object({ withinPct: z.number().int().min(1).max(50), windowDays: z.number().int().min(1).max(90), minCount: z.number().int().min(2).max(20) }).strict(),
}).strict();
export type ComplianceFlagRules = z.infer<typeof complianceFlagRulesSchema>;
export const COMPLIANCE_FLAG_RULES_DEFAULT: ComplianceFlagRules = { structuring: { withinPct: 10, windowDays: 7, minCount: 2 } };

/** Is a cash amount "just under" the limit (below it, and within withinPct % of it)? */
export function justUnder(amountPaise: bigint, limitPaise: bigint, withinPct: number): boolean {
  return amountPaise < limitPaise && amountPaise * 100n >= limitPaise * BigInt(100 - withinPct);
}

const addDaysIso = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * Repeated cash just under the limit: among one customer's cash payments (sorted by date), each run of at least
 * minCount amounts just under the limit within windowDays (counted from the first) is one window; the next window starts
 * after it.
 */
export function findStructuring<T extends { date: string; amountPaise: bigint }>(rows: readonly T[], limitPaise: bigint, r: ComplianceFlagRules['structuring']): T[][] {
  const near = rows.filter((x) => justUnder(x.amountPaise, limitPaise, r.withinPct));
  const out: T[][] = [];
  for (let i = 0; i < near.length; i++) {
    const end = addDaysIso(near[i]!.date, r.windowDays - 1);
    const win = near.filter((x, j) => j >= i && x.date <= end);
    if (win.length < r.minCount) continue;
    out.push(win);
    i += win.length - 1;
  }
  return out;
}
