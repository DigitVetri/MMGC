// Stage 7 · D — investors and investments (PDF §2.1, §7.7, §13.3, §17): the settings MMGC's lawyer, CA and MDs choose
// (all REQUIRED — nothing is recordable until set), the DigitalVetri operating defaults, and the pure maths: the payout
// schedule (investorInterestSchedule), TDS on a payout (tdsOnPayout) and the working-day shift. No DB, clock or randomness.
import { z } from 'zod';
import { addMonthsClamped, dayNo, isoOf } from './interest-math';

const paise = z.string().regex(/^\d{1,15}$/, 'Enter an amount in paise');
const positivePaise = paise.refine((v) => v !== '0', 'Enter an amount greater than zero');
const bps = z.number().int().min(0).max(100_00);

// ------------------------------------------------------------------------------------------------ who may invest

/** Who the investor is to MMGC (S7-Q3, the lawyer's answer). */
export const INVESTOR_RELATIONS = ['MD_PARTNER_DIRECTOR', 'RELATIVE', 'MEMBER_SHAREHOLDER', 'OTHER_PERSON'] as const;
export type InvestorRelation = (typeof INVESTOR_RELATIONS)[number];
/** The investor's legal form (S7-Q3 "kinds"; TDS rates may differ by form — 7.220). */
export const INVESTOR_FORMS = ['INDIVIDUAL', 'HUF', 'FIRM', 'COMPANY', 'TRUST', 'NON_RESIDENT'] as const;
export type InvestorForm = (typeof INVESTOR_FORMS)[number];

/** investors.eligibility (REQUIRED, the lawyer's answer to S7-Q3): only these relations and forms may be recorded. */
export const investorsEligibilitySchema = z.object({
  relations: z.array(z.enum(INVESTOR_RELATIONS)).min(1, 'Choose at least one').refine((l) => new Set(l).size === l.length, 'Each once'),
  forms: z.array(z.enum(INVESTOR_FORMS)).min(1, 'Choose at least one').refine((l) => new Set(l).size === l.length, 'Each once'),
}).strict();
export type InvestorsEligibility = z.infer<typeof investorsEligibilitySchema>;

export const INVESTOR_HOLD_KINDS = ['DEATH', 'KYC_EXPIRED', 'BANK_UNVERIFIED', 'DISPUTE', 'ATTACHMENT', 'OTHER'] as const;
export type InvestorHoldKind = (typeof INVESTOR_HOLD_KINDS)[number];

// ------------------------------------------------------------------------------------------------ the product terms

export const PAYOUT_FREQUENCIES = ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'AT_MATURITY'] as const;
export type PayoutFrequency = (typeof PAYOUT_FREQUENCIES)[number];
export const FREQUENCY_MONTHS: Record<Exclude<PayoutFrequency, 'AT_MATURITY'>, number> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 };

/**
 * investments.terms (REQUIRED, MMGC's MDs — 7.181–7.191): how interest is counted and paid.
 * - method MONTHLY_FLAT: the yearly rate ÷ 12 for every month whatever its days (a broken month by days ÷ that month's days);
 *   DAILY_365: the yearly rate × days ÷ 365, or ÷ 366 for the days that fall in a leap year when leapYear366.
 * - interestFrom: the day the money reaches MMGC's bank, the next day, or the date written on the receipt.
 * - payoutDay OWN_DATE: each investment's own monthly date; FIXED: day `fixedDay` of the month for everyone.
 * - firstPeriod (FIXED payout day only): a broken first period is paid pro-rata with the first payout, or earns nothing
 *   (interest starts from the first payout day). lastPeriod: a broken last period is paid pro-rata, or not at all.
 * - compounding: for AT_MATURITY investments only (NONE = simple).
 * - rounding of each payout's interest.
 */
export const investmentTermsSchema = z.object({
  method: z.enum(['MONTHLY_FLAT', 'DAILY_365'], 'Choose how interest is counted'),
  leapYear366: z.boolean(),
  interestFrom: z.enum(['MONEY_DAY', 'NEXT_DAY', 'RECEIPT_DATE'], 'Choose from which date interest runs'),
  frequencies: z.array(z.enum(PAYOUT_FREQUENCIES)).min(1, 'Choose at least one').refine((l) => new Set(l).size === l.length, 'Each once'),
  compounding: z.enum(['NONE', 'MONTHLY', 'QUARTERLY', 'YEARLY'], 'Choose the compounding for paid-at-maturity investments'),
  payoutDay: z.enum(['OWN_DATE', 'FIXED'], 'Choose when payouts are made'),
  fixedDay: z.number().int().min(1).max(28).nullable(),
  firstPeriod: z.enum(['PRO_RATA', 'FROM_NEXT_PERIOD'], 'Choose how a broken first period is paid'),
  lastPeriod: z.enum(['PRO_RATA', 'COMPLETED_ONLY'], 'Choose how a broken last period is paid'),
  rounding: z.enum(['NEAREST_RUPEE', 'DOWN_RUPEE', 'PAISA'], 'Choose the rounding'),
  tenureMonths: z.array(z.number().int().min(1).max(240)).min(1, 'Enter at least one tenure'),
  minAmountPaise: positivePaise,
  maxAmountPaise: positivePaise.nullable(),
  lockInMonths: z.number().int().min(0).max(240),
}).strict()
  .refine((v) => v.payoutDay !== 'FIXED' || v.fixedDay !== null, { message: 'Enter the payout day', path: ['fixedDay'] })
  .refine((v) => v.maxAmountPaise === null || BigInt(v.maxAmountPaise) >= BigInt(v.minAmountPaise), { message: 'At least the minimum', path: ['maxAmountPaise'] });
