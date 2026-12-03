/**
 * Shared made-up data (no real person). Every module screen draws from here so the story connects:
 * the same customers, branches, concerns and staff appear on Collection, Custody, Takeovers, Funding, etc.
 * Money is in paise (plain numbers are fine at this size), gold in milligrams.
 *
 * Only the inputs of a loan are written down (principal, net gold, dates). Everything else is DERIVED, the same way on
 * every screen: LTV = principal ÷ (net gold × today's approved 916 rate), the risk band from the MDs' LTV bands
 * (the same values the seed saves in Settings → LTV bands), interest due and days overdue to TODAY.
 */
export const BRANCHES = [
  { id: 'cbe-rs', name: 'Coimbatore — RS Puram' },
  { id: 'cbe-gp', name: 'Coimbatore — Gandhipuram' },
  { id: 'tup', name: 'Tiruppur' },
  { id: 'erd', name: 'Erode' },
] as const;

/** The three concerns gold loans are booked under (proposal §2.1). The proposal names only their codes. */
export const CONCERNS = [
  { code: 'AP', name: 'AP' },
  { code: 'GRC', name: 'GRC' },
  { code: 'MAX', name: 'MAX' },
] as const;

export const STAFF = [
  { id: 's1', name: 'R. Senthil Kumar', role: 'MD' },
  { id: 's2', name: 'K. Lakshmi', role: 'OH' },
  { id: 's3', name: 'M. Arun', role: 'Operations' },
  { id: 's4', name: 'P. Devi', role: 'Appraiser' },
  { id: 's5', name: 'S. Karthik', role: 'Accounts' },
  { id: 's6', name: 'V. Priya', role: 'Accounts' },
  { id: 's7', name: 'J. Manikandan', role: 'Locker' },
  { id: 's8', name: 'T. Gowri', role: 'Compliance' },
  { id: 's9', name: 'N. Vignesh', role: 'Collection' },
  { id: 's10', name: 'A. Saranya', role: 'Collection' },
  { id: 's11', name: 'B. Ramesh', role: 'Banker' },
  { id: 's12', name: 'D. Ganesh', role: 'Field runner' },
  { id: 's13', name: 'G. Meenakshi', role: 'HR & Admin' },
  { id: 's14', name: 'L. Prakash', role: 'Investment' },
] as const;

export type Risk = 'SAFE' | 'WATCH' | 'RISK' | 'CRITICAL' | 'HIGH_CRITICAL';

/** Today's MD-approved gold rate, per gram, 22K (paise). */
export const GOLD_RATE_22K_PAISE = 7_245_00;
export const GOLD_RATE_24K_PAISE = 7_904_00;
export const TODAY = '2026-12-01';
/** The approved 916 rate (₹ per gram) for the last 7 days, 25 Nov to today — the same history the seed approves. */
export const RATE_HISTORY_916: number[] = [7180, 7195, 7210, 7202, 7228, 7236, 7245];
/** Today's ordinary-gold rate (₹5,930 / g), proposed by Accounts for the MD to approve. */
export const GOLD_RATE_ORDINARY_PAISE = 5_930_00;

/** ₹ formatting with Indian grouping, from paise. */
export const rupees = (paise: number): string =>
  paise < 0 ? `−${rupees(-paise)}`
    : `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: paise % 100 === 0 ? 0 : 2, minimumFractionDigits: paise % 100 === 0 ? 0 : 2 })}`;
export const grams = (mg: number) => `${(mg / 1000).toLocaleString('en-IN', { maximumFractionDigits: 3 })} g`;

/**
 * The MDs' LTV bands (Settings → LTV bands; the seed saves the same values), product owner 1 Dec 2026:
 * Safe below 90 %, Watch 90–100 %, High 100–105 %, Critical 105–110 %, High critical 110 % and above.
 */
export const LTV_BANDS = { safeBelow: 90, watchBelow: 100, highBelow: 105, criticalBelow: 110 } as const;
export const riskOf = (ltvPct: number): Risk =>
  ltvPct >= LTV_BANDS.criticalBelow ? 'HIGH_CRITICAL' : ltvPct >= LTV_BANDS.highBelow ? 'CRITICAL' : ltvPct >= LTV_BANDS.watchBelow ? 'RISK'
    : ltvPct >= LTV_BANDS.safeBelow ? 'WATCH' : 'SAFE';
