import { describe, expect, it } from 'vitest';
import { COLLECTION_LIST_DV, LTV_BAND_PRESETS, bandMove, collectionListSchema, customerLtv, ltvBandsSchemaV2, owedFor, riskBandOf, promiseVerdict, ageLoan, ageingBucketOf, workingDayOnOrBefore, reminderKindsOn, REMINDERS_SCHEDULE_DV, unknownTemplateFields, renderTemplate, upiLink, collectionPromisesSchema, collectionOutcomesSchema, COLLECTION_PROMISES_DV, riskScores, stressTest, topBandOf, valueForLtv } from './risk';
import { applyProceeds, nextStepOf, recoveryProcessSchema, reservePricePaise, valuersNeeded } from './recovery';
import { addDays } from './dates';
import { belowCure, cureLtvBps, extensionAllowed, marginCallRequirement, marginCallTriggered } from './margin-calls';
import { waiverProblems, waiverRequestDataSchema } from './waivers';

const five = LTV_BAND_PRESETS.PO_FIVE;

describe('risk bands (ltv.bands v2)', () => {
  it('a limit belongs to the band above it; 4 limits → 5 bands', () => {
    expect(riskBandOf(8999, five)).toBe(0);
    expect(riskBandOf(9000, five)).toBe(1);
    expect(riskBandOf(10_499, five)).toBe(2);
    expect(riskBandOf(10_500, five)).toBe(3);
    expect(riskBandOf(11_000, five)).toBe(4);
    expect(riskBandOf(25_000, five)).toBe(4);
    expect(topBandOf(five)).toBe(4);
    expect(riskBandOf(9499, LTV_BAND_PRESETS.PDF_FOUR)).toBe(2);
    expect(topBandOf(LTV_BAND_PRESETS.PDF_FOUR)).toBe(3);
  });
  it('3 or 4 ascending limits, one name per band', () => {
    expect(ltvBandsSchemaV2.safeParse(five).success).toBe(true);
    expect(ltvBandsSchemaV2.safeParse({ limitsBps: [9000, 10_000], labels: ['a', 'b', 'c'] }).success).toBe(false);
    expect(ltvBandsSchemaV2.safeParse({ limitsBps: [9000, 9000, 9500], labels: ['a', 'b', 'c', 'd'] }).success).toBe(false);
    expect(ltvBandsSchemaV2.safeParse({ limitsBps: [8500, 9000, 9500], labels: ['a', 'b', 'c'] }).success).toBe(false);
  });
});

describe('owed and value for LTV (risk.ltvBasis)', () => {
  const out = [{ bucket: 'PRINCIPAL' as const, paise: 10_000_000n }, { bucket: 'INTEREST' as const, paise: 150_000n }, { bucket: 'PENAL' as const, paise: 2_000n }, { bucket: 'FEES' as const, paise: 50_000n }];
  it('sums the buckets the basis names', () => {
    expect(owedFor(out, { owed: 'PRINCIPAL_ONLY' })).toBe(10_000_000n);
    expect(owedFor(out, { owed: 'PRINCIPAL_INTEREST_PENAL' })).toBe(10_152_000n);
    expect(owedFor(out, { owed: 'ALL_INCLUDING_CHARGES' })).toBe(10_202_000n);
  });
  it('the selling deduction comes off the value: ₹1,00,000 less 2 % = ₹98,000', () => {
    expect(valueForLtv(10_000_000n, { sellingDeductionBps: 200 })).toBe(9_800_000n);
    expect(valueForLtv(10_000_000n, { sellingDeductionBps: 0 })).toBe(10_000_000n);
  });
});