export type InvestmentTerms = z.infer<typeof investmentTermsSchema>;

/**
 * investments.rates (REQUIRED, 7.178–7.180): NEGOTIATED (any rate, recorded per investment), CARD (only the card's rate
 * for the amount and tenure), CARD_DEFAULT (the card's rate; another rate needs an MD's approval). seniorExtraBps is
 * added for investors aged 60 or more when set.
 */
export const investmentRatesSchema = z.object({
  mode: z.enum(['NEGOTIATED', 'CARD', 'CARD_DEFAULT'], 'Choose how rates are set'),
  card: z.array(z.object({ minAmountPaise: paise, minMonths: z.number().int().min(1).max(240), rateBpsPerYear: bps.min(1) }).strict()).max(50),
  seniorExtraBps: bps.nullable(),
}).strict().refine((v) => v.mode === 'NEGOTIATED' || v.card.length > 0, { message: 'Enter the rate card', path: ['card'] });
export type InvestmentRates = z.infer<typeof investmentRatesSchema>;

/** The card's rate for an amount and tenure: the highest-threshold row the investment meets (amount first, then months). */
export function cardRateBps(rates: InvestmentRates, amountPaise: bigint, months: number, senior: boolean): number | null {
  const rows = rates.card.filter((r) => BigInt(r.minAmountPaise) <= amountPaise && r.minMonths <= months)
    .sort((a, b) => (BigInt(b.minAmountPaise) > BigInt(a.minAmountPaise) ? 1 : BigInt(b.minAmountPaise) < BigInt(a.minAmountPaise) ? -1 : b.minMonths - a.minMonths));
  if (rows.length === 0) return null;
  return rows[0]!.rateBpsPerYear + (senior && rates.seniorExtraBps ? rates.seniorExtraBps : 0);
}

/** investments.approvalLimits (REQUIRED, 7.173): does accepting an investment need an MD — never, above an amount, always. */
export const investmentApprovalSchema = z.object({
  mdApproval: z.enum(['NO', 'ABOVE', 'ALWAYS'], 'Choose when an MD approves'),
  abovePaise: positivePaise.nullable(),
}).strict().refine((v) => v.mdApproval !== 'ABOVE' || v.abovePaise !== null, { message: 'Enter the amount', path: ['abovePaise'] });

/** investments.payoutApproval (REQUIRED, 7.211): Accounts' check is enough, an MD above an amount per payout, or an MD approves each run. */
export const investmentPayoutApprovalSchema = z.object({
  mode: z.enum(['ACCOUNTS', 'MD_ABOVE', 'MD_RUN'], 'Choose who approves payouts'),
  abovePaise: positivePaise.nullable(),
}).strict().refine((v) => v.mode !== 'MD_ABOVE' || v.abovePaise !== null, { message: 'Enter the amount', path: ['abovePaise'] });

/** funding.cashAllowed (REQUIRED, the CA — 7.206, 7.212): investor money in and payouts by bank only, or cash below cash.limits. */
export const fundingCashAllowedSchema = z.object({
  investorMoneyIn: z.enum(['BANK_ONLY', 'CASH_BELOW_LIMIT'], 'Choose'),
  investorPayouts: z.enum(['BANK_ONLY', 'CASH_BELOW_LIMIT'], 'Choose'),
}).strict();

/** investments.signer (REQUIRED, 7.231): who signs the agreement and receipt for MMGC. */
export const investmentSignerSchema = z.object({
  signer: z.enum(['ANY_MD', 'BOTH_MDS', 'AUTHORISED'], 'Choose who signs'),
  authorisedName: z.string().trim().min(2).max(120).nullable(),
}).strict().refine((v) => v.signer !== 'AUTHORISED' || v.authorisedName !== null, { message: 'Enter the name', path: ['authorisedName'] });

