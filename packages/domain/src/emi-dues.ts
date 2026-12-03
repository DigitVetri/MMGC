// Owner: 3b track E (EMI loans). Pure, deterministic, bigint paise, property-tested. The schedule itself
// (buildEmiSchedule) and the config are the engine's (emi.ts); E builds dues, allocation and foreclosure on them.
//
// How an EMI loan's figures are derived (one derivation; nothing here is stored):
// - An instalment is due on its due date. Payments settle the buckets they were split into at the counter
//   (allocateEmiPayment, in the scheme's allocationOrder): the interest paid covers the instalments' interest oldest
//   first, the principal paid covers their principal oldest first, the fees paid cover the charges.
// - An instalment is paid when both its interest and its principal are covered; the day the payment that covered it
//   was made is the day it was paid.
// - Late charge (scheme lateCharge, answer 1.9 TBC — the MD's choice): NONE, or FIXED_PER_INSTALMENT — the fixed amount
//   once for each instalment not paid by the end of its grace days (charged from the next day). It is derived from the
//   schedule and the payments, never stored. PERCENT_PER_MONTH_ON_OVERDUE needs a rule the scheme does not hold yet (how
//   a part month is counted) and is refused with EmiRuleRequiredError — never guessed.
// - Bounce / foreclosure charges are FEE_CHARGE events (stored), owed from their date.
import type { EmiAllocationBucket, EmiInstalment, EmiSchemeConfig } from './emi';
import { dayNo, formatDay, rat, roundR } from './interest-math';
import { formatINR } from './money';
import { formatBps } from './percent';

/** A payment as the EMI engine sees it (the split of its PAYMENT event — emiPaymentPayloadSchema). */
export interface EmiPaymentLike {
  date: string;
  feesPaise: bigint;
  interestPaise: bigint;
  principalPaise: bigint;
}

/** A FEE_CHARGE event (bounce; a foreclosure charge) — late charges are derived from the schedule, never stored. */
export interface EmiFeeChargeLike {
  date: string;
  /** feeChargePayloadSchema.feeKind */
  feeKind: 'LATE' | 'BOUNCE' | 'FORECLOSURE';
  amountPaise: bigint;
}

export interface EmiOverdueInstalment {
  no: number;
  dueDate: string;
  /** What is still unpaid of this instalment's principal. */
  principalPaise: bigint;
  /** What is still unpaid of this instalment's interest. */
  interestPaise: bigint;
  /** Days past due as of asOf (0 on the due date itself). */
  daysPastDue: number;
}

export interface EmiDues {
  asOf: string;
  /** Instalments due on or before asOf and not fully paid, oldest first. */
  overdue: EmiOverdueInstalment[];
  /** Late charges (derived per config.lateCharge) + unpaid bounce / foreclosure charges. */
  feesPaise: bigint;
  interestDuePaise: bigint;
  principalDuePaise: bigint;
  principalOutstandingPaise: bigint;
  totalDuePaise: bigint;
  /** The next instalment not yet due (null after the last). */
  next: { no: number; dueDate: string; emiPaise: bigint } | null;
  /**
   * Interest of every instalment due on or before asOf (paid or not) — what has been charged so far. The ledger
   * recognises interest income as the difference interestToRecognise(this, interest receivable so far) (3a M-7).
   */
  interestChargedPaise: bigint;
  /** Every charge owed so far (derived late charges + stored charges up to asOf), paid or not — same use as above. */
  feesChargedPaise: bigint;
  /** Instalments paid in full as of asOf. */
  paidInstalments: number;
  explain: string[];
}

export interface EmiAllocation {
  feesPaise: bigint;
  interestPaise: bigint;
  principalPaise: bigint;
  /** Paid above every due (MMGC 1.2: the customer chooses credit or a refund — track A asks). */
  excessPaise: bigint;
  /** In allocation order. */
  lines: { bucket: EmiAllocationBucket; paise: bigint }[];
}

export interface EmiForeclosureQuote {
  asOf: string;
  allowed: boolean;
  /** Why not (e.g. fewer than allowedAfterInstalments paid), plain English; null when allowed. */
  refusal: string | null;
  principalPaise: bigint;
  interestPaise: bigint;
  feesPaise: bigint;
  chargePaise: bigint;
  totalPaise: bigint;
  explain: string[];
}

