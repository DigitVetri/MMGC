// Owner: 3b engine (contracts part 2). Servicing calculations for gold loans: dues, the closing quote, the payment plan,
// top-up eligibility, the part-release and renewal requirements, repayment history, interest recognition. Pure and
// deterministic, bigint paise only. Every figure comes from accrue()'s one derivation (3a I3) — nothing here
// re-computes interest. Rules answered provisionally (the product owner's 1 Dec 2026 answers, waiting for MMGC) are built in and cited; rules still to be confirmed
// are required inputs with no default.
import { isIsoDate } from './dates';
import { allocatePayment, type Accrual, type AccrueOptions, type OpeningAnchor, type ServicingDetail } from './interest';
import { addMonthsClamped } from './interest-math';
import { LoanEventError, type LoanEventLike } from './loan-balance';
import { computeLtvBps } from './ltv';
import { formatINR } from './money';
import { formatBps } from './percent';
import { schemeConfigForAccrual, type AllocationBucket, type StoredSchemeConfig } from './scheme-v2';
import {
  eligibilityForSchemes, valueGold, type ApprovedGoldRate, type GoldValuation, type JewelMeasure, type SchemeCandidate, type SchemeEligibility,
} from './appraisal';
import type { IneligibleReason } from './gold';
import type { ClosingRulesChoice, ExcessChoice, ExcessHandling, PartMonthAfterByDaysRule, PaymentMode, PaymentPayload } from './servicing-events';
import { servicingComputation } from './servicing-timeline';

export interface ServicingOptions {
  /** Required for an imported loan (its scheme assignment); ignored for native loans. */
  openingAnchor?: OpeningAnchor;
  /** Money review I-2: the scheme field wins; see AccrueOptions.partMonthAfterByDays (services never pass it). No default. */
  partMonthAfterByDays?: PartMonthAfterByDaysRule;
}

/** The engine options of a servicing call (one place, so every figure passes the same rules). */
const engineOpts = (opts: ServicingOptions, closing?: boolean): AccrueOptions => ({
  openingAnchor: opts.openingAnchor, partMonthAfterByDays: opts.partMonthAfterByDays, ...(closing === undefined ? {} : { closing }),
});

/** A loan's dues as of a date: what accrue() says is still owed, with the due items and overdue episodes. */
export interface ServicingDues {
  asOf: string;
  principalPaise: bigint;
  interestDuePaise: bigint;
  penalDuePaise: bigint;
  totalPaise: bigint;
  accrual: Accrual;
  detail: ServicingDetail;
}

function state(events: readonly LoanEventLike[], scheme: StoredSchemeConfig, asOf: string, opts: AccrueOptions) {
  const config = schemeConfigForAccrual(scheme);
  if (!isIsoDate(asOf)) throw new RangeError(`Not a date: ${asOf}`);
  const r = servicingComputation(events, config, asOf, opts);
  if (!r) throw new LoanEventError('This loan has no events yet.');
  return { config, ...r };
}

const duesOf = (asOf: string, accrual: Accrual, detail: ServicingDetail): ServicingDues => ({
  asOf, principalPaise: accrual.principalPaise, interestDuePaise: accrual.interestPaise, penalDuePaise: accrual.penalPaise,
  totalPaise: accrual.totalPaise, accrual, detail,
});

/**
 * Principal, interest and penal still owed as of `asOf` (not a closing: no minimum days), the due items oldest first and
 * the overdue episodes. The same derivation as loanBalance (one way per case).
 */
export function servicingDues(events: readonly LoanEventLike[], scheme: StoredSchemeConfig, asOf: string, opts: ServicingOptions = {}): ServicingDues {
  const r = state(events, scheme, asOf, engineOpts(opts));
  return duesOf(asOf, r.accrual, r.detail);
}

// ---------- closing ----------

export interface CustomerCredit {
  /** The customer's credit balance in this loan's concern (customer_credit_entries). */
  customerCreditPaise: bigint;
}