describe('customer LTV and band moves', () => {
  it('Σ owed ÷ Σ value over loans of known value: (80 000 + 30 000) / (1 00 000 + 50 000) = 7333 bps', () => {
    expect(customerLtv([{ valuePaise: 10_000_000n, owedPaise: 8_000_000n }, { valuePaise: 5_000_000n, owedPaise: 3_000_000n }, { valuePaise: null, owedPaise: 9_999_999n }])).toBe(7333);
    expect(customerLtv([{ valuePaise: null, owedPaise: 1n }])).toBeNull();
  });
  it('moves', () => {
    expect(bandMove(1, 2)).toBe('UP');
    expect(bandMove(2, 1)).toBe('DOWN');
    expect(bandMove(1, 1)).toBe('SAME');
    expect(bandMove(null, 0)).toBe('FIRST');
    expect(bandMove(2, null)).toBe('NONE');
  });
});

describe('gold-fall stress test', () => {
  it('₹1,00,000 owed on ₹1,25,000 of gold: 8000 bps; 10 % fall → ₹1,12,500 → 8889 bps (Safe → still Safe); 30 % → 11 429 (Very critical)', () => {
    const [r] = stressTest([{ loanId: 'a', valuePaise: 12_500_000n, owedPaise: 10_000_000n }], 1000, five);
    expect(r).toEqual({ loanId: 'a', ltvBps: 8000, band: 0, stressedLtvBps: 8889, stressedBand: 0 });
    expect(stressTest([{ loanId: 'a', valuePaise: 12_500_000n, owedPaise: 10_000_000n }], 3000, five)[0]).toMatchObject({ stressedLtvBps: 11_429, stressedBand: 4 });
    expect(stressTest([{ loanId: 'a', valuePaise: 12_500_000n, owedPaise: 10_000_000n }], 1000, null)[0]).toMatchObject({ band: null, stressedBand: null });
    expect(() => stressTest([], 0, five)).toThrow();
  });
});

describe('riskScores (DV 6.094 / 6.095)', () => {
  const w = { amountPct: 34, daysPct: 33, ltvPct: 33 };
  it('scores each part against the day\'s largest; non-gold customers on amount and days only', () => {
    const s = riskScores([
      { key: 'a', amountPaise: 10_000_000n, daysOverdue: 60, ltvBps: 11_000 }, // largest of all: 10 000
      { key: 'b', amountPaise: 5_000_000n, daysOverdue: 30, ltvBps: 5_500 }, // half of each: 5 000
      { key: 'c', amountPaise: 10_000_000n, daysOverdue: 30, ltvBps: null }, // (10 000 × 34 + 5 000 × 33) / 67 = 7 537
    ], w);
    expect(s.get('a')!.scoreBps).toBe(10_000);
    expect(s.get('b')!.scoreBps).toBe(5_000);
    expect(s.get('c')).toEqual({ scoreBps: 7_537, amountPart: 10_000, daysPart: 5_000, ltvPart: null });
  });
  it('the list settings refuse weights that do not add up to 100', () => {
    expect(collectionListSchema.safeParse(COLLECTION_LIST_DV).success).toBe(true);
    expect(collectionListSchema.safeParse({ ...COLLECTION_LIST_DV, weights: { amountPct: 50, daysPct: 50, ltvPct: 50 } }).success).toBe(false);
  });
});

describe('promises (DV 6.122–6.126)', () => {
  const due = new Date('2026-12-05T18:00:00+05:30');
  it('kept when the full amount is paid; broken 2 h after the promised time; open until then', () => {
    expect(promiseVerdict({ amountPaise: 500_000n, dueAt: due }, 500_000n, new Date('2026-12-09T00:00:00+05:30'), 2)).toBe('KEPT');
    expect(promiseVerdict({ amountPaise: 500_000n, dueAt: due }, 499_999n, new Date('2026-12-05T19:59:00+05:30'), 2)).toBe('OPEN');
    expect(promiseVerdict({ amountPaise: 500_000n, dueAt: due }, 499_999n, new Date('2026-12-05T20:01:00+05:30'), 2)).toBe('BROKEN');
  });
  it('settings: the OH is told no earlier than the head; added outcomes never reuse a built-in code', () => {
    expect(collectionPromisesSchema.safeParse(COLLECTION_PROMISES_DV).success).toBe(true);
    expect(collectionPromisesSchema.safeParse({ ...COLLECTION_PROMISES_DV, brokenToOh: 1 }).success).toBe(false);
    expect(collectionOutcomesSchema.safeParse({ noteRequiredFor: [], extra: [{ code: 'PAID', label: 'x' }] }).success).toBe(false);
    expect(collectionOutcomesSchema.safeParse({ noteRequiredFor: ['LEFT_MESSAGE'], extra: [{ code: 'LEFT_MESSAGE', label: 'Left a message' }] }).success).toBe(true);
  });
});