/**
 * A rule the EMI scheme does not hold yet (still to be confirmed by MMGC). Callers turn it into a plain refusal — never
 * a 500 and never ₹0. `rule` names what is missing.
 */
export class EmiRuleRequiredError extends Error {
  constructor(message: string, readonly rule: 'LATE_CHARGE_PART_MONTH' | 'FORECLOSURE_INTEREST_DAYS') {
    super(message);
    this.name = 'EmiRuleRequiredError';
  }
}

export const LATE_CHARGE_PERCENT_RULE_MESSAGE =
  'This scheme’s late charge is a percentage per month, but how a part month is counted is a rule MMGC still has to confirm. Until then this loan’s late charge cannot be worked out. Ask an MD.';
/**
 * M2 I-12: a percentage late charge cannot be worked out until MMGC gives the part-month rule, so a scheme version is
 * refused at save and a version saved with it takes no new loans (a late customer could otherwise not pay at all).
 */
export const LATE_CHARGE_PERCENT_NOT_YET_MESSAGE =
  'A late charge as a percentage per month cannot be used yet: how a part month is counted is a rule MMGC still has to confirm. Choose no late charge or a fixed amount per late EMI.';

/** M2 I-12: whether new loans may be booked under this EMI config (a percentage late charge may not, until its rule exists). */
export const emiLateChargeUsable = (c: Pick<EmiSchemeConfig, 'lateCharge'>): boolean => c.lateCharge.kind !== 'PERCENT_PER_MONTH_ON_OVERDUE';

export const FORECLOSURE_DAYS_RULE_MESSAGE =
  'This scheme charges interest up to the foreclosure date, but how interest for part of an EMI month is counted is a rule MMGC still has to confirm. A foreclosure quote can be given on an EMI date until then. Ask an MD.';

const day = (iso: string) => formatDay(dayNo(iso));
const sumBy = <T>(xs: readonly T[], f: (x: T) => bigint) => xs.reduce((t, x) => t + f(x), 0n);
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max0 = (a: bigint) => (a > 0n ? a : 0n);

/** Payments in the order they were made (stable for the same day). */
const byDate = <T extends { date: string }>(xs: readonly T[]) => xs.map((x, i) => ({ x, i })).sort((a, b) => (a.x.date < b.x.date ? -1 : a.x.date > b.x.date ? 1 : a.i - b.i)).map((e) => e.x);

function assertSchedule(schedule: readonly EmiInstalment[]): void {
  if (schedule.length === 0) throw new RangeError('An EMI schedule has at least one instalment');
  schedule.forEach((r, i) => {
    if (r.no !== i + 1) throw new RangeError('EMI instalments are numbered 1, 2, 3 … in order');
    if (i > 0 && schedule[i - 1]!.dueDate >= r.dueDate) throw new RangeError('EMI due dates follow each other');
  });
}

function assertMoney(payments: readonly EmiPaymentLike[], fees: readonly EmiFeeChargeLike[]): void {
  for (const p of payments) {
    if (p.feesPaise < 0n || p.interestPaise < 0n || p.principalPaise < 0n) throw new RangeError('A payment never takes a negative amount from a bucket');
  }
  for (const f of fees) {
    if (f.amountPaise <= 0n) throw new RangeError('A charge is more than zero');
    // Late charges are derived from the schedule (never stored); a stored one would be counted twice.
    if (f.feeKind === 'LATE') throw new RangeError('Late charges are worked out from the schedule; they are never recorded as charges');
  }
}

/**
 * The day each instalment was paid in full (null while not), from the payments made up to `asOf`: interest paid covers
 * the instalments' interest oldest first, principal paid their principal oldest first.
 */
function paidDates(schedule: readonly EmiInstalment[], payments: readonly EmiPaymentLike[]): (string | null)[] {
  const needI: bigint[] = [];
  const needP: bigint[] = [];
  let ci = 0n;
  let cp = 0n;
  for (const r of schedule) {
    ci += r.interestPaise;
    cp += r.principalPaise;
    needI.push(ci);
    needP.push(cp);
  }
  const out: (string | null)[] = schedule.map(() => null);
  let paidI = 0n;
  let paidP = 0n;
  let k = 0;
  for (const p of byDate(payments)) {
    paidI += p.interestPaise;
    paidP += p.principalPaise;
    while (k < schedule.length && paidI >= needI[k]! && paidP >= needP[k]!) out[k++] = p.date;
  }
  return out;
}