export interface SettlementQuote extends ServicingDues {
  /** Part of interestDuePaise: the minimum-days top-up (MMGC 3.8: interest for the minimum period − interest charged). */
  minimumDaysPaise: bigint;
  /** What the customer pays to close today: principal + interest + penal. Credit is never netted from it. */
  amountToPayPaise: bigint;
  /**
   * The customer's credit, shown separately (spec §2.4 vs §2.1, plan §5.6): using it is an approved credit adjustment
   * (ADJUSTMENT_IN) recorded before the payment, never a silent deduction here.
   */
  customerCreditPaise: bigint;
  /** How much of the amount the credit could cover if an adjustment is approved (for the screen). */
  creditCouldCoverPaise: bigint;
}

/**
 * The amount to close a loan on `asOf` (closing rules: minimum days, closing-only part months), with the explain lines.
 * Paying exactly amountToPayPaise on that date (split = interest / penal / principal due) and then recording the CLOSURE
 * leaves nothing owed (property-tested). Refuses a loan that is already closed.
 */
export function settlementQuote(
  events: readonly LoanEventLike[], scheme: StoredSchemeConfig, asOf: string, credits: CustomerCredit, opts: ServicingOptions = {},
): SettlementQuote {
  if (credits.customerCreditPaise < 0n) throw new RangeError('A credit balance cannot be negative.');
  const r = state(events, scheme, asOf, engineOpts(opts, true));
  if (r.detail.closedOn !== null) throw new LoanEventError('This loan is already closed.');
  const dues = duesOf(asOf, r.accrual, r.detail);
  const minimumDaysPaise = r.accrual.breakdown.filter((l) => l.kind === 'MINIMUM_DAYS').reduce((t, l) => t + l.amountPaise, 0n);
  const amountToPayPaise = dues.totalPaise;
  return {
    ...dues, minimumDaysPaise, amountToPayPaise, customerCreditPaise: credits.customerCreditPaise,
    creditCouldCoverPaise: credits.customerCreditPaise < amountToPayPaise ? credits.customerCreditPaise : amountToPayPaise,
  };
}

// ---------- the payment plan ----------

/** What a payment is split over (from servicingDues or settlementQuote). */
export interface PlanDues {
  interestDuePaise: bigint;
  penalDuePaise: bigint;
  principalPaise: bigint;
}

export interface PaymentPlanLine {
  bucket: AllocationBucket | 'EXCESS';
  duePaise: bigint;
  paidPaise: bigint;
  leftPaise: bigint;
  /** "Interest: due ₹3,000, paid ₹3,000, left ₹0". */
  text: string;
}

export type PaymentPlan =
  | {
    ok: true;
    amountPaise: bigint;
    split: { interestPaise: bigint; penalPaise: bigint; principalPaise: bigint };
    excessPaise: bigint;
    excessHandling: ExcessHandling;
    lines: PaymentPlanLine[];
  }
  /** Money beyond every due and no choice yet: ask the customer (MMGC 1.2 — every time, no default). */
  | { ok: false; reason: 'EXCESS_CHOICE_REQUIRED'; excessPaise: bigint; message: string };

const BUCKET_NAMES: Record<AllocationBucket, string> = { INTEREST: 'Interest', PENAL: 'Penal', PRINCIPAL: 'Principal' };

/**
 * Splits a payment over the dues in the scheme's allocationOrder (MMGC 1.1: interest → penal → principal; the order is
 * the scheme's required field) with explain lines. Money beyond every due is the excess: the customer chooses each time
 * whether it is kept as credit or refunded (MMGC 1.2) — with an excess and no choice the plan is refused, never
 * defaulted. A closing payment uses settlementQuote's dues.
 */
