// EMI dues, allocation and foreclosure (track E): hand-computed worked examples for every scheme option. The configs
// below are SAMPLES chosen for the arithmetic — not MMGC's rules (answers 1.9 / 1.10 are still TBC; every one of these
// is the MD's choice in the scheme).
import { describe, expect, it } from 'vitest';
import { buildEmiSchedule, emiSchemeConfigSchema, type EmiSchemeConfig } from './emi';
import {
  EmiRuleRequiredError, allocateEmiPayment, emiDues, explainEmiAllocation, foreclosureQuote, type EmiFeeChargeLike, type EmiPaymentLike,
} from './emi-dues';

const config = (over: Partial<EmiSchemeConfig> = {}): EmiSchemeConfig => emiSchemeConfigSchema.parse({
  schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps: 1_200, rateBasis: 'REDUCING_PER_ANNUM', tenureMonths: { min: 1, max: 60 },
  emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' }, firstEmi: { kind: 'ONE_MONTH_AFTER' }, brokenPeriodInterest: { kind: 'NONE' },
  rounding: { mode: 'PAISA', tieBreak: 'HALF_UP', residualOn: 'LAST_INSTALMENT' },
  lateCharge: { kind: 'FIXED_PER_INSTALMENT', paise: '50000', graceDays: 3 }, bounceCharge: { kind: 'NONE' },
  foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'PERCENT_OF_OUTSTANDING', bps: 200 }, interest: 'TO_NEXT_EMI_DATE' },
  allocationOrder: ['FEES', 'INTEREST', 'PRINCIPAL'], minAmountPaise: null, maxAmountPaise: null, ...over,
});

// Sample loan: ₹1,00,000 at 12% a year (1% a month), 12 months, disbursed 15 Jan 2026, EMI on the loan day.
// EMI = 1,00,000 × 0.01 × 1.01^12 ÷ (1.01^12 − 1) = ₹8,884.88 (engine worked example).
// 1 (15 Feb): interest 1,000.00, principal 7,884.88, left 92,115.12
// 2 (15 Mar): interest 921.1512 → 921.15, principal 7,963.73, left 84,151.39
// 3 (15 Apr): interest 841.5139 → 841.51, principal 8,043.37, left 76,108.02
const LAKH = 10_000_000n;
const schedule = (c: EmiSchemeConfig = config()) => buildEmiSchedule({ principalPaise: LAKH, disbursedOn: '2026-01-15', tenureMonths: 12, config: c }).instalments;
const pay = (date: string, interestPaise: bigint, principalPaise: bigint, feesPaise = 0n): EmiPaymentLike => ({ date, interestPaise, principalPaise, feesPaise });
const EMI1 = pay('2026-02-17', 100_000n, 788_488n);

