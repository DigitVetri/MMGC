// Stage 7 · A — IPM members, institutions and rate cards (spec §2.1, §2.2; PDF §2.1, §7.6, §17).
// An IPM member is the person in whose name MMGC pledges gold with banks, NBFCs and pawn brokers. Pledging is regulated
// (PDF §17): nothing is pledged until an MD records `pledging.enabled` on the advisor's word.
import { z } from 'zod';
import { paiseString, positivePaiseString } from './validators';

/** Who or what a request is about (Stage 7 widens the workflow: approvals without a customer). */
export const REQUEST_SUBJECT_TYPES = ['CUSTOMER', 'INVESTOR', 'PLEDGE', 'IPM_MEMBER', 'INSTITUTION', 'PAYOUT_RUN'] as const;
export type RequestSubjectType = (typeof REQUEST_SUBJECT_TYPES)[number];

export const INSTITUTION_TYPES = ['BANK', 'NBFC', 'PAWN_BROKER'] as const;
export type InstitutionType = (typeof INSTITUTION_TYPES)[number];

/** PROPOSED: entered by the Banker, waiting for the approval of adding it; ACTIVE; STOPPED (OH or MD, at once — DV 7.040 / 7.048). */
export const IPM_MEMBER_STATUSES = ['PROPOSED', 'ACTIVE', 'STOPPED'] as const;
export type IpmMemberStatus = (typeof IPM_MEMBER_STATUSES)[number];
export const INSTITUTION_STATUSES = ['PROPOSED', 'ACTIVE', 'STOPPED'] as const;
export type InstitutionStatus = (typeof INSTITUTION_STATUSES)[number];
/** DV 7.047: an MD marks an institution preferred or to avoid (the optimiser ranks by it). */
export const INSTITUTION_FLAGS = ['NORMAL', 'PREFERRED', 'AVOID'] as const;
export type InstitutionFlag = (typeof INSTITUTION_FLAGS)[number];

const bps = (max = 100_000) => z.number().int().min(0).max(max);
const note = z.string().trim().min(3, 'Write a few words').max(1000);

// ------------------------------------------------------------------ settings (REQUIRED, no default — spec §7)

/** pledging.enabled (S7-Q1, PDF §17): whether MMGC re-pledges at all, with which kinds of lender, on whose advice. */
export const pledgingEnabledSchema = z.object({
  enabled: z.boolean(),
  allowedInstitutionTypes: z.array(z.enum(INSTITUTION_TYPES)).max(3),
  advisorNote: note,
}).refine((v) => !v.enabled || v.allowedInstitutionTypes.length > 0, { message: 'Choose at least one kind of lender', path: ['allowedInstitutionTypes'] });
export type PledgingEnabled = z.infer<typeof pledgingEnabledSchema>;

/**
 * ipm.approvals (7#8): who approves adding a member or raising a limit — the IPM_MEMBER_CHANGE chain reads these
 * amounts (the member's total cap): the OH up to `ohMaxPaise`, one MD up to `oneMdMaxPaise`, both MDs above. A cut of a
 * limit either goes through the same chain or is made at once by the OH or an MD.
 */
export const ipmApprovalsSchema = z.object({
  ohMaxPaise: paiseString,
  oneMdMaxPaise: paiseString,
  cutLimit: z.enum(['SAME_AS_RAISE', 'IMMEDIATE_BY_OH_OR_MD']),
}).refine((v) => BigInt(v.oneMdMaxPaise) >= BigInt(v.ohMaxPaise), { message: 'One MD\'s limit is at least the OH\'s', path: ['oneMdMaxPaise'] });
export type IpmApprovals = z.infer<typeof ipmApprovalsSchema>;

// ------------------------------------------------------------------ members

/**
 * The member's fee (PO, v6 stage7 item 7 — type and rate per person; 7#10) with its TDS. null on the member = not set
 * yet: no fee accrues and the MD is told.
 */
export const IPM_FEE_TYPES = ['NONE', 'MONTHLY_FIXED', 'PERCENT_PA_OF_PLEDGED', 'ONCE_PERCENT_OF_PLEDGE'] as const;
export type IpmFeeType = (typeof IPM_FEE_TYPES)[number];
export const ipmFeeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('NONE') }),
  z.object({ type: z.literal('MONTHLY_FIXED'), amountPaise: positivePaiseString, tds: z.object({ section: z.string().trim().min(2).max(20), rateBps: bps(10_000), thresholdPaise: paiseString }).nullable() }),
  z.object({ type: z.literal('PERCENT_PA_OF_PLEDGED'), rateBps: bps(10_000).refine((v) => v > 0, 'More than 0 %'), tds: z.object({ section: z.string().trim().min(2).max(20), rateBps: bps(10_000), thresholdPaise: paiseString }).nullable() }),
  z.object({ type: z.literal('ONCE_PERCENT_OF_PLEDGE'), rateBps: bps(10_000).refine((v) => v > 0, 'More than 0 %'), tds: z.object({ section: z.string().trim().min(2).max(20), rateBps: bps(10_000), thresholdPaise: paiseString }).nullable() }),
]);
export type IpmFee = z.infer<typeof ipmFeeSchema>;