export function paymentPlan(
  amountPaise: bigint, dues: PlanDues, order: readonly AllocationBucket[], opts: { excessChoice: ExcessChoice | null },
): PaymentPlan {
  if (amountPaise <= 0n) throw new RangeError('A payment must be more than zero.');
  const due: Record<AllocationBucket, bigint> = { INTEREST: dues.interestDuePaise, PENAL: dues.penalDuePaise, PRINCIPAL: dues.principalPaise };
  const a = allocatePayment(amountPaise, due, order);
  if (a.excessPaise > 0n && opts.excessChoice === null) {
    return {
      ok: false, reason: 'EXCESS_CHOICE_REQUIRED', excessPaise: a.excessPaise,
      message: `${formatINR(a.excessPaise)} is more than the loan owes. Ask the customer whether to keep it as credit or refund it.`,
    };
  }
  const lines: PaymentPlanLine[] = order.map((b) => ({
    bucket: b, duePaise: due[b], paidPaise: a[b], leftPaise: due[b] - a[b],
    text: `${BUCKET_NAMES[b]}: due ${formatINR(due[b])}, paid ${formatINR(a[b])}, left ${formatINR(due[b] - a[b])}`,
  }));
  const excessHandling: ExcessHandling = a.excessPaise === 0n ? 'NONE' : opts.excessChoice!;
  if (a.excessPaise > 0n) {
    lines.push({
      bucket: 'EXCESS', duePaise: 0n, paidPaise: a.excessPaise, leftPaise: 0n,
      text: `Extra ${formatINR(a.excessPaise)}: ${excessHandling === 'CUSTOMER_CREDIT' ? 'kept as the customer’s credit' : 'refunded to the customer (two-person payout)'}`,
    });
  }
  return {
    ok: true, amountPaise, split: { interestPaise: a.INTEREST, penalPaise: a.PENAL, principalPaise: a.PRINCIPAL },
    excessPaise: a.excessPaise, excessHandling, lines,
  };
}

/** The PAYMENT event (payload + money columns) for an accepted plan — the one mapping A's posting writes. */
export function paymentEventFrom(
  plan: Extract<PaymentPlan, { ok: true }>, input: { paymentId: string; mode: PaymentMode },
): { payload: PaymentPayload; principalPaise: bigint; interestPaise: bigint } {
  return {
    payload: {
      paymentId: input.paymentId, mode: input.mode, amountPaise: plan.amountPaise.toString(),
      split: {
        interestPaise: plan.split.interestPaise.toString(), penalPaise: plan.split.penalPaise.toString(), principalPaise: plan.split.principalPaise.toString(),
      },
      excessPaise: plan.excessPaise.toString(), excessHandling: plan.excessHandling,
    },
    principalPaise: plan.split.principalPaise, interestPaise: plan.split.interestPaise,
  };
}

// ---------- interest recognition (3a money M-7) ----------

/**
 * What to post to the ledger as income now: the engine's due (interest, or penal — call once per bucket) less what the
 * ledger already holds as receivable. Post it at every servicing event BEFORE the event's own posting, so the receivable
 * equals the engine's due after any sequence of events (property-tested under every rounding mode and scope).
 * Negative = reverse that much recognition (DR income / CR receivable): it happens when a reversal or a back-dated payment
 * re-derives the past, and, by a few paise, between interest and penal under PER_STATEMENT (the statement rounds
 * interest + penal once and carries the difference in interest). The two buckets' sum never falls without a reversal.
 */
export function interestToRecognise(engineDuePaise: bigint, receivableSoFarPaise: bigint): bigint {
  return engineDuePaise - receivableSoFarPaise;
}

// ---------- top-up (MMGC 1.3; spec §2.2 via plan §5.5) ----------

/** The 3a eligibility of the loan's gold, as eligibilityForSchemes returns it. */
export type EligibilityFigures = Pick<SchemeEligibility, 'eligible' | 'eligiblePaise' | 'reasons'>;

export const TOP_UP_REFUSALS = ['LOAN_CLOSED', 'SCHEME_NOT_ELIGIBLE', 'NO_HEADROOM', 'ABOVE_MAXIMUM', 'DUES_NOT_COVERED'] as const;
export type TopUpRefusal = (typeof TOP_UP_REFUSALS)[number];

export interface TopUpInput {
  /**
   * The loan's gold under its pinned scheme version at today's approved rate: eligibilityForSchemes(valueGold(lot
   * jewels, approvedGoldRatesOn(…)), …, [pinned]) — 3a's eligibility (smallest of per-gram, value × max LTV, maximum).
   */
  eligibility: EligibilityFigures;
  /** The same valuation's metal value (for the LTV after the top-up). */
  metalValuePaise: bigint;
  /** servicingDues as of the top-up date. */
  dues: PlanDues & { closed: boolean };
  /** The amount asked for; null = evaluate the largest top-up (the eligible list). */
  requestedPaise: bigint | null;
}