export const RISK_NAME: Record<Risk, string> = { SAFE: 'Safe', WATCH: 'Watch', RISK: 'High', CRITICAL: 'Critical', HIGH_CRITICAL: 'High critical' };
/** Badge tone and bar colour per band (one place, so every screen colours the bands alike). */
export const RISK_TONE = { SAFE: 'ok', WATCH: 'gold', RISK: 'warn', CRITICAL: 'danger', HIGH_CRITICAL: 'severe' } as const satisfies Record<Risk, string>;
export const RISK_BAR: Record<Risk, string> = { SAFE: 'bg-ok', WATCH: 'bg-gold', RISK: 'bg-warn', CRITICAL: 'bg-danger', HIGH_CRITICAL: 'bg-severe' };
/** Bands in order, lowest first. */
export const RISKS: Risk[] = ['SAFE', 'WATCH', 'RISK', 'CRITICAL', 'HIGH_CRITICAL'];
/** The top two bands (Critical and High critical): the loan is worth more than its gold. */
export const isTopTwo = (r: Risk) => r === 'CRITICAL' || r === 'HIGH_CRITICAL';

/** The gold schemes the book's loans run on, one per concern (the same schemes the seed creates in the live app). */
export interface BookScheme { code: string; name: string; concern: string; ratePctMonth: number; maxLtvPct: number; minimumDays: number; graceDays: number; penalPctMonth: number }
export const BOOK_SCHEMES: Record<string, BookScheme> = {
  AP: { code: 'AP-PRIME', name: 'Gold Prime', concern: 'AP', ratePctMonth: 1.25, maxLtvPct: 75, minimumDays: 15, graceDays: 7, penalPctMonth: 2 },
  GRC: { code: 'GRC-CLASSIC', name: 'GRC Gold Classic', concern: 'GRC', ratePctMonth: 1.35, maxLtvPct: 75, minimumDays: 15, graceDays: 7, penalPctMonth: 2 },
  MAX: { code: 'MAX-PLUS', name: 'MAX Gold Plus', concern: 'MAX', ratePctMonth: 1.15, maxLtvPct: 75, minimumDays: 15, graceDays: 7, penalPctMonth: 2 },
};

/* ---- dates (ISO yyyy-mm-dd, UTC) and the interest-to-the-day rule the servicing screens explain line by line ---- */
const toUtc = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysFrom = (from: string, to: string) => Math.round((toUtc(to) - toUtc(from)) / 86_400_000);
const plusDays = (iso: string, n: number) => fromUtc(toUtc(iso) + n * 86_400_000);
const plusMonths = (iso: string, n: number) => {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
  return fromUtc(Date.UTC(yy, mm, Math.min(Number(iso.slice(8, 10)), last)));
};
const toRupeePaise = (paise: number) => Math.round(paise / 100) * 100;
/** Full months × rate, then the part month by the day (÷ 30). */
const interestTo = (principalPaise: number, ratePct: number, from: string, to: string) => {
  let months = 0;
  while (plusMonths(from, months + 1) <= to) months++;
  const partDays = daysFrom(plusMonths(from, months), to);
  return toRupeePaise((principalPaise * ratePct * months) / 100) + toRupeePaise((principalPaise * ratePct * partDays) / 100 / 30);
};
/** Interest to `asOf` plus penal: the scheme's penal rate on the interest overdue at the due date, after the grace days. */
const interestAndPenal = (principalPaise: number, s: BookScheme, from: string, dueOn: string, asOf: string) => {
  const interest = interestTo(principalPaise, s.ratePctMonth, from, asOf);
  if (asOf <= dueOn) return interest;
  const overdue = interestTo(principalPaise, s.ratePctMonth, from, dueOn);
  const penalDays = Math.max(0, daysFrom(plusDays(dueOn, s.graceDays), asOf));
  return interest + toRupeePaise((overdue * s.penalPctMonth * penalDays) / 100 / 30);
};