/** A member's limits (7#13): the most outstanding in their name, and at any one institution. */
export const ipmLimitsSchema = z.object({
  outstandingCapPaise: positivePaiseString,
  perInstitutionCapPaise: positivePaiseString,
}).refine((v) => BigInt(v.perInstitutionCapPaise) <= BigInt(v.outstandingCapPaise), { message: 'Not more than the total limit', path: ['perInstitutionCapPaise'] });
export type IpmLimits = z.infer<typeof ipmLimitsSchema>;

/** IPM_MEMBER_CHANGE request data: adding a member, or new limits / fee for one (the request amount = the total cap). */
export const ipmMemberChangeDataSchema = z.object({
  memberId: z.uuid(),
  kind: z.enum(['ADD', 'CHANGE']),
  limits: ipmLimitsSchema,
  fee: ipmFeeSchema,
  reason: note,
});
export type IpmMemberChangeData = z.infer<typeof ipmMemberChangeDataSchema>;

/** DV 7.042: KYC and the agreement are checked again every 12 months. */
export const IPM_REVIEW_MONTHS = 12;

/** True when the new terms only cut (both caps not higher, fee unchanged) — `ipm.approvals.cutLimit` may apply at once. */
export function isLimitCut(before: IpmLimits | null, after: IpmLimits, feeBefore: IpmFee | null, feeAfter: IpmFee): boolean {
  if (!before) return false;
  return BigInt(after.outstandingCapPaise) <= BigInt(before.outstandingCapPaise)
    && BigInt(after.perInstitutionCapPaise) <= BigInt(before.perInstitutionCapPaise)
    && JSON.stringify(feeBefore) === JSON.stringify(feeAfter);
}

// ------------------------------------------------------------------ rate cards (7#12, 6#34; Banker proposes, an MD approves — DV 7.053)

/** How the institution works out what it lends (7#12): ₹ per gram by purity, or a share of the gold's value. */
export const RATE_CARD_VALUATION_METHODS = ['PER_GRAM_BY_PURITY', 'PERCENT_OF_VALUE'] as const;
/** How the institution charges interest (the pledge accrual follows it — B). */
export const PLEDGE_INTEREST_METHODS = ['SIMPLE_DAILY_365', 'SIMPLE_DAILY_360', 'MONTHLY_FLAT', 'MONTHLY_COMPOUND'] as const;
export type PledgeInterestMethod = (typeof PLEDGE_INTEREST_METHODS)[number];
/** 6#34: what the institution does when its margin is not met. */
export const MARGIN_RULE_ACTIONS = ['AUCTION_NOTICE', 'PENAL_INTEREST', 'DEMAND_REPAYMENT', 'OTHER'] as const;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time like 15:30');

export const rateCardTermsSchema = z.object({
  valuation: z.discriminatedUnion('method', [
    z.object({ method: z.literal('PER_GRAM_BY_PURITY'), perGramPaise: z.record(z.string().regex(/^\d{3}$/), positivePaiseString).refine((r) => Object.keys(r).length > 0, 'At least one purity') }),
    z.object({ method: z.literal('PERCENT_OF_VALUE'), percentBps: bps(10_000).refine((v) => v > 0, 'More than 0 %') }),
  ]),
  minPerPledgePaise: paiseString,
  maxPerPledgePaise: positivePaiseString.nullable(),
  perPersonCapPaise: positivePaiseString.nullable(),
  tenuresDays: z.array(z.number().int().min(1).max(3650)).min(1, 'At least one tenure').max(12),
  interest: z.object({ method: z.enum(PLEDGE_INTEREST_METHODS), rateBpsPerYear: bps(10_000).refine((v) => v > 0, 'More than 0 %'), minimumDays: z.number().int().min(0).max(365) }),
  penalRateBpsPerYear: bps(10_000),
  otherChargesPaise: paiseString,
  partRelease: z.boolean(),
  earlyReleaseChargeBps: bps(10_000),
  latestPledgeTime: hhmm,
  latestReleaseTime: hhmm,
  refusedJewels: z.array(z.string().trim().min(2).max(60)).max(30),
  marginRule: z.object({
    maxLoanToValueBps: bps(10_000).refine((v) => v > 0, 'More than 0 %'),
    topUpDays: z.number().int().min(0).max(90),
    ifNotMet: z.enum(MARGIN_RULE_ACTIONS),
    note: z.string().trim().max(500).nullable(),
  }).nullable(),
}).refine((v) => v.maxPerPledgePaise === null || BigInt(v.maxPerPledgePaise) >= BigInt(v.minPerPledgePaise), { message: 'Not below the minimum', path: ['maxPerPledgePaise'] });
export type RateCardTerms = z.infer<typeof rateCardTermsSchema>;