export interface TopUpEligibility {
  eligible: boolean;
  reasons: TopUpRefusal[];
  /** 3a eligible amount for the gold today. */
  eligibleTotalPaise: bigint;
  /** Largest top-up: eligible − outstanding principal (never below zero). */
  maxTopUpPaise: bigint;
  /** The amount evaluated: the request, or the largest top-up. */
  topUpPaise: bigint;
  /** MMGC 1.3: the interest and penal due are taken from the new amount (the payout is net of them). */
  settleInterestPaise: bigint;
  settlePenalPaise: bigint;
  netPayoutPaise: bigint;
  newPrincipalPaise: bigint;
  /** LTV of the new principal on today's metal value (bps); null without a value. */
  ltvAfterBps: number | null;
  lines: string[];
}

/**
 * MMGC question 3-S2 (money review I-4, OPEN): what a top-up takes from the new amount. MMGC 1.3 says "interest due"; the
 * product owner's provisional reading (built) is interest AND penal due. THIS IS THE ONE PLACE TO SWITCH: set it to
 * ['INTEREST'] for interest only — the payout, the DUES_NOT_COVERED refusal, the explain line and the TOP_UP payload's
 * `settled` (written from settleInterestPaise / settlePenalPaise) all follow it, and the engine re-derives from whatever
 * `settled` recorded, so loans already topped up keep their figures.
 */
export const TOP_UP_SETTLES: readonly ('INTEREST' | 'PENAL')[] = ['INTEREST', 'PENAL'];

/** The dues a top-up settles from the new amount, per TOP_UP_SETTLES. */
export function topUpDeduction(dues: Pick<PlanDues, 'interestDuePaise' | 'penalDuePaise'>): { interestPaise: bigint; penalPaise: bigint } {
  return {
    interestPaise: TOP_UP_SETTLES.includes('INTEREST') ? dues.interestDuePaise : 0n,
    penalPaise: TOP_UP_SETTLES.includes('PENAL') ? dues.penalDuePaise : 0n,
  };
}

/**
 * How much more the gold supports (PDF §7.4, §9.1): 3a's eligibility at today's approved rate minus the outstanding
 * principal. MMGC 1.3: interest need not be cleared first — the dues in TOP_UP_SETTLES (interest and penal, as built;
 * question 3-S2) are taken from the new amount, so the payout is the top-up less them (it must stay above zero). The new principal is the old principal + the top-up.
 */
export function topUpEligibility(input: TopUpInput): TopUpEligibility {
  const { eligibility: e, dues } = input;
  const reasons: TopUpRefusal[] = [];
  if (dues.closed) reasons.push('LOAN_CLOSED');
  if (!e.eligible) reasons.push('SCHEME_NOT_ELIGIBLE');
  const head = e.eligible ? e.eligiblePaise - dues.principalPaise : 0n;
  const maxTopUpPaise = head > 0n ? head : 0n;
  if (e.eligible && maxTopUpPaise === 0n) reasons.push('NO_HEADROOM');
  const topUpPaise = input.requestedPaise ?? maxTopUpPaise;
  if (input.requestedPaise !== null) {
    if (input.requestedPaise <= 0n) throw new RangeError('A top-up must be more than zero.');
    if (maxTopUpPaise > 0n && input.requestedPaise > maxTopUpPaise) reasons.push('ABOVE_MAXIMUM');
  }
  const settle = topUpDeduction(dues);
  const netPayoutPaise = topUpPaise - settle.interestPaise - settle.penalPaise;
  if (topUpPaise > 0n && netPayoutPaise <= 0n) reasons.push('DUES_NOT_COVERED');
  const newPrincipalPaise = dues.principalPaise + topUpPaise;
  const ltvAfterBps = computeLtvBps(newPrincipalPaise, input.metalValuePaise);
  const lines = [
    `Eligible for this gold today: ${formatINR(e.eligiblePaise)}`,
    `Principal outstanding: ${formatINR(dues.principalPaise)}`,
    `Largest top-up: ${formatINR(e.eligiblePaise)} − ${formatINR(dues.principalPaise)} = ${formatINR(maxTopUpPaise)}`,
    TOP_UP_SETTLES.includes('PENAL')
      ? `Top-up ${formatINR(topUpPaise)} − interest due ${formatINR(settle.interestPaise)} − penal due ${formatINR(settle.penalPaise)} = payout ${formatINR(netPayoutPaise)}`
      : `Top-up ${formatINR(topUpPaise)} − interest due ${formatINR(settle.interestPaise)} = payout ${formatINR(netPayoutPaise)} (penal due ${formatINR(dues.penalDuePaise)} stays on the loan)`,
    `New principal: ${formatINR(dues.principalPaise)} + ${formatINR(topUpPaise)} = ${formatINR(newPrincipalPaise)}${ltvAfterBps === null ? '' : ` (LTV ${formatBps(ltvAfterBps)})`}`,
  ];
  return {
    eligible: reasons.length === 0, reasons, eligibleTotalPaise: e.eligiblePaise, maxTopUpPaise, topUpPaise,
    settleInterestPaise: settle.interestPaise, settlePenalPaise: settle.penalPaise, netPayoutPaise, newPrincipalPaise, ltvAfterBps, lines,
  };
}

