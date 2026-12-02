// Owner: 3a track E. Every money rule of a scheme version (scheme config v2) in plain words, for {{schemeTerms}}.
// Each enum choice has its own sentence (exhaustive switches), so a new option fails typecheck until it is worded.
import { formatBps, needsPartMonthAfterByDays, type AllocationBucket, type SchemeConfigV2 } from '@mmgc/domain';
import { pdfDate } from './format';

/**
 * Every field of scheme config v2, classified. `satisfies Record<keyof SchemeConfigV2, …>` makes a new field (e.g. a
 * new money rule from the interest engine) a type error here until it is classified; a 'worded' field must also get a
 * variant in terms.test.ts, which checks that changing it changes the agreement wording.
 */
export const SCHEME_RULE_WORDING = {
  schemaVersion: 'not-a-charging-rule',
  interestBasis: 'worded',
  rateBps: 'worded',
  dayCount: 'worded',
  monthlyToDaily: 'worded',
  annualToDaily: 'worded',
  minimumDays: 'worded',
  graceDays: 'worded',
  penalRateBps: 'worded',
  penalBasis: 'worded',
  penalStart: 'worded',
  penalFrom: 'worded',
  partMonthAsFull: 'worded',
  partMonthCharge: 'worded',
  partMonthAppliesOn: 'worded',
  /** Money review I-2 (2 Dec): only for a part month counted as ONE month on any settlement (needsPartMonthAfterByDays). */
  partMonthAfterByDays: 'worded',
  monthCounting: 'worded',
  interestDueCycle: 'worded',
  firstStubCycle: 'worded',
  roundingMode: 'worded',
  roundingTieBreak: 'worded',
  roundingApplies: 'worded',
  allocationOrder: 'worded',
  /** Sets the eligible amount at appraisal (stated on the slip); it does not charge the borrower. */
  loanPerGramPaise: 'not-a-charging-rule',
  maxLtvBps: 'worded',
  tenure: 'worded',
  /** Limits on the loan amount when booking; they do not charge the borrower. */
  minAmountPaise: 'not-a-charging-rule',
  maxAmountPaise: 'not-a-charging-rule',
  /** EMI loans (Stage 3b); a gold loan's config has null. */
  emiMethod: 'not-a-charging-rule',
} as const satisfies Record<keyof SchemeConfigV2, 'worded' | 'not-a-charging-rule'>;

/** The fields the agreement states in plain words. */
export type WordedSchemeRule = { [K in keyof typeof SCHEME_RULE_WORDING]: (typeof SCHEME_RULE_WORDING)[K] extends 'worded' ? K : never }[keyof typeof SCHEME_RULE_WORDING];

const never = (x: never): never => {
  throw new Error(`Unexplained scheme option: ${String(x)}`);
};

const period = (t: SchemeConfigV2): string => (t.interestBasis === 'MONTHLY_RATE' ? 'month' : 'year');

/** '3% per month' / '18.75% per year'. */
export const interestRateText = (t: SchemeConfigV2): string => `${formatBps(t.rateBps)} per ${period(t)}`;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** '12 months' / '90 days'. */
export const tenureText = (t: SchemeConfigV2): string =>
  t.tenure.unit === 'MONTHS' ? plural(t.tenure.count, 'month', 'months') : plural(t.tenure.count, 'day', 'days');

/** The loan date plus the tenure: the one helper in @mmgc/domain, which the interest engine also uses (M-6). */
export { tenureEndDate } from '@mmgc/domain';

function dailyLine(t: SchemeConfigV2): string {
  if (t.interestBasis === 'ANNUAL_RATE') {
    switch (t.annualToDaily) {
      case 'DIV_365': return 'Daily interest: the yearly rate divided by 365 for each day.';
      case 'DIV_DAYS_IN_YEAR': return 'Daily interest: the yearly rate divided by the number of days in that year (365, or 366 in a leap year) for each day.';
      case null: throw new RangeError('A yearly rate needs its daily conversion');
      default: return never(t.annualToDaily);
    }
  }
  switch (t.monthlyToDaily) {
    case 'DIV_30': return 'Daily interest: the monthly rate divided by 30 for each day.';
    case 'ANNUAL_365': return 'Daily interest: the monthly rate multiplied by 12 and divided by 365 for each day.';
    case 'CALENDAR_MONTH_THEN_DAILY':
      return `Daily interest: whole months are charged at the monthly rate; the remaining days are charged at the monthly rate divided by ${
        t.monthCounting === 'BLOCKS_OF_30_DAYS' ? '30' : 'the number of days in that month of the loan'} for each day.`;
    case null: throw new RangeError('A monthly rate needs its daily conversion');
    default: return never(t.monthlyToDaily);
  }
}