/**
 * investments.withdrawal (REQUIRED, 7.192–7.195): early withdrawal (not allowed; after lock-in at a reduced rate for the
 * time held; or with a charge on the amount), notice days, part withdrawals (minimum and what must stay) and approvals.
 */
export const investmentWithdrawalSchema = z.object({
  early: z.enum(['NOT_ALLOWED', 'REDUCED_RATE', 'CHARGE'], 'Choose'),
  reducedRateBps: bps.nullable(),
  chargeBps: bps.nullable(),
  noticeDays: z.number().int().min(0).max(365),
  part: z.object({ minPaise: positivePaise, mustStayPaise: paise }).strict().nullable(),
  approval: z.enum(['ONE_MD', 'BOTH_ABOVE'], 'Choose who approves'),
  bothAbovePaise: positivePaise.nullable(),
}).strict()
  .refine((v) => v.early !== 'REDUCED_RATE' || v.reducedRateBps !== null, { message: 'Enter the reduced rate', path: ['reducedRateBps'] })
  .refine((v) => v.early !== 'CHARGE' || v.chargeBps !== null, { message: 'Enter the charge', path: ['chargeBps'] })
  .refine((v) => v.approval !== 'BOTH_ABOVE' || v.bothAbovePaise !== null, { message: 'Enter the amount', path: ['bothAbovePaise'] });
export type InvestmentWithdrawal = z.infer<typeof investmentWithdrawalSchema>;

/** investments.maturity (REQUIRED, 7.198–7.199): with no instruction — repay, renew for the same tenure at the then rate, or hold; interest after maturity. */
export const investmentMaturitySchema = z.object({
  noInstruction: z.enum(['REPAY', 'RENEW', 'HOLD'], 'Choose'),
  afterMaturity: z.enum(['STOPS', 'SAME_RATE', 'OTHER_RATE'], 'Choose'),
  afterMaturityRateBps: bps.nullable(),
  frequencyChange: z.boolean(),
}).strict().refine((v) => v.afterMaturity !== 'OTHER_RATE' || v.afterMaturityRateBps !== null, { message: 'Enter the rate', path: ['afterMaturityRateBps'] });

/** investments.onDeath (REQUIRED, S7-Q11): payouts stop and interest runs until the claim is settled, or interest stops on the date of death. */
export const investmentOnDeathSchema = z.object({
  interest: z.enum(['RUNS_UNTIL_SETTLED', 'STOPS_ON_DEATH'], 'Choose'),
  documents: z.string().trim().min(3).max(500),
}).strict();

/** investments.openingInterestFrom (REQUIRED, S7-Q9): opening investments earn from the "paid up to" date in the file, or from the start date less what was paid. */
export const openingInterestFromSchema = z.enum(['PAID_UP_TO', 'START_DATE'], 'Choose');

/** investments.loanAgainst (REQUIRED, S7-Q8): no loans against investments, or up to a share. */
export const investmentLoanAgainstSchema = z.object({ allowed: z.boolean(), maxBps: bps.nullable() }).strict()
  .refine((v) => !v.allowed || v.maxBps !== null, { message: 'Enter the share', path: ['maxBps'] });

/** investments.notices (DigitalVetri defaults DV 7.188, 7.201, 7.202, 7.232–7.236). */
export const investmentNoticesSchema = z.object({
  holiday: z.enum(['PREVIOUS', 'NEXT']),
  maturityFlagDays: z.array(z.number().int().min(1).max(365)).min(1).max(3),
  askInvestorDays: z.number().int().min(1).max(365),
  statement: z.enum(['QUARTERLY', 'MONTHLY', 'ON_REQUEST']),
  email: z.boolean(),
  yearlySummary: z.boolean(),
}).strict();
export const INVESTMENT_NOTICES_DEFAULT: z.infer<typeof investmentNoticesSchema> = {
  holiday: 'PREVIOUS', maturityFlagDays: [30, 7], askInvestorDays: 30, statement: 'QUARTERLY', email: true, yearlySummary: true,
};

// ------------------------------------------------------------------------------------------------ TDS (the CA's rule)

/**
 * tds.investor (REQUIRED, the CA — 7.218–7.228, decision 28 Nov: per investor by Accounts on the CA's advice).
 * - mode PER_INVESTOR: each investor's rate as Accounts enters it; FIXED: one rate for all; PER_FORM: a rate per legal
 *   form, overridable per investor.
 * - thresholdPaise / seniorThresholdPaise: yearly interest (per financial year) at or below which nothing is deducted,
 *   counted per investor (all their investments) or per investment.
 * - onCrossing WHOLE_YEAR: the payout that crosses the threshold bears TDS on the year's interest so far (the usual
 *   reading of 194A); FROM_CROSSING: only on that payout and later ones.
 * - noPan BLOCK or HIGHER_RATE (noPanRateBps); inoperativePan AS_NO_PAN or HOLD; rounding of the TDS.
 */