/** The late charges owed up to `asOf` (derived), one line per charge. */
function lateCharges(
  schedule: readonly EmiInstalment[], paid: readonly (string | null)[], asOf: string, config: EmiSchemeConfig,
): { no: number; from: string; paise: bigint }[] {
  const lc = config.lateCharge;
  if (lc.kind === 'NONE') return [];
  const late = schedule.flatMap((r, i) => {
    const lastGraceDay = dayNo(r.dueDate) + lc.graceDays;
    // Charged from the day after the grace days, when the instalment was not paid in full by then.
    const chargedOn = lastGraceDay + 1;
    if (chargedOn > dayNo(asOf)) return [];
    const p = paid[i];
    if (p !== null && p !== undefined && dayNo(p) <= lastGraceDay) return [];
    return [{ no: r.no, chargedOn }];
  });
  if (late.length === 0) return [];
  if (lc.kind === 'PERCENT_PER_MONTH_ON_OVERDUE') throw new EmiRuleRequiredError(LATE_CHARGE_PERCENT_RULE_MESSAGE, 'LATE_CHARGE_PART_MONTH');
  const each = BigInt(lc.paise);
  return late.map((l) => ({ no: l.no, from: formatDay(l.chargedOn), paise: each }));
}

/** Overdue instalments, derived late charges, bounce charges and what is due as of `asOf`. */
export function emiDues(
  schedule: readonly EmiInstalment[], payments: readonly EmiPaymentLike[], fees: readonly EmiFeeChargeLike[], asOf: string, config: EmiSchemeConfig,
): EmiDues {
  assertSchedule(schedule);
  assertMoney(payments, fees);
  const today = dayNo(asOf);
  const upTo = payments.filter((p) => dayNo(p.date) <= today);
  const charges = fees.filter((f) => dayNo(f.date) <= today);
  const paid = paidDates(schedule, upTo);
  const due = schedule.filter((r) => dayNo(r.dueDate) <= today);

  const interestCharged = sumBy(due, (r) => r.interestPaise);
  const principalCharged = sumBy(due, (r) => r.principalPaise);
  const principalTotal = sumBy(schedule, (r) => r.principalPaise);
  const paidI = sumBy(upTo, (p) => p.interestPaise);
  const paidP = sumBy(upTo, (p) => p.principalPaise);
  const paidF = sumBy(upTo, (p) => p.feesPaise);
  const late = lateCharges(schedule, paid, asOf, config);
  const feesCharged = sumBy(late, (l) => l.paise) + sumBy(charges, (c) => c.amountPaise);

  const interestDuePaise = max0(interestCharged - paidI);
  const principalDuePaise = max0(principalCharged - paidP);
  const feesPaise = max0(feesCharged - paidF);
  const principalOutstandingPaise = max0(principalTotal - paidP);

  // What is left of each due instalment (oldest first is paid first).
  let restI = paidI;
  let restP = paidP;
  const overdue: EmiOverdueInstalment[] = [];
  for (const r of due) {
    const i = min(restI, r.interestPaise);
    const p = min(restP, r.principalPaise);
    restI -= i;
    restP -= p;
    if (i < r.interestPaise || p < r.principalPaise) {
      overdue.push({ no: r.no, dueDate: r.dueDate, interestPaise: r.interestPaise - i, principalPaise: r.principalPaise - p, daysPastDue: today - dayNo(r.dueDate) });
    }
  }
  const nextRow = schedule.find((r) => dayNo(r.dueDate) > today) ?? null;
  const totalDuePaise = feesPaise + interestDuePaise + principalDuePaise;

  const explain: string[] = [];
  explain.push(`${due.length} of ${schedule.length} EMIs due by ${day(asOf)}; ${paid.filter((d) => d !== null).length} paid in full`);
  for (const o of overdue) {
    explain.push(`EMI ${o.no} (due ${day(o.dueDate)}): ${formatINR(o.interestPaise)} interest and ${formatINR(o.principalPaise)} principal unpaid${o.daysPastDue > 0 ? `, ${o.daysPastDue} day(s) late` : ', due today'}`);
  }
  const lc = config.lateCharge;
  for (const l of late) {
    explain.push(`Late charge ${formatINR(l.paise)} for EMI ${l.no}: not paid within ${lc.kind === 'NONE' ? 0 : lc.graceDays} grace day(s) (charged from ${l.from})`);
  }
  for (const c of charges) explain.push(`${c.feeKind === 'BOUNCE' ? 'Bounce' : 'Foreclosure'} charge ${formatINR(c.amountPaise)} on ${day(c.date)}`);
  if (paidF > 0n) explain.push(`Charges paid so far ${formatINR(paidF)}`);
  explain.push(`Due now: charges ${formatINR(feesPaise)} + interest ${formatINR(interestDuePaise)} + principal ${formatINR(principalDuePaise)} = ${formatINR(totalDuePaise)}`);
  explain.push(`Principal still to repay ${formatINR(principalOutstandingPaise)} (of ${formatINR(principalTotal)})`);
  if (nextRow) explain.push(`Next EMI ${nextRow.no}: ${formatINR(nextRow.emiPaise)} on ${day(nextRow.dueDate)}`);

  return {
    asOf, overdue, feesPaise, interestDuePaise, principalDuePaise, principalOutstandingPaise, totalDuePaise,
    next: nextRow ? { no: nextRow.no, dueDate: nextRow.dueDate, emiPaise: nextRow.emiPaise } : null,
    interestChargedPaise: interestCharged, feesChargedPaise: feesCharged, paidInstalments: paid.filter((d) => d !== null && dayNo(d) <= today).length,
    explain,
  };
}