function dayCountLine(t: SchemeConfigV2): string {
  switch (t.dayCount) {
    case 'LOAN_DAY_CHARGED_ASOF_NOT':
      return 'Days charged: the loan date is charged and the day of payment or closing is not (a loan from 1 Jan to 31 Jan is charged 30 days; a loan closed on the day it was taken, 0 days).';
    case 'BOTH_DAYS_CHARGED':
      return 'Days charged: both the loan date and the day of payment or closing are charged (a loan from 1 Jan to 31 Jan is charged 31 days; a loan closed on the day it was taken, 1 day).';
    default: return never(t.dayCount);
  }
}

/** Only where months are counted (monthCounting set) on a monthly rate; true for every part-month combination. */
function partMonthLine(t: SchemeConfigV2): string {
  const pm = t.partMonthAsFull;
  if (!pm) return 'Part months: a part month is charged only for its days.';
  let when: string;
  let rest: string;
  switch (t.partMonthAppliesOn) {
    case 'CLOSING_ONLY': when = 'only when the loan is closed'; rest = 'At other times, and when shorter, a part month is charged only for its days.'; break;
    case 'ANY_SETTLEMENT': when = 'at any payment, closing or statement'; rest = 'A shorter part month is charged only for its days.'; break;
    case null: throw new RangeError('A part month counted as full needs to say when it applies');
    default: return never(t.partMonthAppliesOn);
  }
  let cost: string;
  switch (t.partMonthCharge) {
    // CALENDAR_MONTH_THEN_DAILY: a whole month already costs the monthly rate.
    case null: cost = ' at the monthly rate'; break;
    case 'ONE_MONTH_AT_MONTHLY_RATE': cost = ' — exactly one month at the monthly rate'; break;
    case 'EXTEND_TO_MONTH_END_DAYS': cost = ' — the days to the end of that month are charged at the daily rate'; break;
    default: return never(t.partMonthCharge);
  }
  const line = `Part months: ${when}, a part month of ${plural(pm.thresholdDays, 'day', 'days')} or more is charged as a full month${cost}. ${rest}`;
  return needsPartMonthAfterByDays(t) ? `${line} ${afterByDaysSentence(t)}` : line;
}

/** Money review I-2: a part month that counts as one month after an earlier payment in it charged some days by days. */
function afterByDaysSentence(t: SchemeConfigV2): string {
  switch (t.partMonthAfterByDays) {
    case 'MONTH_COSTS_ONE_MONTH':
      return 'If an earlier payment already charged some days of that month by the day, the month still costs exactly one month in all: the rest of it costs one month less what was already charged (never less than nothing).';
    case 'DAYS_KEPT_PLUS_MONTHLY_SHARE':
      return 'If an earlier payment already charged some days of that month by the day, those days keep that charge and each remaining day of the month costs the monthly rate divided by the number of days in that month.';
    // Missing on a version saved before 2 Dec (missingSchemeRules): no new loan is booked under it, but a loan already
    // booked under it still gets its documents (2 Dec review I1) — they say the rule is not set.
    case null:
      return 'If an earlier payment already charged some days of that month by the day, how the rest of that month is charged is not set in this scheme yet.';
    default: return never(t.partMonthAfterByDays);
  }
}

function monthLine(t: SchemeConfigV2): string | null {
  switch (t.monthCounting) {
    case null: return null;
    case 'CALENDAR_FROM_LOAN_DATE':
      return "A month of the loan runs from the loan date to the same date in the next month (or that month's last day when it has no such date).";
    case 'BLOCKS_OF_30_DAYS': return 'A month of the loan is every 30 days from the loan date.';
    default: return never(t.monthCounting);
  }
}

function dueLine(t: SchemeConfigV2): string {
  const c = t.interestDueCycle;
  switch (c.kind) {
    case 'DAYS': return c.days === 1 ? 'Interest falls due every day.' : `Interest falls due every ${c.days} days from the loan date.`;
    case 'MONTHLY_ON_LOAN_DAY': return "Interest falls due every month on the loan date (or that month's last day when it has no such date).";
    case 'CALENDAR_MONTH_END': {
      let stub: string;
      switch (t.firstStubCycle) {
        case 'OWN_CYCLE':
          stub = 'the first part month falls due at the end of its own month (a loan of 20 Jan has its first interest due on 31 Jan)'; break;
        case 'FOLD_INTO_NEXT':
          stub = 'the first part month is added to the next month (a loan of 20 Jan has its first interest, from 20 Jan, due at the end of February)'; break;
        case null: throw new RangeError('Dues at each month end need to say how the first part month falls due');
        default: return never(t.firstStubCycle);
      }
      return `Interest falls due on the last day of every calendar month. For a loan not taken on the 1st, ${stub}.`;
    }
    default: return never(c);
  }
}

