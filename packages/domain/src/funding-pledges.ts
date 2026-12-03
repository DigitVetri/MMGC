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
  // Stage 7 · B2 (appended): the due-date plan, a renewal, an institution's notice or margin call.
  'DUE_PLAN', 'RENEWED', 'NOTICE', 'MARGIN_CALL',
  // Stage 7 · B2b: a pledge running at go-live, signed off by an MD.
  'OPENING',
  // Stage 7 · B2c: the amount changed at a renewal; part of the gold released; a complaint about a jewel that came back.
  'AMOUNT_CHANGED', 'PART_RELEASED', 'COMPLAINT',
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


// ------------------------------------------------------------------------------------------------- Stage 7 · B2

/** DV 7.127: what the Banker plans for a pledge as its due date nears. */
export const PLEDGE_DUE_PLANS = ['RENEW', 'RELEASE'] as const;
export type PledgeDuePlan = (typeof PLEDGE_DUE_PLANS)[number];
/** DV 7.132 / 7.134: a notice (auction / demand) or a margin call from the institution. */
export const PLEDGE_NOTICE_KINDS = ['NOTICE', 'MARGIN_CALL'] as const;
export type PledgeNoticeKind = (typeof PLEDGE_NOTICE_KINDS)[number];
export const PLEDGE_NOTICE_STATUSES = ['OPEN', 'DECIDED', 'RESOLVED'] as const;
/** DV 7.134: the ways to meet a margin call (an MD chooses one, with its cost). */
export const MARGIN_CALL_OPTIONS = ['ADD_GOLD', 'PART_REPAY', 'RELEASE', 'OTHER'] as const;
export type MarginCallOption = (typeof MARGIN_CALL_OPTIONS)[number];

/**
 * pledging.reminders (DV 7.125, 7.126, 7.127, 7.131, 7.135): reminder days before a due date per role, the day the Banker
 * marks the plan, MDs alerted every day once overdue, MMGC's own deadline for an institution's margin call.
 */
export const pledgingRemindersSchema = z.object({
  bankerDays: z.number().int().min(1).max(90),
  ohDays: z.number().int().min(1).max(90),
  mdDays: z.number().int().min(1).max(90),
  planDays: z.number().int().min(1).max(90),
  marginCallDays: z.number().int().min(1).max(30),
}).strict();
export type PledgingReminders = z.infer<typeof pledgingRemindersSchema>;
export const PLEDGING_REMINDERS_DEFAULT: PledgingReminders = { bankerDays: 15, ohDays: 7, mdDays: 3, planDays: 15, marginCallDays: 3 };

/**
 * DV 7.126: a due date on a Sunday or a holiday moves to the working day before. `holidays` is the set of ISO dates;
 * at most 31 days back (a month of holidays is not a calendar).
 */
export function pledgeWorkingDueDate(due: string, holidays: ReadonlySet<string>): string {
  let d = due;
  for (let i = 0; i < 31; i++) {
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow !== 0 && !holidays.has(d)) return d;
    d = new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  }
  return d;
}

/** DV 7.125 / 7.131: which reminder is due today for a pledge (the highest level reached), or OVERDUE past the date. */
export function pledgeDueStage(workingDue: string, today: string, r: PledgingReminders): 'OVERDUE' | 'MD' | 'OH' | 'BANKER' | null {
  const days = pledgeDaysBetween(today, workingDue);
  if (days < 0) return 'OVERDUE';
  if (days <= r.mdDays) return 'MD';
  if (days <= r.ohDays) return 'OH';
  if (days <= r.bankerDays) return 'BANKER';
  return null;
}

/** DV 7.135: MMGC's own deadline for a margin call — `marginCallDays` from receipt, or the institution's if sooner. */
export function marginCallDeadline(receivedOn: string, institutionDeadline: string | null, r: PledgingReminders): string {
  const own = new Date(Date.parse(`${receivedOn}T00:00:00Z`) + r.marginCallDays * 86_400_000).toISOString().slice(0, 10);
  return institutionDeadline && institutionDeadline < own ? institutionDeadline : own;
}

// ------------------------------------------------------------------------------------- Stage 7 · B2b opening pledges

/** DV 7.356–7.360: a pledge running at go-live, listed by the Banker, confirmed by Accounts, differences signed by the OH, signed off by an MD. */
export const PLEDGE_OPENING_STATUSES = ['REGISTERED', 'CONFIRMED', 'SIGNED_OFF', 'REJECTED'] as const;
export type PledgeOpeningStatus = (typeof PLEDGE_OPENING_STATUSES)[number];

export const pledgeOpeningLineSchema = z.object({
  loanId: z.uuid('Choose the loan'),
  grossMg: z.number().int().min(1, 'The gross weight on the statement'),
  netMg: z.number().int().min(1, 'The net weight on the statement'),
}).strict().refine((l) => l.netMg <= l.grossMg, { message: 'Net is not more than gross', path: ['netMg'] });
export type PledgeOpeningLine = z.infer<typeof pledgeOpeningLineSchema>;