describe('reminders (DV 6.044–6.070)', () => {
  const none = new Set<string>();
  it('a Sunday or holiday moves to the working day before', () => {
    expect(workingDayOnOrBefore('2026-12-06', none)).toBe('2026-12-05'); // Sunday → Saturday
    expect(workingDayOnOrBefore('2026-12-25', new Set(['2026-12-25']))).toBe('2026-12-24');
    expect(workingDayOnOrBefore('2026-12-07', new Set(['2026-12-05']))).toBe('2026-12-07');
  });
  it('before due (−3), on due, overdue every 7 days to 90, maturity −15 / −3', () => {
    const s = REMINDERS_SCHEDULE_DV;
    expect(reminderKindsOn('2026-12-07', { dueDates: ['2026-12-10'], oldestUnpaid: null, maturity: null }, s, none)).toEqual(['BEFORE_DUE']);
    expect(reminderKindsOn('2026-12-10', { dueDates: ['2026-12-10'], oldestUnpaid: null, maturity: null }, s, none)).toEqual(['ON_DUE']);
    // Due Sunday 13th → on-due reminder Saturday 12th.
    expect(reminderKindsOn('2026-12-12', { dueDates: ['2026-12-13'], oldestUnpaid: null, maturity: null }, s, none)).toEqual(['ON_DUE']);
    expect(reminderKindsOn('2026-12-08', { dueDates: [], oldestUnpaid: '2026-12-01', maturity: null }, s, none)).toEqual(['OVERDUE']);
    expect(reminderKindsOn('2026-12-09', { dueDates: [], oldestUnpaid: '2026-12-01', maturity: null }, s, none)).toEqual([]);
    expect(reminderKindsOn('2027-03-08', { dueDates: [], oldestUnpaid: '2026-12-01', maturity: null }, s, none)).toEqual([]); // 97 days: stopped
    expect(reminderKindsOn('2026-12-15', { dueDates: [], oldestUnpaid: null, maturity: '2026-12-30' }, s, none)).toEqual(['MATURITY']);
  });
  it('templates: only allowed fields; render; UPI link', () => {
    expect(unknownTemplateFields('Hi {name}, {amount} due {dueDate}. Gold {weight}')).toEqual(['weight']);
    expect(renderTemplate('வணக்கம் {name}, {amount}', { name: 'Selvi', amount: '₹6,750', loans: '', dueDate: '', breakup: '', upiLink: '', collector: '', grams: '' })).toBe('வணக்கம் Selvi, ₹6,750');
    expect(upiLink({ vpa: 'mmgc@sbi', payee: 'MMGC', amountPaise: 675_005n, note: 'GRC 5970', ref: 'R1' })).toBe('upi://pay?pa=mmgc%40sbi&pn=MMGC&am=6750.05&cu=INR&tn=GRC%205970&tr=R1');
  });
});

describe('ageing (PDF §10.2, DV 6.208)', () => {
  it('three months unpaid → three age groups', () => {
    expect(ageLoan([{ unpaidPaise: 650_000n, daysPastDue: 75 }, { unpaidPaise: 650_000n, daysPastDue: 45 }, { unpaidPaise: 650_000n, daysPastDue: 14 }]))
      .toEqual({ D0_30: 650_000n, D31_60: 650_000n, D61_90: 650_000n, D90_PLUS: 0n });
    expect([30, 31, 60, 61, 90, 91].map(ageingBucketOf)).toEqual(['D0_30', 'D31_60', 'D31_60', 'D61_90', 'D61_90', 'D90_PLUS']);
  });
});

