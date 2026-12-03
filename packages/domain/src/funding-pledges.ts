// Stage 7 · B — pledges: MMGC's gold (customers' lots and its own stock) pledged with an institution in an IPM member's
// name (PDF §7.6). The rules MMGC has not given are REQUIRED settings with no default (spec §7); the interest MMGC owes
// accrues daily by the rate card's method (PDF §13.1 "accrues daily, so the true cost of funds is always known").
import { z } from 'zod';
import { addDays } from './dates';
import { addMonthsClamped } from './interest-math';
import { divHalfUp } from './money';
import { PLEDGE_INTEREST_METHODS, type PledgeInterestMethod } from './funding-ipm';

/** DRAFT (proposed, its PLEDGE request open) → APPROVED → DELIVERING → ACTIVE (money in) → RELEASING → RELEASED; CANCELLED before delivery. */
export const PLEDGE_STATUSES = ['DRAFT', 'APPROVED', 'DELIVERING', 'ACTIVE', 'RELEASING', 'RELEASED', 'CANCELLED'] as const;
export type PledgeStatus = (typeof PLEDGE_STATUSES)[number];

export const PLEDGE_EVENT_KINDS = [
  'RECEIPT_RECORDED', 'RECEIPT_CONFIRMED', 'MONEY_IN', 'INTEREST_ACCRUED', 'INTEREST_PAID', 'RELEASE_PAID', 'RELEASE_CONFIRMED', 'RETURNED', 'CANCELLED',
] as const;
export type PledgeEventKind = (typeof PLEDGE_EVENT_KINDS)[number];

export const PLEDGE_RATE_SOURCES = ['CARD', 'OVERRIDE'] as const;

/** DV 7.096: an approved pledge not delivered within 3 days lapses. */
export const PLEDGE_APPROVAL_LAPSE_DAYS = 3;
/** DV 7.100–7.102: the institution may lend up to 5 % less than proposed without an MD. */
export const PLEDGE_AMOUNT_GAP_BPS = 500;

const paise = z.string().regex(/^\d{1,15}$/, 'Whole paise');
const positivePaise = paise.refine((v) => BigInt(v) > 0n, 'More than ₹0');
const bps = (max: number) => z.number().int().min(0).max(max);

/** S7-Q2: may a customer's lot be pledged at all, and on what consent (the agreement's clause, or a signed consent on file). */
export const pledgingConsentRuleSchema = z.object({
  customerLots: z.enum(['AGREEMENT_COVERS', 'SEPARATE_CONSENT', 'NEVER']),
}).strict();
export type PledgingConsentRule = z.infer<typeof pledgingConsentRuleSchema>;

/** 7#3: how much may be borrowed on a customer's lot against what the customer owes on it. */
export const pledgingCapVsDuesSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('NEVER_MORE_THAN_OWED') }).strict(),
  z.object({ mode: z.literal('PERCENT_OF_OWED'), percentBps: bps(20_000).refine((v) => v > 0, 'More than 0 %') }).strict(),
  z.object({ mode: z.literal('NO_CAP') }).strict(),
]);
export type PledgingCapVsDues = z.infer<typeof pledgingCapVsDuesSchema>;

/** 7#15: who approves a pledge and a release (amount = the pledge amount); a customer-closing release may need only the closing's approval. */
export const pledgingApprovalLimitsSchema = z.object({
  pledge: z.object({ ohMaxPaise: paise, oneMdMaxPaise: paise }).strict(),
  release: z.object({ ohMaxPaise: paise, oneMdMaxPaise: paise }).strict(),
  closingRelease: z.enum(['CLOSING_APPROVAL_IS_ENOUGH', 'OWN_APPROVAL']),
  maxCustomersPerPledge: z.number().int().min(1).max(100),
}).strict().refine((v) => BigInt(v.pledge.oneMdMaxPaise) >= BigInt(v.pledge.ohMaxPaise) && BigInt(v.release.oneMdMaxPaise) >= BigInt(v.release.ohMaxPaise),
  { message: 'One MD\'s limit is not below the OH\'s', path: ['pledge'] });
export type PledgingApprovalLimits = z.infer<typeof pledgingApprovalLimitsSchema>;

/** 7#16: who carries the gold and by when it must be back in the locker after a release. */
export const pledgingCarriersSchema = z.object({
  mode: z.enum(['RUNNER_ALONE', 'RUNNER_PLUS_MEMBER', 'TWO_STAFF']),
  backInLockerBy: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time like 17:30'),
}).strict();
export type PledgingCarriers = z.infer<typeof pledgingCarriersSchema>;

/** S7-Q6: where the institution's money comes in. CASH only when funding.cashAllowed (not built yet — refused). */
export const pledgingMoneyRouteSchema = z.object({
  into: z.enum(['MEMBER_THEN_MMGC_SAME_DAY', 'MMGC_BANK', 'CASH']),
}).strict();
export type PledgingMoneyRoute = z.infer<typeof pledgingMoneyRouteSchema>;

/** S7-Q4 (the CA): whose loan the borrowed money is in MMGC's books. Until set, no pledge posting (the pledge stays DELIVERING). */
export const pledgingAccountingSchema = z.object({
  borrowedAs: z.enum(['LOAN_FROM_MEMBER', 'LOAN_FROM_INSTITUTION']),
}).strict();
export type PledgingAccounting = z.infer<typeof pledgingAccountingSchema>;