// ------------------------------------------------------------------------------------- Stage 7 · B2c principal changes

/**
 * A change to what is borrowed on a running pledge (needs full approval — DV 7.130, 7.153): AMOUNT_CHANGE = at a renewal,
 * more borrowed or part repaid; PART_RELEASE = some customers' gold comes back, part of the money repaid (where the
 * institution's card allows part release). Confirmed with its posting; interest then runs on the new amount from that
 * day, the interest owed before it carried forward.
 */
export const PLEDGE_CHANGE_KINDS = ['AMOUNT_CHANGE', 'PART_RELEASE'] as const;
export type PledgeChangeKind = (typeof PLEDGE_CHANGE_KINDS)[number];

export const pledgeAmountChangeDataSchema = z.object({
  pledgeId: z.uuid(), ref: z.string().regex(/^IPL-\d{4,}$/), changeId: z.uuid(), oldPrincipalPaise: positivePaise, newPrincipalPaise: positivePaise, reason: z.string().min(3).max(500),
}).strict();
export const pledgePartReleaseDataSchema = z.object({
  pledgeId: z.uuid(), ref: z.string().regex(/^IPL-\d{4,}$/), changeId: z.uuid(), principalPaise: positivePaise, newPrincipalPaise: positivePaise,
  lotNos: z.array(z.string().min(1).max(40)).min(1).max(200), reason: z.string().min(3).max(500),
}).strict();

/** DV 7.145: a jewel missing or damaged when gold comes back from an institution. */
export const PLEDGE_COMPLAINT_KINDS = ['MISSING', 'DAMAGED'] as const;
export const PLEDGE_COMPLAINT_STATUSES = ['LETTER_TO_APPROVE', 'LETTER_APPROVED', 'SENT', 'RESOLVED'] as const;
export type PledgeComplaintStatus = (typeof PLEDGE_COMPLAINT_STATUSES)[number];

// ---------------------------------------------------------------- B2d member statements, AI receipt read

/** DV 7.037 / 7.039 (internal defaults): how often each IPM member gets, and signs, the list of pledges in their name. */
export const IPM_STATEMENT_EVERY = ['MONTHLY', 'QUARTERLY', 'OFF'] as const;
export const pledgingOperationsSchema = z.object({
  memberStatement: z.enum(IPM_STATEMENT_EVERY),
  /** The AI reads the institution's receipt photo to fill the form (the Banker checks every figure). Off = staff type it. */
  aiReadReceipts: z.boolean(),
}).strict();
export type PledgingOperations = z.infer<typeof pledgingOperationsSchema>;
export const PLEDGING_OPERATIONS_DEFAULT: PledgingOperations = { memberStatement: 'MONTHLY', aiReadReceipts: false };

export const IPM_STATEMENT_STATUSES = ['TO_SEND', 'SENT', 'CONFIRMED', 'DISPUTED'] as const;
export type IpmStatementStatus = (typeof IPM_STATEMENT_STATUSES)[number];
/** One pledge in the member's name, as it stood at the period end (a snapshot: never recomputed). */
export const ipmStatementLineSchema = z.object({
  pledgeId: z.uuid(), ref: z.string(), institution: z.string(), institutionPledgeNo: z.string().nullable(), receiptDate: z.string().nullable(),
  principalPaise: z.string().regex(/^\d+$/), dueDate: z.string().nullable(), status: z.string(),
}).strict();
export type IpmStatementLine = z.infer<typeof ipmStatementLineSchema>;

/**
 * The statement period that ends before `asOf` (YYYY-MM-DD, IST): the previous month, or — QUARTERLY — the previous
 * calendar quarter (only on a month that starts a quarter; null otherwise). Pure.
 */
export function ipmStatementPeriod(asOf: string, every: 'MONTHLY' | 'QUARTERLY'): { from: string; to: string } | null {
  const y = Number(asOf.slice(0, 4));
  const m = Number(asOf.slice(5, 7));
  if (every === 'QUARTERLY' && (m - 1) % 3 !== 0) return null;
  const months = every === 'MONTHLY' ? 1 : 3;
  const startIdx = y * 12 + (m - 1) - months;
  const fy = Math.floor(startIdx / 12), fm = (startIdx % 12) + 1;
  const endIdx = y * 12 + (m - 1);
  const ey = Math.floor(endIdx / 12), em = (endIdx % 12) + 1;
  const pad = (n: number) => String(n).padStart(2, '0');
  const end = new Date(Date.UTC(ey, em - 1, 1) - 86_400_000).toISOString().slice(0, 10);
  return { from: `${fy}-${pad(fm)}-01`, to: end };
}