export interface SampleLoan {
  loanNo: string; cid: string; customer: string; phone: string; branch: string; concern: string; type: 'GOLD' | 'UNSECURED' | 'BIKE' | 'CAR';
  principalPaise: number; netGoldMg: number; openedOn: string; dueOn: string;
  /** Interest runs from this date (the day after the last interest payment, or the loan date). */
  interestFrom: string;
  /** Derived: principal ÷ gold value at today's 916 rate, to 1 decimal (0 for loans without gold). */
  ltvPct: number;
  /** Derived from the LTV bands; for loans without gold, from days overdue. */
  risk: Risk;
  /** Derived to TODAY: interest + penal for gold loans; the interest part of EMIs due and unpaid for EMI loans. */
  interestDuePaise: number;
  /** Derived: days past the due date, to TODAY. */
  daysOverdue: number;
  /** Interest paid today (by UPI link), if any. Interest then runs from TODAY. */
  paidToday?: { at: string; mode: 'UPI' | 'Cash' | 'Bank'; amountPaise: number; receipt: string; utr: string };
}

/** Gold value in paise at a rate (default today's 916 rate), rounded to the rupee. */
export const goldValuePaise = (netMg: number, ratePaise = GOLD_RATE_22K_PAISE) => Math.round((netMg * ratePaise) / 1000 / 100) * 100;

const L = (
  loanNo: string, cid: string, customer: string, phone: string, branch: string, concern: string, principal: number, goldG: number,
  openedOn: string, dueOn: string, interestFrom: string, type: SampleLoan['type'] = 'GOLD', emiInterestDue = 0,
  paid?: Omit<NonNullable<SampleLoan['paidToday']>, 'amountPaise'>,
): SampleLoan => {
  const principalPaise = principal * 100;
  const netGoldMg = Math.round(goldG * 1000);
  const daysOverdue = Math.max(0, daysFrom(dueOn, TODAY));
  if (type !== 'GOLD') {
    return {
      loanNo, cid, customer, phone, branch, concern, type, principalPaise, netGoldMg, openedOn, dueOn, interestFrom, ltvPct: 0,
      risk: daysOverdue > 60 ? 'CRITICAL' : daysOverdue > 30 ? 'RISK' : daysOverdue > 0 ? 'WATCH' : 'SAFE',
      interestDuePaise: emiInterestDue * 100, daysOverdue,
    };
  }
  const ltv = (principalPaise / goldValuePaise(netGoldMg)) * 100;
  const duePaise = interestAndPenal(principalPaise, BOOK_SCHEMES[concern]!, interestFrom, dueOn, TODAY);
  return {
    loanNo, cid, customer, phone, branch, concern, type, principalPaise, netGoldMg, openedOn, dueOn,
    interestFrom: paid ? TODAY : interestFrom, ltvPct: Math.round(ltv * 10) / 10, risk: riskOf(ltv),
    interestDuePaise: paid ? 0 : duePaise, daysOverdue, paidToday: paid ? { ...paid, amountPaise: duePaise } : undefined,
  };
};

/**
 * Phones are masked like the real app (last 4 only). Columns: loan, CID, customer, phone, branch, concern, principal ₹,
 * net gold g, loan date, due date, interest from. EMI loans also carry the interest part of their EMIs due and unpaid
 * (servicing.ts builds the same schedule).
 */
