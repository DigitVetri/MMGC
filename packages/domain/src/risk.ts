// Stage 6 · live gold value (PDF §9.1) — pure risk maths: risk bands, the "owed" of an LTV, a customer's LTV, band moves
// and the gold-fall stress test. Every rule MMGC has not stated is a setting (ltv.bands, risk.ltvBasis, risk.ltvScope —
// REQUIRED, no default); this file only computes.
import { z } from 'zod';
import { computeLtvBps } from './ltv';
import { divHalfUp } from './money';

const limitBps = z.number().int('Use a whole number of basis points').min(1, 'More than 0').max(100_000, 'At most 1000 %');
const label = z.string().trim().min(1, 'Name the band').max(30, 'At most 30 characters');

/**
 * `ltv.bands` (v2, PO 1 Dec): 3 or 4 ascending upper limits → 4 or 5 bands, each named. Band i holds LTVs below limit i;
 * the last band holds everything at or above the last limit.
 */
export const ltvBandsSchemaV2 = z.object({
  limitsBps: z.array(limitBps).min(3, 'Give 3 or 4 limits').max(4, 'Give 3 or 4 limits'),
  labels: z.array(label),
}).refine((b) => b.limitsBps.every((l, i) => i === 0 || l > b.limitsBps[i - 1]!), { message: 'Each limit must be above the one before', path: ['limitsBps'] })
  .refine((b) => b.labels.length === b.limitsBps.length + 1, { message: 'Name every band (one more name than limits)', path: ['labels'] });
export type LtvBandsV2 = z.output<typeof ltvBandsSchemaV2>;

/** Offered on the settings screen; neither is preselected (the MD picks one or types their own). */
export const LTV_BAND_PRESETS = {
  /** PO 1 Dec: <90 · 90–100 · 100–105 · 105–110 · 110+. */
  PO_FIVE: { limitsBps: [9000, 10_000, 10_500, 11_000], labels: ['Safe', 'Watch', 'High', 'Critical', 'Very critical'] },
  /** PDF §9.1: Safe · 85 · 90 · 95. */
  PDF_FOUR: { limitsBps: [8500, 9000, 9500], labels: ['Safe', 'Watch', 'High', 'Critical'] },
} as const satisfies Record<string, LtvBandsV2>;

/** The band index (0 = safest) of an LTV. 9000 bps with limits [9000, …] is band 1: a limit belongs to the band above it. */
export function riskBandOf(ltvBps: number, bands: Pick<LtvBandsV2, 'limitsBps'>): number {
  const i = bands.limitsBps.findIndex((l) => ltvBps < l);
  return i === -1 ? bands.limitsBps.length : i;
}

/** The top band's index (the one that alerts the OH and the MDs). */
export const topBandOf = (bands: Pick<LtvBandsV2, 'limitsBps'>): number => bands.limitsBps.length;

/** `risk.ltvBasis` (REQUIRED): what "owed" means in LTV, and an optional cut from the gold's value for the cost of selling it. */
export const ltvBasisSchema = z.object({
  owed: z.enum(['PRINCIPAL_ONLY', 'PRINCIPAL_INTEREST_PENAL', 'ALL_INCLUDING_CHARGES'], 'Choose what counts as owed'),
  sellingDeductionBps: z.number().int().min(0, 'Not below 0').max(5000, 'At most 50 %'),
});
export type LtvBasis = z.output<typeof ltvBasisSchema>;

/** `risk.ltvScope` (REQUIRED): which LTV drives bands, tasks and margin calls (both are always computed and stored). */
export const ltvScopeSchema = z.enum(['EACH_LOAN', 'CUSTOMER_TOTAL'], 'Choose per loan or per customer');
export type LtvScope = z.output<typeof ltvScopeSchema>;

export type OwedBucket = 'PRINCIPAL' | 'INTEREST' | 'PENAL' | 'FEES';