// ---------- part release (MMGC 1.4) ----------

export interface PartReleaseInput {
  /** The jewels that stay pledged (net mg at their valuation purity). */
  kept: readonly JewelMeasure[];
  /** Today's approved rates (approvedGoldRatesOn, within appraisal.maxRateAgeDays). */
  rates: readonly ApprovedGoldRate[];
  /** The loan's pinned scheme version (used whether or not the scheme is still offered for new loans). */
  scheme: SchemeCandidate;
  /** servicingDues as of the release date. */
  dues: PlanDues;
  /** The scheme's allocationOrder (the payment is allocated by it). */
  order: readonly AllocationBucket[];
}

export type PartReleaseRequirement =
  | {
    ok: true;
    keptValuation: GoldValuation;
    /** 3a eligible amount of the kept jewels at today's rate under the loan's scheme. */
    keptEligiblePaise: bigint;
    /** How much principal must be repaid so what is left is within that eligibility (0 when it already is). */
    principalReductionPaise: bigint;
    /** The payment that achieves it under the allocation order (dues ahead of principal first); 0 when none is needed. */
    requiredPaymentPaise: bigint;
    split: { interestPaise: bigint; penalPaise: bigint; principalPaise: bigint };
    principalAfterPaise: bigint;
    ltvAfterBps: number | null;
    lines: string[];
  }
  /** NOTHING_KEPT: releasing every jewel is a closure. KEPT_GOLD_NOT_ELIGIBLE: the kept jewels support no loan under the scheme (e.g. below its minimum). */
  | { ok: false; reason: 'NOTHING_KEPT' | 'KEPT_GOLD_NOT_ELIGIBLE'; schemeReasons: IneligibleReason[] };

/**
 * The payment needed to release some jewels (PDF §7.4 "calculates the payment needed as jewels are selected"). MMGC 1.4:
 * the customer pays enough that the remaining gold stays within the scheme's limits at today's approved rate, using 3a's
 * eligibility (per-gram amount, value × max LTV, scheme maximum) of the kept jewels. Because a payment is allocated
 * interest → penal → principal (1.1), the required payment also clears the dues ahead of principal in the order.
 */