export const tdsInvestorSchema = z.object({
  mode: z.enum(['PER_INVESTOR', 'FIXED', 'PER_FORM'], 'Choose how TDS is set'),
  section: z.string().trim().min(2).max(20),
  rateBps: bps,
  formRates: z.partialRecord(z.enum(INVESTOR_FORMS), bps),
  thresholdPaise: paise,
  seniorThresholdPaise: paise.nullable(),
  countPer: z.enum(['INVESTOR', 'INVESTMENT'], 'Choose'),
  onCrossing: z.enum(['WHOLE_YEAR', 'FROM_CROSSING'], 'Choose'),
  noPan: z.enum(['BLOCK', 'HIGHER_RATE'], 'Choose'),
  noPanRateBps: bps.nullable(),
  inoperativePan: z.enum(['AS_NO_PAN', 'HOLD'], 'Choose'),
  form15WarnAbovePaise: paise.nullable(),
  rounding: z.enum(['NEAREST_RUPEE', 'PAISA'], 'Choose'),
}).strict().refine((v) => v.noPan !== 'HIGHER_RATE' || v.noPanRateBps !== null, { message: 'Enter the no-PAN rate', path: ['noPanRateBps'] });
export type TdsInvestorRule = z.infer<typeof tdsInvestorSchema>;

/** An investor's TDS profile as Accounts sets it (DB investors.tds_*). */
export interface InvestorTdsProfile {
  form: InvestorForm;
  senior: boolean;
  pan: 'VALID' | 'NONE' | 'INOPERATIVE';
  /** PER_INVESTOR / override: the rate Accounts entered (bps), or null to use the rule's. */
  rateBps: number | null;
  /** Form 15G / 15H for this financial year (FY start ISO) — nothing deducted that year. */
  form15Fy: string | null;
  /** A lower-deduction certificate: rate and validity. */
  lowerCert: { rateBps: number; from: string; to: string } | null;
}

/** The financial year (1 April – 31 March) a date falls in, as its first day. */
export function financialYearStart(iso: string): string {
  const y = Number(iso.slice(0, 4)); const m = Number(iso.slice(5, 7));
  return `${m >= 4 ? y : y - 1}-04-01`;
}

export type TdsResult =
  | { kind: 'TDS'; tdsPaise: bigint; rateBps: number; section: string; basePaise: bigint; why: string }
  | { kind: 'NONE'; why: string }
  | { kind: 'HOLD'; why: string };

const roundTo = (num: bigint, den: bigint, unit: bigint, mode: 'NEAREST' | 'DOWN'): bigint => {
  // num/den paise, rounded to a multiple of unit paise.
  const q = num / (den * unit); const r = num - q * den * unit;
  if (mode === 'DOWN') return q * unit;
  return (r * 2n >= den * unit ? q + 1n : q) * unit;
};

/**
 * TDS on one payout of interest. `yearSoFarPaise` = interest already paid / credited this financial year in the same
 * counting scope (the investor's, or this investment's), before this payout; `yearTdsSoFarPaise` = TDS already deducted
 * in that scope. Worked examples in funding-investments.test.ts.
 */
