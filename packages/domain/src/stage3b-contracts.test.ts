// Stage 3b contracts part 1: the domain contract types (payloads, settings shapes, EMI config parse-on-read, policies,
// request data, chains, ledger codes, purchase / vehicle helpers). The servicing engine's own tests (s3b-engine) cover
// the engine's schemas and maths; these pin what part 1 adds and how it fits the engine's shapes.
import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_KINDS, ACCOUNT_KIND_TYPES, DEFAULT_STAGE3B_CHAINS, ENGINE_EVENT_KINDS, LEDGER_TXN_KINDS, LOAN_EVENT_KINDS, POLICY_TYPES,
  REQUEST_TYPES, SELECTABLE_POLICY_TYPES, STAGE3B_REQUEST_DATA_SCHEMAS, SchemeConfigError, accountCode,
  emiPaymentPayloadSchema, emiSchemeConfigSchema, eventColumnsFor, formatPurchaseRef, formatReceiptNo, isStoredEventKind, normalisePaymentReference,
  normaliseRegNo, parseStoredLoanSchemeConfig, paymentBackdateRequestDataSchema, partReleaseRequestDataSchema, policyConditionsSchema,
  purchaseDeductionsSettingSchema, renewalRequestDataSchema, topUpRequestDataSchema, vehicleDetailsSchema,
} from './index';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A complete EMI config (TEST values, not MMGC rules) — the shape the engine's emiSchemeConfigSchema reads. */
const EMI = {
  schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps: 1800, rateBasis: 'REDUCING_PER_ANNUM', tenureMonths: { min: 6, max: 36 },
  emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' }, firstEmi: { kind: 'ONE_MONTH_AFTER' }, brokenPeriodInterest: { kind: 'NONE' },
  rounding: { mode: 'RUPEE', tieBreak: 'HALF_EVEN', residualOn: 'LAST_INSTALMENT' },
  lateCharge: { kind: 'FIXED_PER_INSTALMENT', paise: '50000', graceDays: 3 }, bounceCharge: { kind: 'NONE' },
  foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'PERCENT_OF_OUTSTANDING', bps: 200 }, interest: 'TO_FORECLOSURE_DATE' },
  allocationOrder: ['FEES', 'INTEREST', 'PRINCIPAL'], minAmountPaise: null, maxAmountPaise: '50000000',
} as const;

/** A stored v1 gold scheme config (parseStoredSchemeConfig reads it as assumed v2). */
const GOLD_V1 = {
  interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'DAYS_30', partMonth: 'PRO_RATA', minimumDays: 15, graceDays: 7, penalRateBps: 200,
  penalBasis: 'OVERDUE_INTEREST', rounding: 'RUPEE', tenureMonths: 12, maxLtvBps: 7500, loanPerGramPaise: { '916': '500000' }, emiMethod: null,
};

describe('loan event kinds', () => {
  it('REVERSAL and FEE_CHARGE are appended at the end of the stored kinds (Postgres enums only grow); the engine reads the stored kinds', () => {
    expect(LOAN_EVENT_KINDS.slice(-2)).toEqual(['REVERSAL', 'FEE_CHARGE']);
    expect(ENGINE_EVENT_KINDS).toBe(LOAN_EVENT_KINDS);
    expect(new Set(ENGINE_EVENT_KINDS).size).toBe(ENGINE_EVENT_KINDS.length);
    for (const k of ENGINE_EVENT_KINDS) expect(isStoredEventKind(k), k).toBe(true);
  });
  it('the payload → columns mapping the DB trigger repeats (loan_events_3b_before_insert)', () => {
    const payment = {
      paymentId: U(1), mode: 'UPI', amountPaise: '10500', split: { interestPaise: '3000', penalPaise: '500', principalPaise: '7000' },
      excessPaise: '0', excessHandling: 'NONE',
    };
    expect(eventColumnsFor('PAYMENT', payment)).toEqual({ principalPaise: 7000n, interestPaise: 3000n });
    expect(eventColumnsFor('FEE_CHARGE', { feeKind: 'BOUNCE', amountPaise: '50000', instalmentNo: 2 })).toEqual({ principalPaise: 0n, interestPaise: 0n });
    expect(eventColumnsFor('RENEWAL', { direction: 'IN', requestId: U(2), otherLoanId: U(3), principalPaise: '100000', renewalDayInterest: 'OLD_LOAN_ONLY' })).toEqual({ principalPaise: 100000n, interestPaise: 0n });
    expect(eventColumnsFor('RENEWAL', { direction: 'OUT', requestId: U(2), otherLoanId: U(3), principalPaise: '100000', renewalDayInterest: null })).toEqual({ principalPaise: 100000n, interestPaise: 0n });
    // Money review M-3 / I-3 (2 Dec): RENEWAL IN names servicing.renewal.renewalDayInterest and an opening correction names
    // servicing.openingCorrection — required, no default; the other side / other reasons name none.
    expect(() => eventColumnsFor('RENEWAL', { direction: 'IN', requestId: U(2), otherLoanId: U(3), principalPaise: '100000', renewalDayInterest: null })).toThrow();
    expect(() => eventColumnsFor('RENEWAL', { direction: 'OUT', requestId: U(2), otherLoanId: U(3), principalPaise: '100000', renewalDayInterest: 'BOTH_LOANS' })).toThrow();
    expect(() => eventColumnsFor('ADJUSTMENT_OUT', { reason: 'OPENING_CORRECTION', requestId: U(4), principalPaise: '100', interestPaise: '20' })).toThrow();
    expect(eventColumnsFor('ADJUSTMENT_OUT', { reason: 'OPENING_CORRECTION', requestId: U(4), principalPaise: '100', interestPaise: '20', correctionInterest: 'CATCH_UP_DUE_ON_CORRECTION_DATE' }))
      .toEqual({ principalPaise: 100n, interestPaise: 20n });
  });
});