export const LOANS: SampleLoan[] = [
  L('GL-AP-1042', 'CID1021', 'Meena Sundaram', '••••••4821', 'Coimbatore — RS Puram', 'AP', 185000, 36.0, '2026-09-12', '2026-12-12', '2026-10-12'),
  L('GL-AP-1043', 'CID1022', 'Rajesh Kannan', '••••••1907', 'Coimbatore — Gandhipuram', 'AP', 420000, 74.3, '2026-07-03', '2026-11-03', '2026-09-03'),
  L('GL-GRC-0388', 'CID1023', 'Selvi Murugan', '••••••6630', 'Tiruppur', 'GRC', 96000, 20.1, '2026-10-01', '2027-01-01', '2026-11-01', 'GOLD', 0,
    { at: '12:08 pm', mode: 'UPI', receipt: 'RC-GRC-08843', utr: '433513071245' }),
  L('GL-AP-1044', 'CID1024', 'Vijay Anand', '••••••3315', 'Erode', 'AP', 610000, 100.2, '2026-05-20', '2026-10-20', '2026-08-20'),
  L('GL-MAX-0112', 'CID1025', 'Kavitha Ramesh', '••••••7744', 'Coimbatore — RS Puram', 'MAX', 250000, 46.6, '2026-08-28', '2026-12-28', '2026-10-28'),
  L('GL-AP-1045', 'CID1026', 'Suresh Babu', '••••••2290', 'Tiruppur', 'AP', 780000, 121.0, '2026-04-02', '2026-09-02', '2026-07-02'),
  L('GL-GRC-0389', 'CID1027', 'Anitha Krishnan', '••••••5106', 'Coimbatore — Gandhipuram', 'GRC', 132000, 26.4, '2026-10-15', '2027-01-15', '2026-10-15'),
  L('GL-AP-1046', 'CID1028', 'Murali Dharan', '••••••8873', 'Erode', 'AP', 345000, 59.5, '2026-06-18', '2026-11-18', '2026-09-18'),
  L('GL-AP-1047', 'CID1029', 'Revathi Selvam', '••••••4412', 'Coimbatore — RS Puram', 'AP', 58000, 12.7, '2026-11-02', '2027-02-02', '2026-11-02', 'GOLD', 0,
    { at: '11:31 am', mode: 'UPI', receipt: 'RC-AP-24521', utr: '433512990417' }),
  L('GL-MAX-0113', 'CID1030', 'Prabhu Shankar', '••••••6098', 'Tiruppur', 'MAX', 515000, 86.7, '2026-05-30', '2026-10-30', '2026-08-30'),
  L('UL-GRC-0041', 'CID1031', 'Deepa Natarajan', '••••••3367', 'Coimbatore — Gandhipuram', 'GRC', 75000, 0, '2026-08-01', '2026-11-01', '2026-08-01', 'UNSECURED', 2250),
  L('BL-GRC-0017', 'CID1032', 'Karthikeyan R', '••••••9021', 'Erode', 'GRC', 110000, 0, '2026-09-05', '2026-12-05', '2026-09-05', 'BIKE', 0),
  L('CL-MAX-0006', 'CID1033', 'Bhuvana Prakash', '••••••1458', 'Coimbatore — RS Puram', 'MAX', 640000, 0, '2026-07-22', '2026-12-22', '2026-07-22', 'CAR', 0),
  L('GL-AP-1048', 'CID1034', 'Ganesan Pillai', '••••••7730', 'Coimbatore — RS Puram', 'AP', 290000, 55.6, '2026-09-30', '2026-12-30', '2026-10-30'),
  // Lalitha paid her interest by UPI this morning, inside the grace days (her due date was 25 Nov); next due 25 Dec.
  L('GL-GRC-0390', 'CID1035', 'Lalitha Mohan', '••••••2654', 'Tiruppur', 'GRC', 205000, 35.8, '2026-06-25', '2026-12-25', '2026-09-25', 'GOLD', 0,
    { at: '10:42 am', mode: 'UPI', receipt: 'RC-GRC-08846', utr: '633512904417' }),
  L('GL-AP-1049', 'CID1036', 'Saravanan K', '••••••5519', 'Erode', 'AP', 870000, 138.0, '2026-03-14', '2026-09-14', '2026-07-14'),
];

/** Interest received today (each also posted to its loan, with a receipt on WhatsApp). */
export const PAID_TODAY = LOANS.filter((l) => l.paidToday).sort((a, b) => toMinutes(a.paidToday!.at) - toMinutes(b.paidToday!.at));
function toMinutes(t: string) {
  const [hm, ap] = t.split(' ');
  const [h, m] = hm!.split(':').map(Number);
  return ((h! % 12) + (ap === 'pm' ? 12 : 0)) * 60 + m!;
}