export function tdsOnPayout(rule: TdsInvestorRule, profile: InvestorTdsProfile, p: {
  date: string; interestPaise: bigint; yearSoFarPaise: bigint; yearTdsSoFarPaise: bigint;
}): TdsResult {
  if (p.interestPaise <= 0n) return { kind: 'NONE', why: 'No interest in this payout.' };
  const fy = financialYearStart(p.date);
  if (profile.form15Fy === fy) return { kind: 'NONE', why: `Form 15G/15H given for the year from ${fy}.` };
  let rate: number; let why: string;
  const pan = profile.pan === 'INOPERATIVE' && rule.inoperativePan === 'HOLD' ? 'HOLD' : profile.pan === 'VALID' ? 'VALID' : 'NONE';
  if (pan === 'HOLD') return { kind: 'HOLD', why: 'The PAN is inoperative; payouts are held until it is fixed (Settings: TDS).' };
  if (pan === 'NONE') {
    if (rule.noPan === 'BLOCK' || rule.noPanRateBps === null) return { kind: 'HOLD', why: 'No valid PAN; investments without a PAN are not allowed (Settings: TDS).' };
    rate = rule.noPanRateBps; why = 'the no-PAN rate';
  } else if (profile.lowerCert && profile.lowerCert.from <= p.date && p.date <= profile.lowerCert.to) {
    rate = profile.lowerCert.rateBps; why = 'the lower-deduction certificate';
  } else if (profile.rateBps !== null && rule.mode !== 'FIXED') {
    rate = profile.rateBps; why = 'the investor\'s rate set by Accounts';
  } else if (rule.mode === 'PER_FORM' && rule.formRates[profile.form] !== undefined) {
    rate = rule.formRates[profile.form]!; why = `the rate for ${profile.form.toLowerCase().replace('_', '-')}s`;
  } else {
    rate = rule.rateBps; why = 'the normal rate';
  }
  const threshold = BigInt(profile.senior && rule.seniorThresholdPaise !== null ? rule.seniorThresholdPaise : rule.thresholdPaise);
  const yearTotal = p.yearSoFarPaise + p.interestPaise;
  if (yearTotal <= threshold) return { kind: 'NONE', why: `This year's interest (${yearTotal} paise) is within the threshold.` };
  const crossedNow = p.yearSoFarPaise <= threshold;
  const base = crossedNow && rule.onCrossing === 'WHOLE_YEAR' ? yearTotal : p.interestPaise;
  const unit = rule.rounding === 'NEAREST_RUPEE' ? 100n : 1n;
  let tds = roundTo(base * BigInt(rate), 10000n, unit, 'NEAREST');
  if (crossedNow && rule.onCrossing === 'WHOLE_YEAR') tds -= p.yearTdsSoFarPaise;
  if (tds < 0n) tds = 0n;
  if (tds > p.interestPaise) tds = p.interestPaise;
  return { kind: 'TDS', tdsPaise: tds, rateBps: rate, section: rule.section, basePaise: base, why: `${(rate / 100).toFixed(2)} % (${why}) on ${base} paise` };
}

// ------------------------------------------------------------------------------------------------ the schedule

export interface ScheduleInput {
  principalPaise: bigint;
  rateBpsPerYear: number;
  /** The first day interest runs (already per terms.interestFrom). */
  startDate: string;
  tenureMonths: number;
  frequency: PayoutFrequency;
  terms: Pick<InvestmentTerms, 'method' | 'leapYear366' | 'compounding' | 'payoutDay' | 'fixedDay' | 'firstPeriod' | 'lastPeriod' | 'rounding'>;
}

export interface ScheduleLine {
  seq: number;
  periodFrom: string;
  /** The last day of the period (inclusive); the payout is due the day after (its "due date"). */
  periodTo: string;
  dueDate: string;
  days: number;
  interestPaise: bigint;
  /** The principal paid back on this line (the last line only). */
  principalPaise: bigint;
  /** How the interest was counted, in words (for the explain view). */
  basis: string;
}

const isLeapY = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/**
 * Interest on `principal` for [from, toExclusive) as an exact fraction of paise {num, den}.
 * MONTHLY_FLAT: whole months at rate/12; a broken month by its days ÷ the days of the month it belongs to.
 * DAILY_365: rate × days ÷ 365 (÷ 366 for days in a leap year when leapYear366).
 */
function interestFraction(principal: bigint, rateBps: number, from: string, toExcl: string, method: 'MONTHLY_FLAT' | 'DAILY_365', leap366: boolean, anchor: string): { num: bigint; den: bigint; basis: string } {
  const P = principal * BigInt(rateBps);
  if (method === 'DAILY_365') {
    let d365 = 0; let d366 = 0;
    for (let d = dayNo(from); d < dayNo(toExcl); d++) {
      if (leap366 && isLeapY(Number(isoOf(d).slice(0, 4)))) d366++; else d365++;
    }
    // P·r/10000 × (d365/365 + d366/366) = P·r·(366·d365 + 365·d366) / (10000·365·366)
    if (d366 === 0) return { num: P * BigInt(d365), den: 10000n * 365n, basis: `${d365} days ÷ 365` };
    return { num: P * BigInt(366 * d365 + 365 * d366), den: 10000n * 365n * 366n, basis: `${d365} days ÷ 365 + ${d366} days ÷ 366` };
  }
  // Months stepped on the anchor's monthly dates (anchor + j months): a leading part-month, whole months, a trailing part.
  const at = (j: number) => addMonthsClamped(anchor, j);
  let j = monthsBetweenAnchor(anchor, from);
  let cur = from; let lead = 0n; let leadSpan = 1n; let months = 0; let trail = 0n; let trailSpan = 1n;
  if (at(j) !== cur) {
    const end = at(j + 1) < toExcl ? at(j + 1) : toExcl;
    lead = BigInt(dayNo(end) - dayNo(cur)); leadSpan = BigInt(dayNo(at(j + 1)) - dayNo(at(j)));
    cur = end; j++;
  }
  while (cur < toExcl && at(j + 1) <= toExcl) { months++; j++; cur = at(j); }
  if (cur < toExcl) { trail = BigInt(dayNo(toExcl) - dayNo(cur)); trailSpan = BigInt(dayNo(at(j + 1)) - dayNo(at(j))); }
  // P·r/10000/12 × (months + lead/leadSpan + trail/trailSpan)
  const num = P * (BigInt(months) * leadSpan * trailSpan + lead * trailSpan + trail * leadSpan);
  const parts = [lead > 0n ? `${lead}/${leadSpan}` : null, months > 0 ? `${months} month${months === 1 ? '' : 's'}` : null, trail > 0n ? `${trail}/${trailSpan}` : null].filter(Boolean);
  return { num, den: 10000n * 12n * leadSpan * trailSpan, basis: `${parts.join(' + ')} of a month × rate ÷ 12` };
}