const BUCKET_LABEL: Record<EmiAllocationBucket, string> = { FEES: 'charges', INTEREST: 'interest', PRINCIPAL: 'principal' };

/**
 * Splits a counter payment over the dues in config.allocationOrder (used by A's payment screen through the dues
 * provider): each bucket in turn takes what is due in it (within a bucket the oldest instalment first — emiDues), and
 * whatever is left is the excess (MMGC 1.2: the customer chooses credit or a refund). Principal not yet due is never
 * taken here: paying a loan off early is a foreclosure (foreclosureQuote).
 */
export function allocateEmiPayment(amountPaise: bigint, dues: EmiDues, order: readonly EmiAllocationBucket[]): EmiAllocation {
  if (amountPaise <= 0n) throw new RangeError('A payment is more than zero');
  if (order.length !== 3 || new Set(order).size !== 3) throw new RangeError('The allocation order names fees, interest and principal once each');
  const due: Record<EmiAllocationBucket, bigint> = { FEES: dues.feesPaise, INTEREST: dues.interestDuePaise, PRINCIPAL: dues.principalDuePaise };
  let left = amountPaise;
  const lines = order.map((bucket) => {
    const paise = min(left, max0(due[bucket]));
    left -= paise;
    return { bucket, paise };
  });
  const of = (b: EmiAllocationBucket) => lines.find((l) => l.bucket === b)!.paise;
  return { feesPaise: of('FEES'), interestPaise: of('INTEREST'), principalPaise: of('PRINCIPAL'), excessPaise: left, lines };
}

/** Plain-English lines for an allocation (shown before the person confirms). */
export function explainEmiAllocation(a: EmiAllocation): string[] {
  return [
    ...a.lines.filter((l) => l.paise > 0n).map((l) => `${formatINR(l.paise)} to ${BUCKET_LABEL[l.bucket]}`),
    ...(a.excessPaise > 0n ? [`${formatINR(a.excessPaise)} more than is due (the customer chooses: keep it as credit or have it refunded)`] : []),
  ];
}

