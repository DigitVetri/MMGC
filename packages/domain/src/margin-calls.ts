// Stage 6 · E1 — margin calls (PDF §10.1 step 7). Which band raises a call, the cure level, the days, extensions and what
// happens on a miss are MMGC's answers (6.131, 6.132, 6.135, 6.142–6.144): REQUIRED settings, nothing raised while unset.
// DigitalVetri defaults: the OH approves each notice (DV 6.136); payment, more gold or closing all meet it (DV 6.133);
// both grams of 916 and ₹ are shown (DV 6.134); back below the cure level closes it by itself (DV 6.141); a new call may
// be raised any time the loan crosses again (DV 6.145).
import { z } from 'zod';
import { riskBandOf, topBandOf, type LtvBandsV2 } from './risk';

const bps = z.number().int('Use a whole number').min(1, 'More than 0').max(100_000, 'At most 1000 %');

export const MARGIN_CALL_STATUSES = ['AWAITING_APPROVAL', 'OPEN', 'MET', 'BACK_BELOW', 'LOAN_CLOSED', 'LAPSED', 'CANCELLED'] as const;
export type MarginCallStatus = (typeof MARGIN_CALL_STATUSES)[number];
/** The statuses of a call still running (one per loan). */
export const MARGIN_CALL_LIVE = ['AWAITING_APPROVAL', 'OPEN'] as const;

/** 6.131 — required. */
export const marginCallTriggerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('TOP_BAND') }).strict(),
  z.object({ kind: z.literal('TOP_TWO_BANDS') }).strict(),
  z.object({ kind: z.literal('LTV_AT_LEAST'), ltvBps: bps }).strict(),
], 'Choose which band raises a margin call');
export type MarginCallTrigger = z.infer<typeof marginCallTriggerSchema>;

/** 6.132 — required: the level the customer must bring the loan back below. */
export const marginCallCureSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('SAFE_BAND') }).strict(),
  z.object({ kind: z.literal('LTV_BELOW'), ltvBps: bps }).strict(),
], 'Choose the level a margin call must bring the loan back to');
export type MarginCallCure = z.infer<typeof marginCallCureSchema>;

/** 6.135, 6.142–6.144 — required: the days, who extends by how much, and what follows a miss. */
export const marginCallTermsSchema = z.object({
  deadlineDays: z.number().int().min(1, 'At least 1 day').max(90, 'At most 90 days'),
  extension: z.object({ by: z.enum(['OH', 'MD'], 'Choose who may extend'), maxDays: z.number().int().min(0).max(90) }).strict(),
  onLapse: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('SECOND_NOTICE'), days: z.number().int().min(1).max(90) }).strict(),
    z.object({ kind: z.literal('RECOVERY') }).strict(),
    z.object({ kind: z.literal('MD_DECIDES') }).strict(),
  ], 'Choose what happens when the deadline is missed'),
}).strict();
export type MarginCallTerms = z.infer<typeof marginCallTermsSchema>;

/** DV 6.136 (DigitalVetri suggestion): the OH approves each notice; an MD may switch to automatic once trusted. */
export const marginCallNoticeApprovalSchema = z.enum(['OH_APPROVES', 'AUTOMATIC']);
export const MARGIN_CALL_NOTICE_APPROVAL_DV = 'OH_APPROVES' as const;

/** Does this LTV (of the scope's subject) raise a margin call? */
export function marginCallTriggered(ltvBps: number, trigger: MarginCallTrigger, bands: Pick<LtvBandsV2, 'limitsBps'> | null): boolean {
  if (trigger.kind === 'LTV_AT_LEAST') return ltvBps >= trigger.ltvBps;
  if (!bands) return false;
  const band = riskBandOf(ltvBps, bands);
  const top = topBandOf(bands);
  return trigger.kind === 'TOP_BAND' ? band === top : band >= top - 1;
}

/** The LTV a call must bring the loan below (SAFE_BAND = under the first band limit); null when bands are not set. */
export function cureLtvBps(cure: MarginCallCure, bands: Pick<LtvBandsV2, 'limitsBps'> | null): number | null {
  if (cure.kind === 'LTV_BELOW') return cure.ltvBps;
  return bands ? bands.limitsBps[0]! : null;
}

/**
 * What meets a call (DV 6.133, 6.134): a part payment that brings owed under the cure level, or 916 gold worth enough to
 * do the same (grams, rounded up to the mg, valued as LTV values gold — `valuePerGram916Paise` already less any selling
 * deduction). Under the cure level means owed × 10000 < value × cure, so one paise / one mg more than the exact figure.
 */
export function marginCallRequirement(i: { owedPaise: bigint; valuePaise: bigint; cureBps: number; valuePerGram916Paise: bigint | null }): {
  paymentPaise: bigint; goldMg: bigint | null; goldValuePaise: bigint;
} {
  const cure = BigInt(i.cureBps);
  const maxOwed = (i.valuePaise * cure - 1n) / 10_000n; // the most owed that is still below the cure level
  const paymentPaise = i.owedPaise > maxOwed ? i.owedPaise - maxOwed : 0n;
  // Extra value V so that owed × 10000 < (value + V) × cure.
  const needValue = (i.owedPaise * 10_000n) / cure + 1n;
  const goldValuePaise = needValue > i.valuePaise ? needValue - i.valuePaise : 0n;
  const goldMg = i.valuePerGram916Paise === null || i.valuePerGram916Paise <= 0n ? null
    : goldValuePaise === 0n ? 0n : (goldValuePaise * 1000n + i.valuePerGram916Paise - 1n) / i.valuePerGram916Paise;
  return { paymentPaise, goldMg, goldValuePaise };
}

/** Is the loan back below the cure level? */
export const belowCure = (owedPaise: bigint, valuePaise: bigint, cureBps: number): boolean => owedPaise * 10_000n < valuePaise * BigInt(cureBps);

/** 6.143: may an extension of `days` more be given, `usedDays` already given? */
export function extensionAllowed(terms: MarginCallTerms, usedDays: number, days: number): boolean {
  return days >= 1 && usedDays + days <= terms.extension.maxDays;
}