/** What a loan owes for LTV: its outstanding buckets (3b dues) summed per the basis. */
export function owedFor(outstanding: readonly { bucket: OwedBucket; paise: bigint }[], basis: Pick<LtvBasis, 'owed'>): bigint {
  const take: Record<LtvBasis['owed'], readonly OwedBucket[]> = {
    PRINCIPAL_ONLY: ['PRINCIPAL'],
    PRINCIPAL_INTEREST_PENAL: ['PRINCIPAL', 'INTEREST', 'PENAL'],
    ALL_INCLUDING_CHARGES: ['PRINCIPAL', 'INTEREST', 'PENAL', 'FEES'],
  };
  return outstanding.filter((o) => take[basis.owed].includes(o.bucket)).reduce((a, o) => a + o.paise, 0n);
}

/** The gold's value for LTV: market value less the selling deduction. ₹1,00,000 with 2 % → ₹98,000. */
export function valueForLtv(marketValuePaise: bigint, basis: Pick<LtvBasis, 'sellingDeductionBps'>): bigint {
  return marketValuePaise - divHalfUp(marketValuePaise * BigInt(basis.sellingDeductionBps), 10_000n);
}

/**
 * A customer's LTV: Σ owed ÷ Σ value over loans whose value is known; null when none is. Loans of unknown value are left
 * out of both sides (they are listed for correction, DV 6.005).
 */
export function customerLtv(loans: readonly { valuePaise: bigint | null; owedPaise: bigint }[]): number | null {
  const known = loans.filter((l) => l.valuePaise !== null);
  if (known.length === 0) return null;
  return computeLtvBps(known.reduce((a, l) => a + l.owedPaise, 0n), known.reduce((a, l) => a + l.valuePaise!, 0n));
}

export type BandMove = 'UP' | 'DOWN' | 'SAME' | 'FIRST' | 'NONE';

/** How a subject's band moved: FIRST = had no band before; NONE = has no band now (bands unset or value unknown). */
export function bandMove(previous: number | null, next: number | null): BandMove {
  if (next === null) return 'NONE';
  if (previous === null) return 'FIRST';
  return next > previous ? 'UP' : next < previous ? 'DOWN' : 'SAME';
}

/**
 * The gold-fall test (PDF §9.1: 5 / 10 / 15 %, any % DV 6.025): each loan's LTV if the gold were worth `fallBps` less, and
 * its band then. 100 000 owed on 1 25 000 of gold = 8000 bps; a 10 % fall → 1 12 500 → 8889 bps.
 */
export function stressTest(
  loans: readonly { loanId: string; valuePaise: bigint; owedPaise: bigint }[], fallBps: number, bands: Pick<LtvBandsV2, 'limitsBps'> | null,
): { loanId: string; ltvBps: number | null; band: number | null; stressedLtvBps: number | null; stressedBand: number | null }[] {
  if (!Number.isInteger(fallBps) || fallBps < 1 || fallBps > 9_999) throw new RangeError('The fall must be between 0.01 % and 99.99 %');
  return loans.map((l) => {
    const ltvBps = computeLtvBps(l.owedPaise, l.valuePaise);
    const fallen = l.valuePaise - divHalfUp(l.valuePaise * BigInt(fallBps), 10_000n);
    const stressedLtvBps = computeLtvBps(l.owedPaise, fallen);
    return {
      loanId: l.loanId, ltvBps, stressedLtvBps,
      band: bands && ltvBps !== null ? riskBandOf(ltvBps, bands) : null,
      stressedBand: bands && stressedLtvBps !== null ? riskBandOf(stressedLtvBps, bands) : null,
    };
  });
}

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time like 10:00');
/**
 * `risk.operations` — DigitalVetri defaults (editable, move no money): the time by which a gold rate must be approved
 * (DV 6.009: 10:00; after it yesterday's rate stays and the MDs are told), the nightly revaluation (DV 6.011) and how often an
 * open band task is repeated while no action is logged (DV 6.021: every 3 days).
 */
export const riskOperationsSchema = z.object({
  rateMissingAlertAt: hhmm,
  nightlyRevaluationAt: hhmm,
  bandTaskRepeatDays: z.number().int().min(1, 'At least 1 day').max(30, 'At most 30 days'),
});
export const RISK_OPERATIONS_DV = { rateMissingAlertAt: '10:00', nightlyRevaluationAt: '23:30', bandTaskRepeatDays: 3 } as const satisfies z.input<typeof riskOperationsSchema>;