describe('emiDues (worked examples)', () => {
  it('the sample schedule matches the hand figures', () => {
    const s = schedule();
    expect(s.slice(0, 3).map((r) => [r.dueDate, r.interestPaise, r.principalPaise])).toEqual([
      ['2026-02-15', 100_000n, 788_488n], ['2026-03-15', 92_115n, 796_373n], ['2026-04-15', 84_151n, 804_337n],
    ]);
  });

  it('before the first EMI nothing is due; the next EMI is shown', () => {
    const d = emiDues(schedule(), [], [], '2026-02-14', config());
    expect([d.totalDuePaise, d.principalOutstandingPaise, d.overdue.length, d.next]).toEqual([0n, LAKH, 0, { no: 1, dueDate: '2026-02-15', emiPaise: 888_488n }]);
  });

  it('on its due date an EMI is due (0 days late) and no late charge yet', () => {
    const d = emiDues(schedule(), [], [], '2026-02-15', config());
    expect([d.feesPaise, d.interestDuePaise, d.principalDuePaise, d.totalDuePaise]).toEqual([0n, 100_000n, 788_488n, 888_488n]);
    expect(d.overdue).toEqual([{ no: 1, dueDate: '2026-02-15', interestPaise: 100_000n, principalPaise: 788_488n, daysPastDue: 0 }]);
  });

  it('FIXED_PER_INSTALMENT ₹500, 3 grace days: EMI 1 paid on 17 Feb (in grace), EMI 2 unpaid on 20 Mar → one ₹500 charge', () => {
    // EMI 2 due 15 Mar; grace to 18 Mar; charged from 19 Mar. Due on 20 Mar: 500 + 921.15 + 7,963.73 = ₹9,384.88.
    const d = emiDues(schedule(), [EMI1], [], '2026-03-20', config());
    expect([d.feesPaise, d.interestDuePaise, d.principalDuePaise, d.totalDuePaise]).toEqual([50_000n, 92_115n, 796_373n, 938_488n]);
    expect(d.overdue).toEqual([{ no: 2, dueDate: '2026-03-15', interestPaise: 92_115n, principalPaise: 796_373n, daysPastDue: 5 }]);
    // Charged so far: interest of EMIs 1 and 2 = 1,000 + 921.15 = ₹1,921.15; charges ₹500.
    expect([d.interestChargedPaise, d.feesChargedPaise, d.paidInstalments]).toEqual([192_115n, 50_000n, 1]);
    expect(d.principalOutstandingPaise).toBe(LAKH - 788_488n);
    expect(d.explain.join('\n')).toContain('Late charge ₹500 for EMI 2');
  });

  it('the last grace day is still in time (18 Mar: no charge); the next day it is charged', () => {
    expect(emiDues(schedule(), [EMI1], [], '2026-03-18', config()).feesPaise).toBe(0n);
    expect(emiDues(schedule(), [EMI1], [], '2026-03-19', config()).feesPaise).toBe(50_000n);
  });

  it('an EMI paid after its grace days keeps its late charge until the charge is paid', () => {
    // EMI 1 paid on 20 Feb (grace ended 18 Feb) → ₹500 owed; on 25 Feb only that is due.
    const late = pay('2026-02-20', 100_000n, 788_488n);
    const d = emiDues(schedule(), [late], [], '2026-02-25', config());
    expect([d.feesPaise, d.interestDuePaise, d.principalDuePaise, d.paidInstalments]).toEqual([50_000n, 0n, 0n, 1]);
    const after = emiDues(schedule(), [late, pay('2026-02-26', 0n, 0n, 50_000n)], [], '2026-02-27', config());
    expect(after.totalDuePaise).toBe(0n);
  });

  it('a part payment pays the oldest EMI first: ₹5,000 on 16 Feb leaves ₹3,884.88 of EMI 1 principal unpaid', () => {
    // FEES 0 → INTEREST 1,000 → PRINCIPAL 4,000; EMI 1 principal left 7,884.88 − 4,000 = ₹3,884.88.
    const d = emiDues(schedule(), [pay('2026-02-16', 100_000n, 400_000n)], [], '2026-02-17', config());
    expect(d.overdue).toEqual([{ no: 1, dueDate: '2026-02-15', interestPaise: 0n, principalPaise: 388_488n, daysPastDue: 2 }]);
  });

  it('NONE: no late charge however late', () => {
    expect(emiDues(schedule(), [], [], '2026-06-01', config({ lateCharge: { kind: 'NONE' } })).feesPaise).toBe(0n);
  });

  it('PERCENT_PER_MONTH_ON_OVERDUE: refused with a plain rule-required error once an EMI is late (part-month rule TBC), fine while none is', () => {
    const c = config({ lateCharge: { kind: 'PERCENT_PER_MONTH_ON_OVERDUE', bps: 200, graceDays: 0 } });
    expect(emiDues(schedule(c), [], [], '2026-02-15', c).feesPaise).toBe(0n);
    expect(() => emiDues(schedule(c), [], [], '2026-02-16', c)).toThrow(EmiRuleRequiredError);
  });

  it('a bounce charge (FEE_CHARGE) is owed from its date; a stored late charge is refused (derived only)', () => {
    const bounce: EmiFeeChargeLike = { date: '2026-03-01', feeKind: 'BOUNCE', amountPaise: 25_000n };
    expect(emiDues(schedule(), [EMI1], [bounce], '2026-02-28', config()).feesPaise).toBe(0n);
    expect(emiDues(schedule(), [EMI1], [bounce], '2026-03-01', config()).feesPaise).toBe(25_000n);
    expect(() => emiDues(schedule(), [], [{ date: '2026-03-01', feeKind: 'LATE', amountPaise: 1n }], '2026-03-02', config())).toThrow(/worked out/);
  });

  it('payments dated after asOf are not counted', () => {
    expect(emiDues(schedule(), [pay('2026-02-20', 100_000n, 788_488n)], [], '2026-02-16', config()).interestDuePaise).toBe(100_000n);
  });
});