export function partReleaseRequirement(input: PartReleaseInput): PartReleaseRequirement {
  if (input.kept.length === 0) return { ok: false, reason: 'NOTHING_KEPT', schemeReasons: [] };
  const keptValuation = valueGold(input.kept, input.rates);
  const [el] = eligibilityForSchemes(keptValuation, input.kept, [{ ...input.scheme, active: true }]);
  if (!el!.eligible) return { ok: false, reason: 'KEPT_GOLD_NOT_ELIGIBLE', schemeReasons: el!.reasons };
  const { dues, order } = input;
  const cut = dues.principalPaise - el!.eligiblePaise;
  const principalReductionPaise = cut > 0n ? cut : 0n;
  const due: Record<AllocationBucket, bigint> = { INTEREST: dues.interestDuePaise, PENAL: dues.penalDuePaise, PRINCIPAL: dues.principalPaise };
  const ahead = order.slice(0, order.indexOf('PRINCIPAL')).reduce((t, b) => t + due[b], 0n);
  const requiredPaymentPaise = principalReductionPaise > 0n ? ahead + principalReductionPaise : 0n;
  const a = allocatePayment(requiredPaymentPaise, due, order);
  const principalAfterPaise = dues.principalPaise - a.PRINCIPAL;
  const ltvAfterBps = computeLtvBps(principalAfterPaise, keptValuation.metalValuePaise);
  const lines = [
    `Jewels kept: ${keptValuation.totalNetMg} mg net, worth ${formatINR(keptValuation.metalValuePaise)} at the rate of ${keptValuation.rateDate}`,
    `The scheme allows ${formatINR(el!.eligiblePaise)} on them`,
    principalReductionPaise > 0n
      ? `Principal ${formatINR(dues.principalPaise)} − ${formatINR(el!.eligiblePaise)} = ${formatINR(principalReductionPaise)} to repay`
      : `Principal ${formatINR(dues.principalPaise)} is within it: nothing to repay`,
    ...(requiredPaymentPaise > 0n ? [`Payment needed: dues ahead of principal ${formatINR(ahead)} + ${formatINR(principalReductionPaise)} = ${formatINR(requiredPaymentPaise)}`] : []),
  ];
  return {
    ok: true, keptValuation, keptEligiblePaise: el!.eligiblePaise, principalReductionPaise, requiredPaymentPaise,
    split: { interestPaise: a.INTEREST, penalPaise: a.PENAL, principalPaise: a.PRINCIPAL }, principalAfterPaise, ltvAfterBps, lines,
  };
}

// ---------- renewal (MMGC 1.5, 1.6) ----------

export interface RenewalInput {
  /** Setting servicing.renewal.oldLoanClosingRules (TBC, required): does the old loan settle under the closing rules? */
  oldLoanClosingRules: ClosingRulesChoice;
  /** The lot re-valued today under the scheme chosen for the new loan (3a eligibility). */
  newEligibility: EligibilityFigures;
  metalValuePaise: bigint;
  openingAnchor?: OpeningAnchor;
  partMonthAfterByDays?: PartMonthAfterByDaysRule;
}

export const RENEWAL_REFUSALS = ['LOAN_CLOSED', 'NEW_SCHEME_NOT_ELIGIBLE', 'NOTHING_TO_CARRY'] as const;
export type RenewalRefusal = (typeof RENEWAL_REFUSALS)[number];

export interface RenewalRequirement {
  ok: boolean;
  reasons: RenewalRefusal[];
  /** The old loan's dues on the renewal date (closing rules per the input). */
  dues: ServicingDues;
  /** MMGC 1.5: unpaid interest and penal are paid before the renewal — never capitalised. */
  interestToPayPaise: bigint;
  penalToPayPaise: bigint;
  /** Principal to repay so the new loan is within the new scheme's eligibility (0 when it is). */
  principalReductionPaise: bigint;
  /** interest + penal + principal reduction: one PAYMENT with exactly `split` (not re-allocated). */
  requiredPaymentPaise: bigint;
  split: { interestPaise: bigint; penalPaise: bigint; principalPaise: bigint };
  /** The new loan's principal (RENEWAL OUT / IN carry it). */
  carriedPrincipalPaise: bigint;
  ltvAfterBps: number | null;
  lines: string[];
}

/**
 * What a renewal needs (PDF §7.4; MMGC 1.5: unpaid interest is paid first, never capitalised; 1.6: a new loan number
 * linked to the old). The new loan carries the principal, within the new scheme's 3a eligibility for the same gold at
 * today's rate (any excess principal is repaid with the interest). Whether the old loan's settlement follows the closing
 * rules is a required input (TBC).
 */