/** How many whole monthly steps from `anchor` reach `d` (anchor + k months ≤ d). */
function monthsBetweenAnchor(anchor: string, d: string): number {
  let k = 0;
  while (addMonthsClamped(anchor, k + 1) <= d) k++;
  return k;
}

function roundInterest(num: bigint, den: bigint, rounding: InvestmentTerms['rounding']): bigint {
  if (rounding === 'PAISA') return roundTo(num, den, 1n, 'NEAREST');
  return roundTo(num, den, 100n, rounding === 'DOWN_RUPEE' ? 'DOWN' : 'NEAREST');
}

/**
 * investorInterestSchedule — every payout of one investment, from its terms (snapshotted at confirmation).
 * The investment ends on start + tenure months (maturity); principal is paid back on the maturity line. Payout dates are
 * calendar dates before the working-day shift (the payout run applies investments.notices.holiday).
 * - OWN_DATE: periods end every k months from the start date; FIXED: on day fixedDay of the month, every k months from
 *   the first such day after the start (a broken first period per firstPeriod).
 * - AT_MATURITY: one line; with compounding, interest is added each compounding step (rounded to the paisa) and earns.
 */
export function investorInterestSchedule(inp: ScheduleInput): ScheduleLine[] {
  const { terms } = inp;
  const maturity = addMonthsClamped(inp.startDate, inp.tenureMonths);
  const rate = inp.rateBpsPerYear;
  if (inp.frequency === 'AT_MATURITY') {
    const step = { NONE: 0, MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 }[terms.compounding];
    let base = inp.principalPaise; let num = 0n; let den = 1n; let from = inp.startDate; let basis = '';
    if (step === 0) {
      const f = interestFraction(base, rate, from, maturity, terms.method, terms.leapYear366, inp.startDate);
      num = f.num; den = f.den; basis = `simple: ${f.basis}`;
    } else {
      let k = 0; let added = 0n;
      while (from < maturity) {
        k++;
        const to = addMonthsClamped(inp.startDate, Math.min(k * step, inp.tenureMonths)) > maturity ? maturity : addMonthsClamped(inp.startDate, Math.min(k * step, inp.tenureMonths));
        const f = interestFraction(base, rate, from, to, terms.method, terms.leapYear366, inp.startDate);
        const i = roundTo(f.num, f.den, 1n, 'NEAREST');
        added += i; base += i; from = to;
      }
      num = added; den = 1n; basis = `compounded every ${step} month${step === 1 ? '' : 's'} (each step to the paisa)`;
    }
    return [{ seq: 1, periodFrom: inp.startDate, periodTo: isoOf(dayNo(maturity) - 1), dueDate: maturity, days: dayNo(maturity) - dayNo(inp.startDate),
      interestPaise: roundInterest(num, den, terms.rounding), principalPaise: inp.principalPaise, basis }];
  }
  const k = FREQUENCY_MONTHS[inp.frequency];
  // The period boundaries (exclusive ends = due dates).
  const bounds: string[] = [];
  let anchor = inp.startDate;
  if (terms.payoutDay === 'OWN_DATE') {
    for (let i = 1; ; i++) { const b = addMonthsClamped(inp.startDate, i * k); if (b >= maturity) break; bounds.push(b); }
  } else {
    const day = terms.fixedDay!;
    const [y, m] = inp.startDate.split('-').map(Number) as [number, number];
    let first = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (first <= inp.startDate) first = addMonthsClamped(first, 1);
    anchor = addMonthsClamped(first, -1);
    // A fixed-day schedule's first payout is the first fixed day; then every k months from it.
    for (let i = 0; ; i++) { const b = addMonthsClamped(first, i * k); if (b >= maturity) break; bounds.push(b); }
  }
  const lines: ScheduleLine[] = [];
  let from = inp.startDate;
  const ends = [...bounds, maturity];
  ends.forEach((to, idx) => {
    const isLast = idx === ends.length - 1;
    // A period is whole when it runs from one anchor step to the next k months on (OWN_DATE: start + i·k; FIXED: first + i·k).
    const isFirstBroken = idx === 0 && terms.payoutDay === 'FIXED' && addMonthsClamped(anchor, 1 - k) !== inp.startDate;
    const isLastBroken = isLast && (terms.payoutDay === 'OWN_DATE' ? inp.tenureMonths % k !== 0 : addMonthsClamped(anchor, 1 + idx * k) !== to);
    let interest = 0n; let basis: string;
    const periodAnchor = terms.payoutDay === 'OWN_DATE' ? inp.startDate : anchor;
    if ((isFirstBroken && terms.firstPeriod === 'FROM_NEXT_PERIOD') || (isLastBroken && terms.lastPeriod === 'COMPLETED_ONLY')) {
      basis = isFirstBroken ? 'broken first period — interest starts from the first payout day (Settings)' : 'broken last period — only completed periods are paid (Settings)';
    } else {
      const f = interestFraction(inp.principalPaise, rate, from, to, terms.method, terms.leapYear366, periodAnchor);
      interest = roundInterest(f.num, f.den, terms.rounding); basis = f.basis;
    }
    lines.push({ seq: idx + 1, periodFrom: from, periodTo: isoOf(dayNo(to) - 1), dueDate: to, days: dayNo(to) - dayNo(from), interestPaise: interest,
      principalPaise: isLast ? inp.principalPaise : 0n, basis });
    from = to;
  });
  return lines;
}

