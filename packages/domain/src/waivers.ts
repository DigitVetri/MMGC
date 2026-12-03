// Stage 6 · F — waivers (PDF §10.2): the WAIVER request's data, its settings and the checks. What may be waived, the caps
// and who approves by amount are MMGC's answers (6.192–6.196): REQUIRED settings, refused while unset. DigitalVetri
// defaults: reasons (DV 6.199), valid 7 days after approval (DV 6.201), posted with the payment (DV 6.200).
import { z } from 'zod';
import { paiseString, positivePaiseString } from './validators';

/** What a waiver may cover here (principal is never waived; EMI charges come with EMI waivers later). */
export const WAIVER_ITEMS = ['INTEREST', 'PENAL'] as const;
export type WaiverItem = (typeof WAIVER_ITEMS)[number];
export const WAIVER_REASONS = ['HARDSHIP', 'FAMILY_DEATH_ILLNESS', 'MMGC_ERROR', 'GOODWILL', 'SETTLEMENT', 'OTHER'] as const;
export type WaiverReason = (typeof WAIVER_REASONS)[number];

/** 6.192, 6.195, 6.196 — required (no default). */
export const waiverLimitsSchema = z.object({
  items: z.array(z.enum(WAIVER_ITEMS)).min(1, 'Choose what may be waived').max(WAIVER_ITEMS.length),
  /** Most of what is due on one loan that may be waived, in basis points (10000 = all of it); null = no limit beyond the approvals. */
  maxShareOfDueBps: z.number().int().min(1).max(10_000).nullable(),
  /** Most waived for one customer in 365 days; null = no limit. */
  maxPerCustomerYearPaise: positivePaiseString.nullable(),
}).strict();
export type WaiverLimits = z.infer<typeof waiverLimitsSchema>;

/** 6.194 — required (no default): the OH approves up to this amount, an MD above. */
export const waiverApprovalsSchema = z.object({ ohMaxPaise: paiseString }).strict();
export type WaiverApprovals = z.infer<typeof waiverApprovalsSchema>;

/** DV 6.201 (DigitalVetri suggestion): an approved waiver not used with a payment lapses after this many days. */
export const waiverValiditySchema = z.number().int().min(1).max(60);
export const WAIVER_VALIDITY_DV = 7;

export const waiverRequestDataSchema = z.object({
  loanId: z.uuid(),
  interestPaise: paiseString,
  penalPaise: paiseString,
  reason: z.enum(WAIVER_REASONS),
  note: z.string().trim().max(500).nullable(),
  /** What was due when it was asked (for the approver; the posting re-checks against the dues on the payment's day). */
  dueInterestPaise: paiseString,
  duePenalPaise: paiseString,
}).strict()
  .refine((d) => BigInt(d.interestPaise) + BigInt(d.penalPaise) > 0n, { message: 'A waiver must be for more than zero.', path: ['interestPaise'] })
  .refine((d) => d.reason !== 'OTHER' || (d.note ?? '').length >= 3, { message: 'Write a note for "Other".', path: ['note'] });
export type WaiverRequestData = z.infer<typeof waiverRequestDataSchema>;

/** The checks a waiver request must pass (pure): items allowed, not more than due, the share cap, the yearly cap. */
export function waiverProblems(
  w: { interestPaise: bigint; penalPaise: bigint }, due: { interestPaise: bigint; penalPaise: bigint }, limits: WaiverLimits, waivedThisYearPaise: bigint,
): string[] {
  const out: string[] = [];
  if (w.interestPaise > 0n && !limits.items.includes('INTEREST')) out.push('Interest may not be waived.');
  if (w.penalPaise > 0n && !limits.items.includes('PENAL')) out.push('Penal interest may not be waived.');
  if (w.interestPaise > due.interestPaise) out.push('More interest than is due.');
  if (w.penalPaise > due.penalPaise) out.push('More penal interest than is due.');
  const total = w.interestPaise + w.penalPaise;
  if (limits.maxShareOfDueBps !== null) {
    const cap = ((due.interestPaise + due.penalPaise) * BigInt(limits.maxShareOfDueBps)) / 10_000n;
    if (total > cap) out.push('More than the share of the dues that may be waived on one loan.');
  }
  if (limits.maxPerCustomerYearPaise !== null && waivedThisYearPaise + total > BigInt(limits.maxPerCustomerYearPaise)) {
    out.push('More than may be waived for one customer in a year.');
  }
  return out;
}