describe('allocateEmiPayment (worked examples)', () => {
  const dues = emiDues(schedule(), [EMI1], [], '2026-03-20', config()); // fees 500, interest 921.15, principal 7,963.73

  it('FEES → INTEREST → PRINCIPAL: ₹5,000 = 500 + 921.15 + 3,578.85', () => {
    const a = allocateEmiPayment(500_000n, dues, ['FEES', 'INTEREST', 'PRINCIPAL']);
    expect([a.feesPaise, a.interestPaise, a.principalPaise, a.excessPaise]).toEqual([50_000n, 92_115n, 357_885n, 0n]);
    expect(a.lines.map((l) => l.bucket)).toEqual(['FEES', 'INTEREST', 'PRINCIPAL']);
  });

  it('INTEREST → PRINCIPAL → FEES: ₹10,000 = 921.15 + 7,963.73 + 500, excess 615.12 (the customer chooses credit or refund)', () => {
    const a = allocateEmiPayment(1_000_000n, dues, ['INTEREST', 'PRINCIPAL', 'FEES']);
    expect([a.interestPaise, a.principalPaise, a.feesPaise, a.excessPaise]).toEqual([92_115n, 796_373n, 50_000n, 61_512n]);
    expect(explainEmiAllocation(a).at(-1)).toContain('₹615.12 more than is due');
  });

  it('PRINCIPAL → FEES → INTEREST: ₹8,000 = 7,963.73 + 36.27 to charges, nothing to interest', () => {
    const a = allocateEmiPayment(800_000n, dues, ['PRINCIPAL', 'FEES', 'INTEREST']);
    expect([a.principalPaise, a.feesPaise, a.interestPaise, a.excessPaise]).toEqual([796_373n, 3_627n, 0n, 0n]);
  });

  it('refuses zero and a bad order', () => {
    expect(() => allocateEmiPayment(0n, dues, ['FEES', 'INTEREST', 'PRINCIPAL'])).toThrow();
    expect(() => allocateEmiPayment(1n, dues, ['FEES', 'FEES', 'PRINCIPAL'])).toThrow();
  });
});