/** The working day a payout due on `date` is paid (DV 7.188): Sundays and holidays move back (PREVIOUS) or forward (NEXT). */
export function payoutWorkingDay(date: string, holidays: ReadonlySet<string>, rule: 'PREVIOUS' | 'NEXT'): string {
  let d = dayNo(date);
  for (let i = 0; i < 60; i++) {
    const iso = isoOf(d);
    if (new Date(`${iso}T00:00:00Z`).getUTCDay() !== 0 && !holidays.has(iso)) return iso;
    d += rule === 'PREVIOUS' ? -1 : 1;
  }
  return isoOf(d);
}

/** The first day interest runs (investments.terms.interestFrom). */
export function interestStartDate(rule: InvestmentTerms['interestFrom'], moneyDate: string, receiptDate: string): string {
  if (rule === 'NEXT_DAY') return isoOf(dayNo(moneyDate) + 1);
  if (rule === 'RECEIPT_DATE') return receiptDate;
  return moneyDate;
}

export const INVESTMENT_STATUSES = ['RECORDED', 'AWAITING_APPROVAL', 'CONFIRMED', 'MATURED', 'CLOSED', 'CANCELLED'] as const;
export type InvestmentStatus = (typeof INVESTMENT_STATUSES)[number];
export const INVESTMENT_LINE_STATUSES = ['DUE', 'IN_RUN', 'PAID', 'HELD', 'CANCELLED'] as const;
export const INVESTOR_STATUSES = ['ACTIVE', 'DECEASED', 'CLOSED'] as const;
export type InvestorStatus = (typeof INVESTOR_STATUSES)[number];
export const INVESTOR_PAN_STATUSES = ['VALID', 'NONE', 'INOPERATIVE'] as const;
export const INVESTOR_ACCOUNT_PROOFS = ['CANCELLED_CHEQUE', 'BANK_STATEMENT', 'TEST_TRANSFER'] as const;
export const INVESTMENT_MONEY_MODES = ['BANK', 'CASH'] as const;
/** The S3 key of an investor's file (KYC, nominee, bank proof, Form 15G/15H, certificate): investors/<investorId>/<uuid>.<ext>. */
export const INVESTOR_FILE_KEY = /^investors\/([0-9a-f-]{36})\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;

/** INVESTMENT_IN request data: an MD approves accepting this investment (the amount per investments.approvalLimits, or a rate off the card). */
export const investmentInRequestDataSchema = z.object({
  investorId: z.uuid(), investmentId: z.uuid(), amountPaise: positivePaise, rateBpsPerYear: bps.min(1), cardRateBps: bps.nullable(),
  reasons: z.array(z.enum(['AMOUNT', 'RATE_OFF_CARD'])).min(1),
}).strict();

// ------------------------------------------------------------------------------------------------ D2: payout runs

/**
 * An investor payout run (PDF §7.7 "payouts prepared for approval"): Accounts prepares it for a branch up to a date; it
 * waits for an MD when investments.payoutApproval asks (AWAITING_APPROVAL), else it is APPROVED at once; COMPLETED once
 * every line to pay is paid; CANCELLED (unpaid lines go back to due).
 */