describe('payments and credit', () => {
  it('receipt numbers per concern and references compared upper case', () => {
    expect(formatReceiptNo('GRC', 7)).toBe('GRC-R000007');
    expect(() => formatReceiptNo('grc', 1)).toThrow(RangeError);
    expect(() => formatReceiptNo('GRC', 0)).toThrow(RangeError);
    expect(normalisePaymentReference('  utr12345 ')).toBe('UTR12345');
  });
  it('an EMI payment payload: fees / interest / principal + excess = the amount; the excess needs the customer’s choice (MMGC 1.2)', () => {
    const p = {
      paymentId: U(1), mode: 'CASH', amountPaise: '6000', split: { feesPaise: '500', interestPaise: '1000', principalPaise: '4000' },
      excessPaise: '500', excessHandling: 'CUSTOMER_CREDIT',
    };
    expect(emiPaymentPayloadSchema.safeParse(p).success).toBe(true);
    expect(emiPaymentPayloadSchema.safeParse({ ...p, excessHandling: 'NONE' }).success).toBe(false);
    expect(emiPaymentPayloadSchema.safeParse({ ...p, amountPaise: '6001' }).success).toBe(false);
    expect(emiPaymentPayloadSchema.safeParse({ ...p, split: { ...p.split, penalPaise: '0' } }).success).toBe(false); // EMI loans have no penal bucket
  });
});

describe('EMI scheme config (engine shape) and parse-on-read by loan type', () => {
  it('every field is required, with no default; FLAT is not offered (MMGC 1.8)', () => {
    expect(emiSchemeConfigSchema.safeParse(EMI).success).toBe(true);
    for (const key of Object.keys(EMI)) {
      const { [key]: _gone, ...rest } = EMI as Record<string, unknown>;
      expect(emiSchemeConfigSchema.safeParse(rest).success, key).toBe(false);
    }
    expect(emiSchemeConfigSchema.safeParse({ ...EMI, method: 'FLAT' }).success).toBe(false);
  });
  it('gold reads interest configs and refuses EMI; non-gold reads EMI, and a v1 / v2 row is not bookable until re-saved', () => {
    expect(() => parseStoredLoanSchemeConfig(EMI, 'GOLD')).toThrow(SchemeConfigError);
    expect(parseStoredLoanSchemeConfig(GOLD_V1, 'GOLD').kind).toBe('INTEREST');
    expect(parseStoredLoanSchemeConfig({ schemaVersion: 2, emiMethod: 'FLAT' }, 'BIKE')).toEqual({ kind: 'NOT_BOOKABLE', reason: 'NON_GOLD_NEEDS_EMI_CONFIG' });
    expect(parseStoredLoanSchemeConfig(EMI, 'CAR')).toMatchObject({ kind: 'EMI', config: { method: 'REDUCING' } });
    expect(() => parseStoredLoanSchemeConfig({ ...EMI, rateBps: 0 }, 'UNSECURED')).toThrow(SchemeConfigError);
  });
});