function penalLines(t: SchemeConfigV2): string[] {
  if (t.penalRateBps === 0) return ['No penal interest is charged.'];
  const afterTenure = t.penalStart === 'AFTER_TENURE_END';
  const grace = t.graceDays === 0
    ? `Grace: none; penal can start the day after ${afterTenure ? 'the tenure ends' : 'a due date'}.`
    : `Grace: ${plural(t.graceDays, 'day', 'days')} after ${afterTenure ? 'the tenure ends' : 'each due date'}.`;
  let basis: string;
  switch (t.penalBasis) {
    case 'PRINCIPAL': basis = 'the principal'; break;
    case 'OVERDUE_INTEREST': basis = 'the overdue interest'; break;
    case null: throw new RangeError('A penal rate needs its basis');
    default: return never(t.penalBasis);
  }
  let start: string;
  switch (t.penalStart) {
    case 'AFTER_INTEREST_DUE': start = 'interest is not paid by its due date'; break;
    case 'AFTER_TENURE_END': start = 'the loan is not closed by the end of its tenure'; break;
    case null: throw new RangeError('A penal rate needs its start rule');
    default: return never(t.penalStart);
  }
  let from: string;
  switch (t.penalFrom) {
    case 'DUE_DATE':
      from = `${afterTenure ? 'from the tenure end date itself' : 'from the due date itself'}${t.graceDays > 0 ? ' (the grace days are charged too)' : ''}`;
      break;
    case 'GRACE_END':
      from = t.graceDays > 0 ? 'from the day after the grace days end' : afterTenure ? 'from the day after the tenure ends' : 'from the day after the due date';
      break;
    case null: throw new RangeError('A penal rate needs the day it is charged from');
    default: return never(t.penalFrom);
  }
  const graceClause = t.graceDays === 0 ? '' : ` and the ${t.graceDays} grace ${t.graceDays === 1 ? 'day has' : 'days have'} passed`;
  return [grace, `Penal interest: ${formatBps(t.penalRateBps)} per ${period(t)} on ${basis}. It starts when ${start}${graceClause}, and is then charged ${from}.`];
}

function roundingLine(t: SchemeConfigV2): string {
  let mode: string;
  let unit: string;
  switch (t.roundingMode) {
    case 'PAISA': mode = 'to the nearest paisa'; unit = 'paisa'; break;
    case 'RUPEE': mode = 'to the nearest rupee'; unit = 'rupee'; break;
    case 'RUPEE_UP': mode = 'up to the next whole rupee'; unit = 'rupee'; break;
    default: return never(t.roundingMode);
  }
  let tie = '';
  switch (t.roundingTieBreak) {
    case null: break;
    case 'HALF_UP': tie = ' (an exact half is rounded up)'; break;
    case 'HALF_EVEN': tie = ` (an exact half is rounded to the even ${unit})`; break;
    default: return never(t.roundingTieBreak);
  }
  let scope: string;
  switch (t.roundingApplies) {
    case 'PER_DAY': scope = "for each day's charge, before the days are added up"; break;
    case 'PER_BREAKDOWN_LINE': scope = 'once for each line of the interest breakdown (one rate over one period)'; break;
    case 'PER_STATEMENT': scope = 'only the total of each statement or payment (not each line)'; break;
    default: return never(t.roundingApplies);
  }
  return `Rounding: amounts are rounded ${mode}${tie}, ${scope}.`;
}

const BUCKET: Record<AllocationBucket, string> = { INTEREST: 'interest', PENAL: 'penal interest', PRINCIPAL: 'principal' };

/**
 * Every rule the loan is charged by, one sentence each, in a fixed order: rate, daily conversion, days charged, month
 * counting, part months, minimum days, due cycle (+ first part month), grace + penal, rounding, allocation, tenure
 * (+ end date), maximum LTV.
 */
export function schemeTermsLines(t: SchemeConfigV2, ctx: { tenureEndDate?: string | null } = {}): string[] {
  const lines: string[] = [
    `Interest: ${interestRateText(t)}, simple interest on the outstanding principal, charged for each day the loan is open.`,
    dailyLine(t),
    dayCountLine(t),
  ];
  const month = monthLine(t);
  if (month) lines.push(month);
  // Part months exist only where whole months are counted (monthCounting is set exactly then).
  if (t.interestBasis === 'MONTHLY_RATE' && t.monthCounting !== null) {
    lines.push(partMonthLine(t));
  }
  lines.push(t.minimumDays === 0
    ? 'Minimum interest: there is no minimum interest period.'
    : `Minimum interest: if the loan is closed early, interest is charged for at least ${plural(t.minimumDays, 'day', 'days')}.`);
  lines.push(dueLine(t), ...penalLines(t), roundingLine(t));
  const [a, b, c] = t.allocationOrder.map((x) => BUCKET[x]);
  lines.push(`Payments are applied first to ${a}, then to ${b}, then to ${c}.`);
  lines.push(`Tenure: ${tenureText(t)}${ctx.tenureEndDate ? `, ending on ${pdfDate(ctx.tenureEndDate)}` : ''}.`);
  if (t.maxLtvBps !== null) lines.push(`Maximum loan-to-value: ${formatBps(t.maxLtvBps)} of the gold's value.`);
  return lines;
}