export const INVESTOR_PAYOUT_RUN_STATUSES = ['AWAITING_APPROVAL', 'APPROVED', 'COMPLETED', 'CANCELLED'] as const;
export type InvestorPayoutRunStatus = (typeof INVESTOR_PAYOUT_RUN_STATUSES)[number];
/** One line of a run: HELD (not paid, with the reason) · TO_PAY → PAYMENT_RECORDED (one Accounts person) → PAID (another) · CANCELLED. */
export const INVESTOR_PAYOUT_STATUSES = ['HELD', 'TO_PAY', 'PAYMENT_RECORDED', 'PAID', 'CANCELLED'] as const;
export type InvestorPayoutStatus = (typeof INVESTOR_PAYOUT_STATUSES)[number];
/** Why a line is held (DV 7.216): an open hold, the investor died, no verified payout account, TDS says hold, TDS not set; D3: the maturity instruction is renew or hold. */
export const INVESTOR_PAYOUT_HOLD_CODES = ['INVESTOR_HOLD', 'DECEASED', 'NO_ACCOUNT', 'TDS_HOLD', 'TDS_NOT_SET', 'MATURITY_INSTRUCTION'] as const;
/** D3 — what the investor (or investments.maturity.noInstruction) says at maturity: repay the principal, renew, or hold it. */
export const MATURITY_INSTRUCTIONS = ['REPAY', 'RENEW', 'HOLD'] as const;
export type MaturityInstruction = (typeof MATURITY_INSTRUCTIONS)[number];
export type InvestorPayoutHoldCode = (typeof INVESTOR_PAYOUT_HOLD_CODES)[number];

/** INVESTOR_PAYOUT_RUN request data: an MD approves a run (every run, or one with a payout above investments.payoutApproval.abovePaise). */
export const investorPayoutRunRequestDataSchema = z.object({
  runId: z.uuid(), ref: z.string().min(1).max(20), upTo: z.iso.date(), toPay: z.number().int().min(1), held: z.number().int().min(0),
  interestPaise: paise, principalPaise: paise, tdsPaise: paise, netPaise: positivePaise,
  reason: z.enum(['EVERY_RUN', 'ABOVE']), aboveCount: z.number().int().min(0),
}).strict();
export type InvestorPayoutRunRequestData = z.infer<typeof investorPayoutRunRequestDataSchema>;

/** Whether a run needs an MD (investments.payoutApproval): every run, any payout above the amount, or never (Accounts' two-person check). */
export function payoutRunNeedsMd(rule: z.infer<typeof investmentPayoutApprovalSchema>, netPerPayout: readonly bigint[]): { needed: boolean; reason: 'EVERY_RUN' | 'ABOVE'; aboveCount: number } {
  if (rule.mode === 'MD_RUN') return { needed: true, reason: 'EVERY_RUN', aboveCount: 0 };
  if (rule.mode === 'ACCOUNTS') return { needed: false, reason: 'ABOVE', aboveCount: 0 };
  const above = netPerPayout.filter((n) => n > BigInt(rule.abovePaise!)).length;
  return { needed: above > 0, reason: 'ABOVE', aboveCount: above };
}

export interface RunTdsLine {
  id: string;
  /** The TDS counting scope (tds.investor.countPer): the investor's id or the investment's. */
  scope: string;
  /** The pay date — the TDS is on the payout's date (and its financial year). */
  date: string;
  interestPaise: bigint;
  profile: InvestorTdsProfile;
}

/**
 * TDS for every line of a run, in the order given (the caller sorts by pay date). `prior(scope, fyStart)` gives the
 * interest paid and TDS deducted in that scope and year before this run; lines earlier in the run add to it as they are
 * worked out (a held line adds nothing — it is not paid). Worked examples in funding-investments.test.ts.
 */
export function tdsForRun(rule: TdsInvestorRule, lines: readonly RunTdsLine[], prior: (scope: string, fyStart: string) => { interestPaise: bigint; tdsPaise: bigint }): Map<string, TdsResult> {
  const running = new Map<string, { interestPaise: bigint; tdsPaise: bigint }>();
  const out = new Map<string, TdsResult>();
  for (const l of lines) {
    const k = `${l.scope}|${financialYearStart(l.date)}`;
    const so = running.get(k) ?? prior(l.scope, financialYearStart(l.date));
    const r = tdsOnPayout(rule, l.profile, { date: l.date, interestPaise: l.interestPaise, yearSoFarPaise: so.interestPaise, yearTdsSoFarPaise: so.tdsPaise });
    out.set(l.id, r);
    if (r.kind !== 'HOLD') running.set(k, { interestPaise: so.interestPaise + l.interestPaise, tdsPaise: so.tdsPaise + (r.kind === 'TDS' ? r.tdsPaise : 0n) });
    else running.set(k, so);
  }
  return out;
}