describe('auto-approval policies', () => {
  const conditions = {
    TOP_UP: { type: 'TOP_UP', requireKycVerified: true, noOverdueMonths: 6, maxLtvAfterBps: 7000, maxAmountPaise: '5000000' },
    RENEWAL: { type: 'RENEWAL', cleanHistoryMonths: 12, maxLtvBps: 7500 },
    REPEAT_CUSTOMER_GOLD_LOAN: { type: 'REPEAT_CUSTOMER_GOLD_LOAN', minClosedLoans: 2, maxAmountPaise: '10000000', maxLtvBps: 7000 },
  } as const;
  it('every number is required (no defaults); UPI posting is registered but not selectable before Stage 11', () => {
    for (const c of Object.values(conditions)) {
      expect(policyConditionsSchema.safeParse(c).success, c.type).toBe(true);
      for (const key of Object.keys(c).filter((k) => k !== 'type')) {
        const { [key]: _gone, ...rest } = c as Record<string, unknown>;
        expect(policyConditionsSchema.safeParse(rest).success, `${c.type}.${key}`).toBe(false);
      }
    }
    expect(POLICY_TYPES).toContain('INTEREST_UPI_POSTING');
    expect(SELECTABLE_POLICY_TYPES).not.toContain('INTEREST_UPI_POSTING');
  });
});