describe('foreclosureQuote (worked examples per option)', () => {
  it('TO_NEXT_EMI_DATE + 2% of outstanding on 20 Mar (EMI 1 paid, EMI 2 late): ₹96,220.08', () => {
    // principal 1,00,000 − 7,884.88 = 92,115.12; interest EMI 2 unpaid 921.15 + EMI 3 in full 841.51 = 1,762.66;
    // charges: late 500; foreclosure 2% × 92,115.12 = 1,842.3024 → 1,842.30. Total 92,115.12 + 1,762.66 + 500 + 1,842.30.
    const q = foreclosureQuote(schedule(), [EMI1], [], '2026-03-20', config());
    expect([q.allowed, q.principalPaise, q.interestPaise, q.feesPaise, q.chargePaise, q.totalPaise])
      .toEqual([true, 9_211_512n, 176_266n, 50_000n, 184_230n, 9_622_008n]);
  });

  it('TO_FORECLOSURE_DATE + fixed ₹1,000 on an EMI date (15 Mar, EMI 2 due today): ₹94,036.27', () => {
    // 92,115.12 principal + 921.15 interest of EMI 2 + 1,000 charge; no late charge (still in grace).
    const c = config({ foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'FIXED', paise: '100000' }, interest: 'TO_FORECLOSURE_DATE' } });
    const q = foreclosureQuote(schedule(c), [pay('2026-02-15', 100_000n, 788_488n)], [], '2026-03-15', c);
    expect([q.principalPaise, q.interestPaise, q.feesPaise, q.chargePaise, q.totalPaise]).toEqual([9_211_512n, 92_115n, 0n, 100_000n, 9_403_627n]);
  });

  it('TO_FORECLOSURE_DATE between EMI dates: refused until MMGC gives the part-month rule (never guessed)', () => {
    const c = config({ foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'NONE' }, interest: 'TO_FORECLOSURE_DATE' } });
    expect(() => foreclosureQuote(schedule(c), [EMI1], [], '2026-03-20', c)).toThrow(EmiRuleRequiredError);
  });

  it('charge NONE; before the first EMI: principal + EMI 1 interest (TO_NEXT_EMI_DATE) = ₹1,01,000', () => {
    const c = config({ foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'NONE' }, interest: 'TO_NEXT_EMI_DATE' } });
    const q = foreclosureQuote(schedule(c), [], [], '2026-02-01', c);
    expect([q.principalPaise, q.interestPaise, q.chargePaise, q.totalPaise]).toEqual([LAKH, 100_000n, 0n, 10_100_000n]);
  });

  it('allowed only after N EMIs are paid', () => {
    const c = config({ foreclosure: { allowedAfterInstalments: 3, charge: { kind: 'NONE' }, interest: 'TO_NEXT_EMI_DATE' } });
    const q = foreclosureQuote(schedule(c), [EMI1], [], '2026-03-20', c);
    expect([q.allowed, q.refusal]).toEqual([false, 'This loan can be closed early after 3 EMI(s) are paid; 1 is paid so far.']);
  });

  it('a recorded FORECLOSURE charge is not charged again (it is among the unpaid charges)', () => {
    const q0 = foreclosureQuote(schedule(), [EMI1], [], '2026-03-20', config());
    const q1 = foreclosureQuote(schedule(), [EMI1], [{ date: '2026-03-20', feeKind: 'FORECLOSURE', amountPaise: q0.chargePaise }], '2026-03-20', config());
    expect([q1.chargePaise, q1.feesPaise, q1.totalPaise]).toEqual([0n, 50_000n + q0.chargePaise, q0.totalPaise]);
  });

  it('C-5: on or after the last EMI date nothing is closed early — no foreclosure charge, and allowedAfterInstalments does not apply', () => {
    // 12 EMIs, the last due 15 Jan 2027; only EMI 1 paid; 20 Jan 2027 (past maturity, in arrears). The amount to close is
    // what is unpaid of the schedule (+ late charges), never a foreclosure charge, and it is allowed whatever was paid.
    const c = config({ foreclosure: { allowedAfterInstalments: 6, charge: { kind: 'PERCENT_OF_OUTSTANDING', bps: 200 }, interest: 'TO_NEXT_EMI_DATE' } });
    const s = schedule(c);
    const d = emiDues(s, [EMI1], [], '2027-01-20', c);
    const q = foreclosureQuote(s, [EMI1], [], '2027-01-20', c);
    expect([q.allowed, q.refusal, q.chargePaise]).toEqual([true, null, 0n]);
    expect(q.totalPaise).toBe(d.principalOutstandingPaise + d.interestDuePaise + d.feesPaise);
    // On the last EMI date itself (15 Jan 2027) too.
    const last = foreclosureQuote(s, [EMI1], [], s.at(-1)!.dueDate, c);
    expect([last.allowed, last.chargePaise]).toEqual([true, 0n]);
    // The day before the last EMI date it is still a foreclosure (charged, and the instalment rule applies).
    const before = foreclosureQuote(s, [EMI1], [], '2027-01-14', c);
    expect([before.allowed, before.chargePaise > 0n]).toEqual([false, true]);
  });

  it('paying the quote leaves nothing: dues 0 and no principal', () => {
    const q = foreclosureQuote(schedule(), [EMI1], [], '2026-03-20', config());
    const charge: EmiFeeChargeLike = { date: '2026-03-20', feeKind: 'FORECLOSURE', amountPaise: q.chargePaise };
    const paid = pay('2026-03-20', q.interestPaise, q.principalPaise, q.feesPaise + q.chargePaise);
    const d = emiDues(schedule(), [EMI1, paid], [charge], '2026-03-20', config());
    expect([d.totalDuePaise, d.principalOutstandingPaise, d.feesPaise]).toEqual([0n, 0n, 0n]);
  });
});