export function renewalRequirement(
  events: readonly LoanEventLike[], scheme: StoredSchemeConfig, asOf: string, input: RenewalInput,
): RenewalRequirement {
  const r = state(events, scheme, asOf, engineOpts(input, input.oldLoanClosingRules === 'APPLY'));
  const dues = duesOf(asOf, r.accrual, r.detail);
  const reasons: RenewalRefusal[] = [];
  if (r.detail.closedOn !== null) reasons.push('LOAN_CLOSED');
  if (!input.newEligibility.eligible) reasons.push('NEW_SCHEME_NOT_ELIGIBLE');
  const cap = input.newEligibility.eligible ? input.newEligibility.eligiblePaise : 0n;
  const over = dues.principalPaise - cap;
  const principalReductionPaise = input.newEligibility.eligible && over > 0n ? over : 0n;
  const carriedPrincipalPaise = dues.principalPaise - principalReductionPaise;
  if (input.newEligibility.eligible && carriedPrincipalPaise <= 0n) reasons.push('NOTHING_TO_CARRY');
  const requiredPaymentPaise = dues.interestDuePaise + dues.penalDuePaise + principalReductionPaise;
  const ltvAfterBps = computeLtvBps(carriedPrincipalPaise, input.metalValuePaise);
  const lines = [
    `Interest due ${formatINR(dues.interestDuePaise)} + penal due ${formatINR(dues.penalDuePaise)} are paid first (never added to the new loan)`,
    `The new scheme allows ${formatINR(cap)} on this gold today`,
    principalReductionPaise > 0n
      ? `Principal ${formatINR(dues.principalPaise)} − ${formatINR(cap)} = ${formatINR(principalReductionPaise)} to repay`
      : `Principal ${formatINR(dues.principalPaise)} moves to the new loan`,
    `Payment needed before renewal: ${formatINR(requiredPaymentPaise)}`,
  ];
  return {
    ok: reasons.length === 0, reasons, dues, interestToPayPaise: dues.interestDuePaise, penalToPayPaise: dues.penalDuePaise,
    principalReductionPaise, requiredPaymentPaise,
    split: { interestPaise: dues.interestDuePaise, penalPaise: dues.penalDuePaise, principalPaise: principalReductionPaise },
    carriedPrincipalPaise, ltvAfterBps, lines,
  };
}

// ---------- repayment history (policies: "no overdue in N months", "clean history") ----------

export interface RepaymentHistory {
  asOf: string;
  months: number;
  /** asOf − months (calendar months; a shorter month's last day when it has no such day). */
  windowFrom: string;
  /** The loan's history starts here; an imported loan knows nothing before its import date. */
  historyFrom: string;
  /** False when the window starts before the loan's known history (the caller decides what that means). */
  coversWholeWindow: boolean;
  /** Every time an interest due (or the loan at maturity) stayed unpaid after its grace days within the window. */
  overdueInWindow: ServicingDetail['overdue'];
  currentlyOverdue: boolean;
  /** No overdue within the window. */
  clean: boolean;
}

/**
 * Whether the loan was overdue in the last `months` months (an interest due unpaid after its grace days, or the loan
 * unpaid after its tenure end + grace) — the evidence F's TOP_UP / RENEWAL policies read.
 */
export function repaymentHistory(
  events: readonly LoanEventLike[], scheme: StoredSchemeConfig, asOf: string, months: number, opts: ServicingOptions = {},
): RepaymentHistory {
  if (!Number.isInteger(months) || months < 1 || months > 120) throw new RangeError('Months must be a whole number from 1 to 120.');
  const r = state(events, scheme, asOf, engineOpts(opts));
  const windowFrom = addMonthsClamped(asOf, -months);
  const inWindow = r.detail.overdue.filter((o) => o.overdueFrom <= asOf && (o.settledOn === null || o.settledOn > windowFrom));
  return {
    asOf, months, windowFrom, historyFrom: r.detail.openedOn, coversWholeWindow: r.detail.openedOn <= windowFrom,
    overdueInWindow: inWindow, currentlyOverdue: r.detail.overdue.some((o) => o.settledOn === null),
    clean: inWindow.length === 0,
  };
}