/** 7#18 / 7#19: a customer closing whose gold is pledged — pays first?, back within N working days, who bears the early-release charge. */
export const pledgingClosingReturnSchema = z.object({
  workingDays: z.number().int().min(0).max(30),
  customerPaysFirst: z.enum(['ALWAYS', 'SELECTED']),
  earlyReleaseChargeBorneBy: z.enum(['MMGC', 'CUSTOMER']),
}).strict();
export type PledgingClosingReturn = z.infer<typeof pledgingClosingReturnSchema>;

// ---------------------------------------------------------------- accrual (pure)

export interface PledgeInterestTerms {
  principalPaise: bigint;
  rateBpsPerYear: number;
  method: PledgeInterestMethod;
  /** Interest is never less than this many days' worth (the rate card's minimum). */
  minimumDays: number;
  /** The day the money came in (interest runs from here). */
  startDate: string;
}

const isoDays = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86_400_000;
/** Whole days from `from` to `to` (negative when `to` is earlier). */
export const pledgeDaysBetween = (from: string, to: string): number => isoDays(to) - isoDays(from);

/**
 * What MMGC would owe the institution in interest if it released the pledge on `asOf` (paise, half-up), by method:
 * - SIMPLE_DAILY_365 / _360: P × rate × days / 365 (360);
 * - MONTHLY_FLAT: a full month's interest (P × rate / 12) for every month started;
 * - MONTHLY_COMPOUND: interest added to the balance at each whole month; the days after it simple on that balance (/365).
 * Days = asOf − start, never fewer than the minimum days (a release on the start day still owes the minimum).
 * The daily accrual posts the difference between this and what is already payable (the same "recognise the difference"
 * rule as loan interest), so rounding never accumulates.
 */
export function pledgeInterestOwed(t: PledgeInterestTerms, asOf: string): bigint {
  if (!PLEDGE_INTEREST_METHODS.includes(t.method)) throw new RangeError(`Unknown pledge interest method ${t.method}`);
  const elapsed = pledgeDaysBetween(t.startDate, asOf);
  if (elapsed < 0) return 0n;
  const days = Math.max(elapsed, t.minimumDays);
  if (days === 0) return 0n;
  const p = t.principalPaise;
  const r = BigInt(t.rateBpsPerYear);
  const end = addDays(t.startDate, days);
  switch (t.method) {
    case 'SIMPLE_DAILY_365': return divHalfUp(p * r * BigInt(days), 10_000n * 365n);
    case 'SIMPLE_DAILY_360': return divHalfUp(p * r * BigInt(days), 10_000n * 360n);
    case 'MONTHLY_FLAT': {
      let months = 0;
      while (addMonthsClamped(t.startDate, months) < end) months++;
      return divHalfUp(p * r * BigInt(months), 10_000n * 12n);
    }
    case 'MONTHLY_COMPOUND': {
      let bal = p;
      let m = 0;
      while (addMonthsClamped(t.startDate, m + 1) <= end) { bal += divHalfUp(bal * r, 10_000n * 12n); m++; }
      const rest = pledgeDaysBetween(addMonthsClamped(t.startDate, m), end);
      return bal + divHalfUp(bal * r * BigInt(rest), 10_000n * 365n) - p;
    }
  }
}

/** The rate a pledge carries: the rate card's, or an override with a reason (audited). */
export function pledgeRateOf(cardRateBps: number, overrideBps: number | null): { rateBpsPerYear: number; source: 'CARD' | 'OVERRIDE' } {
  return overrideBps === null || overrideBps === cardRateBps ? { rateBpsPerYear: cardRateBps, source: 'CARD' } : { rateBpsPerYear: overrideBps, source: 'OVERRIDE' };
}

/** DV 7.100–7.102: the institution lent less than proposed by more than 5 %: an MD must accept it. More is never accepted. */
export function pledgeAmountGap(proposedPaise: bigint, receivedPaise: bigint): 'SAME' | 'WITHIN' | 'NEEDS_MD' | 'MORE' {
  if (receivedPaise === proposedPaise) return 'SAME';
  if (receivedPaise > proposedPaise) return 'MORE';
  return (proposedPaise - receivedPaise) * 10_000n <= proposedPaise * BigInt(PLEDGE_AMOUNT_GAP_BPS) ? 'WITHIN' : 'NEEDS_MD';
}

export const pledgeRefOf = (n: number): string => `IPL-${String(n).padStart(4, '0')}`;
export type { PledgeInterestMethod };

// ---------------------------------------------------------------- request data (PLEDGE / PLEDGE_RELEASE, subject PLEDGE)

export const pledgeRequestDataSchema = z.object({
  pledgeId: z.uuid(),
  ref: z.string().regex(/^IPL-\d{4,}$/),
  memberRef: z.string().min(1).max(20),
  institutionName: z.string().min(1).max(200),
  lotNos: z.array(z.string().min(1).max(40)).min(1).max(200),
  customers: z.number().int().min(0),
  ownStockLots: z.number().int().min(0),
  amountPaise: positivePaise,
  rateBpsPerYear: z.number().int().min(1).max(10_000),
  rateSource: z.enum(PLEDGE_RATE_SOURCES),
  rateReason: z.string().max(500).nullable(),
  tenureDays: z.number().int().min(1).max(3650),
}).strict();
export type PledgeRequestData = z.infer<typeof pledgeRequestDataSchema>;

export const pledgeReleaseDataSchema = z.object({
  pledgeId: z.uuid(),
  ref: z.string().regex(/^IPL-\d{4,}$/),
  principalPaise: positivePaise,
  interestPaise: paise,
  reason: z.string().min(3).max(500),
  closingRequestId: z.uuid().nullable(),
}).strict();
export type PledgeReleaseData = z.infer<typeof pledgeReleaseDataSchema>;