describe('waiver checks (6.192–6.196)', () => {
  const limits = { items: ['PENAL'] as ('INTEREST' | 'PENAL')[], maxShareOfDueBps: 5000, maxPerCustomerYearPaise: '500000' };
  const due = { interestPaise: 600_000n, penalPaise: 200_000n };
  it('items, not more than due, share cap, yearly cap', () => {
    expect(waiverProblems({ interestPaise: 0n, penalPaise: 200_000n }, due, limits, 0n)).toEqual([]);
    expect(waiverProblems({ interestPaise: 1n, penalPaise: 0n }, due, limits, 0n)).toEqual(['Interest may not be waived.']);
    expect(waiverProblems({ interestPaise: 0n, penalPaise: 200_001n }, due, { ...limits, maxShareOfDueBps: null }, 0n)).toEqual(['More penal interest than is due.']);
    expect(waiverProblems({ interestPaise: 0n, penalPaise: 200_000n }, due, { ...limits, maxShareOfDueBps: 2000 }, 0n)).toEqual(['More than the share of the dues that may be waived on one loan.']);
    expect(waiverProblems({ interestPaise: 0n, penalPaise: 200_000n }, due, limits, 300_001n)).toEqual(['More than may be waived for one customer in a year.']);
  });
  it('"Other" needs a note', () => {
    const d = { loanId: '00000000-0000-4000-8000-000000000001', interestPaise: '0', penalPaise: '100', reason: 'OTHER', note: null, dueInterestPaise: '0', duePenalPaise: '100' };
    expect(waiverRequestDataSchema.safeParse(d).success).toBe(false);
    expect(waiverRequestDataSchema.safeParse({ ...d, note: 'Bank strike' }).success).toBe(true);
  });
});

describe('margin calls (6.131–6.145)', () => {
  const bands = { limitsBps: [9000, 10_000, 10_500, 11_000] };
  it('triggers by top band, top two bands or an LTV', () => {
    expect(marginCallTriggered(11_000, { kind: 'TOP_BAND' }, bands)).toBe(true);
    expect(marginCallTriggered(10_900, { kind: 'TOP_BAND' }, bands)).toBe(false);
    expect(marginCallTriggered(10_500, { kind: 'TOP_TWO_BANDS' }, bands)).toBe(true);
    expect(marginCallTriggered(9500, { kind: 'LTV_AT_LEAST', ltvBps: 9500 }, null)).toBe(true);
    expect(marginCallTriggered(9500, { kind: 'TOP_BAND' }, null)).toBe(false);
    expect(cureLtvBps({ kind: 'SAFE_BAND' }, bands)).toBe(9000);
  });
  it('the payment and the 916 grams that bring the loan below the cure level', () => {
    // owed ₹1,10,000, value ₹1,00,000, cure 90 % → pay ₹20,000.01 (owed ₹89,999.99) or ₹22,222.23 of gold.
    const r = marginCallRequirement({ owedPaise: 11_000_000n, valuePaise: 10_000_000n, cureBps: 9000, valuePerGram916Paise: 600_000n });
    expect(r.paymentPaise).toBe(2_000_001n);
    expect(belowCure(11_000_000n - r.paymentPaise, 10_000_000n, 9000)).toBe(true);
    expect(belowCure(11_000_000n - r.paymentPaise + 1n, 10_000_000n, 9000)).toBe(false);
    expect(belowCure(11_000_000n, 10_000_000n + r.goldValuePaise, 9000)).toBe(true);
    expect(belowCure(11_000_000n, 10_000_000n + r.goldValuePaise - 1n, 9000)).toBe(false);
    expect(r.goldMg).toBe(3_704n); // ₹22,222.23 ÷ ₹6,000/g = 3.7037 g → 3.704 g
    expect(marginCallRequirement({ owedPaise: 100n, valuePaise: 10_000_000n, cureBps: 9000, valuePerGram916Paise: null })).toEqual({ paymentPaise: 0n, goldMg: null, goldValuePaise: 0n });
  });
  it('extensions stay within the most days', () => {
    const terms = { deadlineDays: 7, extension: { by: 'OH' as const, maxDays: 5 }, onLapse: { kind: 'RECOVERY' as const } };
    expect(extensionAllowed(terms, 3, 2)).toBe(true);
    expect(extensionAllowed(terms, 3, 3)).toBe(false);
  });
});