/**
 * The amount to close an EMI loan early on `asOf` per config.foreclosure (answer 1.10 TBC — the MD's choices):
 * - allowed once `allowedAfterInstalments` EMIs are paid in full;
 * - principal: all the principal not yet repaid;
 * - interest: what is unpaid of the EMIs already due, plus — TO_NEXT_EMI_DATE — the next EMI's interest in full, or —
 *   TO_FORECLOSURE_DATE — nothing more on an EMI date (interest for part of an EMI month needs a rule the scheme does not
 *   hold yet: EmiRuleRequiredError);
 * - charges: unpaid charges (emiDues) plus the foreclosure charge: NONE, PERCENT_OF_OUTSTANDING (of the principal
 *   still to repay, rounded per the scheme's rounding) or FIXED.
 * Once a FORECLOSURE charge is recorded (FEE_CHARGE), it is not charged again: it is among the unpaid charges.
 */
export function foreclosureQuote(
  schedule: readonly EmiInstalment[], payments: readonly EmiPaymentLike[], fees: readonly EmiFeeChargeLike[], asOf: string, config: EmiSchemeConfig,
): EmiForeclosureQuote {
  const d = emiDues(schedule, payments, fees, asOf, config);
  const fc = config.foreclosure;
  const today = dayNo(asOf);
  const explain: string[] = [];
  const nextRow = schedule.find((r) => dayNo(r.dueDate) > today) ?? null;
  // C-5 (final review): on or after the last EMI date every instalment has fallen due, so nothing is closed EARLY — the
  // amount is what is unpaid of the schedule (+ charges); no foreclosure charge and no "after N EMIs" rule.
  const matured = nextRow === null;
  const allowed = matured || d.paidInstalments >= fc.allowedAfterInstalments;
  const refusal = allowed ? null
    : `This loan can be closed early after ${fc.allowedAfterInstalments} EMI(s) are paid; ${d.paidInstalments} ${d.paidInstalments === 1 ? 'is' : 'are'} paid so far.`;
  if (matured) explain.push('Every EMI has fallen due: closing now is not early, so no foreclosure charge applies');

  let extraInterest = 0n;
  if (d.principalOutstandingPaise > 0n && nextRow) {
    if (fc.interest === 'TO_NEXT_EMI_DATE') {
      extraInterest = nextRow.interestPaise;
      explain.push(`Interest of the next EMI (${nextRow.no}, due ${day(nextRow.dueDate)}) in full: ${formatINR(extraInterest)}`);
    } else {
      // On an EMI date the month just ended is in the dues; between EMI dates part of a month would need a day rule.
      const onEmiDate = schedule.some((r) => r.dueDate === asOf);
      if (!onEmiDate) throw new EmiRuleRequiredError(FORECLOSURE_DAYS_RULE_MESSAGE, 'FORECLOSURE_INTEREST_DAYS');
      explain.push(`Interest up to ${day(asOf)} (an EMI date): the EMIs due so far`);
    }
  }
  const alreadyCharged = fees.some((f) => f.feeKind === 'FORECLOSURE' && dayNo(f.date) <= today);
  let chargePaise = 0n;
  const ch = fc.charge;
  if (!alreadyCharged && !matured && d.principalOutstandingPaise > 0n) {
    if (ch.kind === 'PERCENT_OF_OUTSTANDING') {
      chargePaise = roundR(rat(d.principalOutstandingPaise * BigInt(ch.bps), 10_000n), config.rounding.mode, config.rounding.tieBreak);
      explain.push(`Foreclosure charge ${formatBps(ch.bps)} of ${formatINR(d.principalOutstandingPaise)} = ${formatINR(chargePaise)}`);
    } else if (ch.kind === 'FIXED') {
      chargePaise = BigInt(ch.paise);
      explain.push(`Foreclosure charge (fixed) ${formatINR(chargePaise)}`);
    } else {
      explain.push('No foreclosure charge');
    }
  }
  const interestPaise = d.interestDuePaise + extraInterest;
  const totalPaise = d.principalOutstandingPaise + interestPaise + d.feesPaise + chargePaise;
  return {
    asOf, allowed, refusal, principalPaise: d.principalOutstandingPaise, interestPaise, feesPaise: d.feesPaise, chargePaise, totalPaise,
    explain: [
      ...d.explain,
      ...explain,
      `To close on ${day(asOf)}: principal ${formatINR(d.principalOutstandingPaise)} + interest ${formatINR(interestPaise)} + charges ${formatINR(d.feesPaise + chargePaise)} = ${formatINR(totalPaise)}`,
    ],
  };
}