describe('requests (3b)', () => {
  it('a data schema and a placeholder chain for every 3b request type; payouts are the last two steps', () => {
    // Stage 5's types have their own schemas and chains (STAGE5_REQUEST_DATA_SCHEMAS / DEFAULT_STAGE5_CHAINS).
    const types = REQUEST_TYPES.filter((t) => t !== 'GOLD_LOAN' && t !== 'WAIVER' && t !== 'IPM_MEMBER_CHANGE' && t !== 'INVESTMENT_IN' && t !== 'INVESTOR_PAYOUT_RUN' && !t.startsWith('PLEDGE') && !t.startsWith('TAKEOVER'));
    expect(Object.keys(STAGE3B_REQUEST_DATA_SCHEMAS).sort()).toEqual([...types].sort());
    expect(Object.keys(DEFAULT_STAGE3B_CHAINS).sort()).toEqual([...types].sort());
    const withPayout = Object.entries(DEFAULT_STAGE3B_CHAINS).filter(([, c]) => c.steps.some((s) => s.kind.startsWith('PAYOUT'))).map(([t]) => t).sort();
    expect(withPayout).toEqual(['CREDIT_REFUND', 'EMI_LOAN', 'GOLD_PURCHASE', 'LOAN_TOPUP']);
    for (const [type, c] of Object.entries(DEFAULT_STAGE3B_CHAINS)) {
      const kinds = c.steps.map((s) => s.kind);
      const first = kinds.findIndex((k) => k.startsWith('PAYOUT'));
      if (first >= 0) expect(kinds.slice(first), type).toEqual(['PAYOUT_PREPARE', 'PAYOUT_CHECK']);
    }
  });
  it('top-up data: the payout is the top-up less the interest and penal settled from it (MMGC 1.3)', () => {
    const d = {
      loanId: U(1), amountPaise: '5000000', eligibleTotalPaise: '15000000', maxTopUpPaise: '5000000', settleInterestPaise: '120000', settlePenalPaise: '5000',
      netPayoutPaise: '4875000', newPrincipalPaise: '15000000', ltvAfterBps: 7400, rules: { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' },
      rateDate: '2026-12-01', goldRateIds: [U(2)], asOf: '2026-12-01',
    };
    expect(topUpRequestDataSchema.safeParse(d).success).toBe(true);
    expect(topUpRequestDataSchema.safeParse({ ...d, netPayoutPaise: '4880000' }).success).toBe(false);
    expect(topUpRequestDataSchema.safeParse({ ...d, interestClearing: 'DEDUCT_FROM_TOPUP' }).success).toBe(false); // decided, not a choice
  });
  it('part-release data: released and kept jewels are disjoint; renewal data: the payment is interest + penal + principal to repay (MMGC 1.5)', () => {
    const pr = {
      loanId: U(1), lotId: U(2), jewelIds: [U(3)], keptJewelIds: [U(4)], rule: 'REMAINING_WITHIN_SCHEME_ELIGIBILITY', keptEligiblePaise: '50000',
      principalReductionPaise: '13000', requiredPaymentPaise: '14200', split: { interestPaise: '1200', penalPaise: '0', principalPaise: '13000' },
      principalAfterPaise: '50000', ltvAfterBps: 7000, remainingNetMg: 9000, rateDate: '2026-12-01', goldRateIds: [U(5)], asOf: '2026-12-01',
    };
    expect(partReleaseRequestDataSchema.safeParse(pr).success).toBe(true);
    expect(partReleaseRequestDataSchema.safeParse({ ...pr, keptJewelIds: [U(3)] }).success).toBe(false);
    expect(partReleaseRequestDataSchema.safeParse({ ...pr, keptJewelIds: [] }).success).toBe(false); // releasing all is closing
    const rn = {
      loanId: U(1), lotId: U(2), concernId: U(3), schemeId: U(4), schemeVersion: 2, schemeChoiceReason: null, oldLoanClosingRules: 'NOT_APPLY', renewalDayInterest: 'BOTH_LOANS',
      interestToPayPaise: '3000', penalToPayPaise: '0', principalReductionPaise: '5000', requiredPaymentPaise: '8000', carriedPrincipalPaise: '95000',
      eligiblePaise: '95000', ltvAfterBps: 7400, rateDate: '2026-12-01', goldRateIds: [U(5)], asOf: '2026-12-01',
    };
    expect(renewalRequestDataSchema.safeParse(rn).success).toBe(true);
    expect(renewalRequestDataSchema.safeParse({ ...rn, requiredPaymentPaise: '5000' }).success).toBe(false);
    expect(renewalRequestDataSchema.safeParse({ ...rn, unpaidInterest: 'CAPITALISE' }).success).toBe(false); // never capitalised
    const { renewalDayInterest: _r, ...noRule } = rn;
    expect(renewalRequestDataSchema.safeParse(noRule).success).toBe(false); // M-3: required, no default
  });
  it('a back-dated payment: split + excess = amount, a reference for UPI / bank, and the customer’s choice for an excess', () => {
    const b = {
      loanId: U(1), businessDate: '2026-11-28', amountPaise: '10000', mode: 'UPI', reference: 'UTR123456', proofDocumentId: null,
      quotedSplit: { interestPaise: '3000', penalPaise: '0', principalPaise: '6000', feesPaise: '0' }, excessPaise: '1000', excessChoice: 'REFUND', reason: 'Paid on Friday',
    };
    expect(paymentBackdateRequestDataSchema.safeParse(b).success).toBe(true);
    expect(paymentBackdateRequestDataSchema.safeParse({ ...b, excessChoice: null }).success).toBe(false);
    expect(paymentBackdateRequestDataSchema.safeParse({ ...b, reference: null }).success).toBe(false);
    expect(paymentBackdateRequestDataSchema.safeParse({ ...b, excessPaise: '999' }).success).toBe(false);
  });
});

describe('ledger, purchase and vehicles', () => {
  it('penal and fee receivables are ASSET kinds with loan-dimension codes; REFUND and FEE_CHARGE posting kinds are appended', () => {
    // Stage 5 appended TAKEOVER_RECEIVABLE after them; Stage 7 · B its three pledge kinds.
    expect(ACCOUNT_KINDS.slice(-9, -7)).toEqual(['PENAL_RECEIVABLE', 'FEE_RECEIVABLE']);
    expect(ACCOUNT_KIND_TYPES.PENAL_RECEIVABLE).toEqual(['ASSET']);
    expect(accountCode.penalReceivable('GRC', 'GOLD')).toBe('PENAL_RECEIVABLE:GRC:GOLD');
    expect(accountCode.feeReceivable('GRC', 'BIKE')).toBe('FEE_RECEIVABLE:GRC:BIKE');
    // Appended in order (later stages add theirs after them).
    expect(LEDGER_TXN_KINDS.indexOf('FEE_CHARGE')).toBe(LEDGER_TXN_KINDS.indexOf('REFUND') + 1);
    expect(LEDGER_TXN_KINDS.indexOf('TAKEOVER_PAYOUT')).toBeGreaterThan(LEDGER_TXN_KINDS.indexOf('FEE_CHARGE'));
  });
  it('purchase deductions: the four MMGC types (1.7), each a % or a fixed amount set by an MD — every line required', () => {
    const all = {
      STONE_WEIGHT: { kind: 'PERCENT_OF_VALUE', bps: 100 }, PURITY_ADJUSTMENT: { kind: 'PERCENT_OF_VALUE', bps: 0 },
      MELTING_LOSS: { kind: 'PERCENT_OF_VALUE', bps: 200 }, TESTING_CHARGE: { kind: 'FIXED', paise: '10000' },
    };
    expect(purchaseDeductionsSettingSchema.safeParse(all).success).toBe(true);
    const { MELTING_LOSS: _m, ...missing } = all;
    expect(purchaseDeductionsSettingSchema.safeParse(missing).success).toBe(false);
    expect(formatPurchaseRef(12)).toBe('PUR000012');
  });
  it('vehicle registrations are compared without spaces or dashes', () => {
    expect(normaliseRegNo('tn 38-ab 1234')).toBe('TN38AB1234');
    const v = vehicleDetailsSchema.safeParse({
      regNo: 'TN 38 AB 1234', make: 'Hero', model: 'Splendor', year: 2024, chassisNo: 'chassis123', engineNo: 'engine123', hypothecationNoted: true,
      insuranceExpiry: '2027-03-31', location: null,
    });
    expect(v.success && v.data.regNo).toBe('TN38AB1234');
  });
});