describe('recovery process (6.150–6.166)', () => {
  const s = (kind: string, minDaysAfterPrevious = 0, name: string | null = null) => ({ kind, name, minDaysAfterPrevious });
  it('order rules: valued and approved before the sale, a notice first, closing last', () => {
    const ok = { steps: [s('FINAL_CALL'), s('FIRST_NOTICE', 2), s('FINAL_NOTICE', 15), s('VALUATION'), s('MD_APPROVAL'), s('SALE', 7), s('SURPLUS_OR_SHORTFALL'), s('CLOSE')] };
    expect(recoveryProcessSchema.safeParse(ok).success).toBe(true);
    expect(recoveryProcessSchema.safeParse({ steps: [s('FIRST_NOTICE'), s('SALE'), s('VALUATION'), s('MD_APPROVAL')] }).success).toBe(false);
    expect(recoveryProcessSchema.safeParse({ steps: [s('VALUATION'), s('MD_APPROVAL'), s('SALE')] }).success).toBe(false);
    expect(recoveryProcessSchema.safeParse({ steps: [s('FIRST_NOTICE'), s('CLOSE'), s('FINAL_NOTICE')] }).success).toBe(false);
    expect(recoveryProcessSchema.safeParse({ steps: [s('FIRST_NOTICE'), s('OTHER', 0, null)] }).success).toBe(false);
    expect(recoveryProcessSchema.safeParse({ steps: [s('FIRST_NOTICE'), s('OTHER', 3, 'Visit with a witness')] }).success).toBe(true);
  });
  it('the next step and its earliest date; the reserve price', () => {
    const p = recoveryProcessSchema.parse({ steps: [s('FIRST_NOTICE'), s('SECOND_NOTICE', 15), s('FINAL_NOTICE', 15)] });
    expect(nextStepOf(p, [], addDays)).toMatchObject({ index: 0, kind: 'FIRST_NOTICE', earliest: null });
    expect(nextStepOf(p, [{ doneOn: '2026-12-01' }], addDays)).toMatchObject({ kind: 'SECOND_NOTICE', earliest: '2026-12-16' });
    expect(nextStepOf(p, [{ doneOn: 'a' }, { doneOn: 'b' }, { doneOn: 'c' }], addDays)).toBeNull();
    expect(reservePricePaise([12_000_000n, 11_000_050n], 9000)).toBe(9_900_100n); // 90 % of ₹1,10,000.50 = ₹99,000.45 → ₹99,001
    expect(valuersNeeded({ valuers: 'BOTH', reservePriceBps: 9000 })).toEqual(['APPRAISER', 'INDEPENDENT']);
  });
});

describe('recovery sale proceeds (6.181)', () => {
  const owed = { interestPaise: 500n, penalPaise: 100n, principalPaise: 10_000n };
  it('covering the dues: all settled, the rest is surplus', () => {
    expect(applyProceeds(11_000n, owed, 'PRINCIPAL_INTEREST_PENAL')).toEqual({ split: owed, surplusPaise: 400n, shortfallPaise: 0n });
  });
  it('short: applied in the chosen order', () => {
    expect(applyProceeds(550n, owed, 'PENAL_INTEREST_PRINCIPAL')).toEqual({ split: { penalPaise: 100n, interestPaise: 450n, principalPaise: 0n }, surplusPaise: 0n, shortfallPaise: 10_050n });
    expect(applyProceeds(10_200n, owed, 'PRINCIPAL_INTEREST_PENAL')).toEqual({ split: { principalPaise: 10_000n, interestPaise: 200n, penalPaise: 0n }, surplusPaise: 0n, shortfallPaise: 400n });
  });
});