/** Why a revaluation ran (spec §3): a rate was approved, the nightly run, or someone asked. */
export const REVALUATION_TRIGGERS = ['RATE_APPROVED', 'NIGHTLY', 'MANUAL'] as const;
export type RevaluationTrigger = (typeof REVALUATION_TRIGGERS)[number];
/** Why an open band task closed. */
export const BAND_TASK_CLOSE_REASONS = ['MOVED_DOWN', 'MOVED_UP', 'ACTION_LOGGED', 'LOAN_CLOSED', 'SCOPE_CHANGED'] as const;
export type BandTaskCloseReason = (typeof BAND_TASK_CLOSE_REASONS)[number];
export const BAND_SUBJECT_KINDS = ['LOAN', 'CUSTOMER'] as const;
export type BandSubjectKind = (typeof BAND_SUBJECT_KINDS)[number];

// ---------------------------------------------------------------- Stage 6 · B: the collector's morning list

/** Why a customer is on today's list (C adds PROMISE / BROKEN / CALL_BACK rows). */
export const LIST_REASONS = ['DUE', 'OVERDUE', 'BAND', 'PROMISE', 'BROKEN', 'CALL_BACK'] as const;
export type ListReason = (typeof LIST_REASONS)[number];

/** DV 6.092–6.098: the morning list (DigitalVetri defaults, MD may change). */
export const collectionListSchema = z.object({
  readyBy: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time like 08:00'),
  joinAfterDueDays: z.number().int().min(0).max(90),
  emiJoinAfterDays: z.number().int().min(0).max(90),
  capPerCollector: z.number().int().min(1).max(500),
  contactEveryDays: z.number().int().min(1).max(60),
  visitAfterCalls: z.number().int().min(1).max(20),
  visitAfterDays: z.number().int().min(1).max(365),
  weights: z.object({ amountPct: z.number().int().min(0).max(100), daysPct: z.number().int().min(0).max(100), ltvPct: z.number().int().min(0).max(100) }).strict()
    .refine((w) => w.amountPct + w.daysPct + w.ltvPct === 100, 'The three weights must add up to 100'),
}).strict();
export type CollectionListSettings = z.infer<typeof collectionListSchema>;
export const COLLECTION_LIST_DV: CollectionListSettings = {
  readyBy: '08:00', joinAfterDueDays: 1, emiJoinAfterDays: 3, capPerCollector: 40, contactEveryDays: 7, visitAfterCalls: 3, visitAfterDays: 30,
  weights: { amountPct: 34, daysPct: 33, ltvPct: 33 },
};

export interface ScoreInput { key: string; amountPaise: bigint; daysOverdue: number; ltvBps: number | null }

/**
 * DV 6.094 / 6.095: a 0–10 000 risk score. Each part is the customer's value over the day's largest (amount, days, LTV);
 * weighted by the settings. A customer with no gold LTV (non-gold loans only) is scored on amount and days, their weights
 * scaled up to 100. Pure; the list sorts by score, highest first (ties: more days, then the key).
 */
export function riskScores(rows: readonly ScoreInput[], w: CollectionListSettings['weights']): Map<string, { scoreBps: number; amountPart: number; daysPart: number; ltvPart: number | null }> {
  const maxA = rows.reduce((m, r) => (r.amountPaise > m ? r.amountPaise : m), 0n);
  const maxD = rows.reduce((m, r) => Math.max(m, r.daysOverdue), 0);
  const maxL = rows.reduce((m, r) => Math.max(m, r.ltvBps ?? 0), 0);
  const out = new Map<string, { scoreBps: number; amountPart: number; daysPart: number; ltvPart: number | null }>();
  for (const r of rows) {
    const a = maxA > 0n ? Number((r.amountPaise * 10_000n) / maxA) : 0;
    const d = maxD > 0 ? Math.round((r.daysOverdue * 10_000) / maxD) : 0;
    const l = r.ltvBps === null ? null : maxL > 0 ? Math.round((r.ltvBps * 10_000) / maxL) : 0;
    const score = l === null
      ? (w.amountPct + w.daysPct === 0 ? 0 : Math.round((a * w.amountPct + d * w.daysPct) / (w.amountPct + w.daysPct)))
      : Math.round((a * w.amountPct + d * w.daysPct + l * w.ltvPct) / 100);
    out.set(r.key, { scoreBps: score, amountPart: a, daysPart: d, ltvPart: l });
  }
  return out;
}
