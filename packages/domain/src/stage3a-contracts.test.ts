import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GOLD_LOAN_CHAIN, RAISER, accountCode, accrue, appraisalEligibilitySchema, appraisalValuationSchema, bestFit, chainDefinitionSchema,
  CUSTOMER_UPLOAD_DOCUMENT_TYPES, DOCUMENT_TYPE_CATEGORY, DOCUMENT_TYPES, eligibilityForSchemes, formatGoldLotNo, goldLoanRequestDataSchema,
  hasOnlyKnownPlaceholders, isBalanced, isValidHuid, netWeightMg, normaliseHuid, templateBodySchema, templatePlaceholders, valueGold,
  ACCOUNT_CODE_PATTERN, ACCOUNT_KINDS, ACCOUNT_KIND_TYPES, APPRAISER_OF_RECORD, LEDGER_TXN_KINDS, LOAN_PAYOUT_PURPOSES, PAYOUT_PURPOSES,
  SchemeNotBookableError, TEMPLATE_PLACEHOLDERS_3A, UPI_ID_PATTERN, isAllowedAccountType, parseStoredSchemeConfig, type ChainDefinition,
} from './index';

describe('gold helpers', () => {
  it('net weight is gross minus stone, and the stone must be lighter', () => {
    expect(netWeightMg(10_250, 250)).toBe(10_000);
    expect(netWeightMg(5000, 0)).toBe(5000);
    expect(() => netWeightMg(1000, 1000)).toThrow(RangeError);
    expect(() => netWeightMg(1000.5, 0)).toThrow(RangeError);
    expect(() => netWeightMg(0, 0)).toThrow(RangeError);
  });
  it('HUID is 6 capital letters/digits', () => {
    expect(isValidHuid(normaliseHuid(' ab12 cd'))).toBe(true);
    expect(isValidHuid('AB12C')).toBe(false);
    expect(isValidHuid('ab12cd')).toBe(false);
  });
  it('formats lot numbers', () => {
    expect(formatGoldLotNo(1)).toBe('LOT000001');
    expect(formatGoldLotNo(1234567)).toBe('LOT1234567');
    expect(() => formatGoldLotNo(0)).toThrow(RangeError);
  });
  it('valuation and eligibility snapshots keep paise as strings', () => {
    const id = '7b2d3c1e-6f4a-4c3b-9d2e-1a2b3c4d5e6f';
    expect(appraisalValuationSchema.safeParse({
      rateDate: '2026-11-28', byPurity: [{ purityPpt: 916, netMg: 10000, goldRateId: id, ratePaisePerGram: '700000', valuePaise: '7000000' }],
      totalNetMg: 10000, metalValuePaise: '7000000',
    }).success).toBe(true);
    const scheme = { schemeId: id, schemeVersion: 1, code: 'G1', name: 'Gold', eligible: false, reasons: ['LTV_EXCEEDED'], eligiblePaise: '0', ltvBps: null, maxLtvBps: 7500, rateBps: 300, interestBasis: 'MONTHLY_RATE' };
    expect(appraisalEligibilitySchema.safeParse({ schemes: [scheme], bestFitRule: null, bestFit: null }).success).toBe(true);
    // No recommendation without the MD's rule; a recommendation names its rule.
    const fit = { schemeId: id, schemeVersion: 1, reason: { code: 'LOWEST_RATE', params: {} } };
    expect(appraisalEligibilitySchema.safeParse({ schemes: [scheme], bestFitRule: null, bestFit: fit }).success).toBe(false);
    expect(appraisalEligibilitySchema.safeParse({ schemes: [scheme], bestFitRule: 'LOWEST_RATE', bestFit: fit }).success).toBe(true);
    expect(appraisalEligibilitySchema.safeParse({ schemes: [scheme], bestFitRule: 'LOWEST_RATE', bestFit: { ...fit, reason: { code: 'HIGHEST_ELIGIBLE', params: {} } } }).success).toBe(false);
    expect(appraisalValuationSchema.safeParse({ rateDate: '2026-11-28', byPurity: [], totalNetMg: 0, metalValuePaise: 7000000 }).success).toBe(false);
  });
});

describe('document types (Stage 3a additions)', () => {
  it('every type has a category; loan documents are not in the customer upload picker', () => {
    for (const t of DOCUMENT_TYPES) expect(DOCUMENT_TYPE_CATEGORY[t]).toBeDefined();
    expect(DOCUMENT_TYPE_CATEGORY.LOAN_AGREEMENT).toBe('LOAN_AGREEMENT');
    expect(CUSTOMER_UPLOAD_DOCUMENT_TYPES).not.toContain('LOAN_AGREEMENT');
    expect(CUSTOMER_UPLOAD_DOCUMENT_TYPES).toContain('AADHAAR');
  });
});

describe('approval chain definition', () => {
  it('the default gold-loan chain is valid', () => {
    expect(chainDefinitionSchema.parse(DEFAULT_GOLD_LOAN_CHAIN)).toEqual(DEFAULT_GOLD_LOAN_CHAIN);
    expect(DEFAULT_GOLD_LOAN_CHAIN.steps.map((s) => s.code)).toEqual(['APPRAISER_CHECK', 'OH_APPROVAL', 'MD_APPROVAL', 'PAYOUT_PREPARE', 'PAYOUT_CHECK']);
  });
  const withSteps = (f: (s: ChainDefinition['steps']) => ChainDefinition['steps']) =>
    chainDefinitionSchema.safeParse({ ...DEFAULT_GOLD_LOAN_CHAIN, steps: f(structuredClone(DEFAULT_GOLD_LOAN_CHAIN.steps)) }).success;
  it('refuses duplicate codes and references to later or unknown steps', () => {
    expect(withSteps((s) => [s[0]!, { ...s[1]!, code: 'APPRAISER_CHECK' }, ...s.slice(2)])).toBe(false);
    expect(withSteps((s) => [{ ...s[0]!, differentFrom: [RAISER, 'OH_APPROVAL'] }, ...s.slice(1)])).toBe(false);
  });
  it('the raiser can never decide a step', () => {
    expect(withSteps((s) => [{ ...s[0]!, differentFrom: [] }, ...s.slice(1)])).toBe(false);
  });
  it('the appraiser of record can never check or approve (every CHECK / APPROVE step lists it)', () => {
    for (const step of DEFAULT_GOLD_LOAN_CHAIN.steps) {
      if (step.kind === 'CHECK' || step.kind === 'APPROVE') expect(step.differentFrom).toContain(APPRAISER_OF_RECORD);
    }
    expect(withSteps((s) => [{ ...s[0]!, differentFrom: [RAISER] }, ...s.slice(1)])).toBe(false);
    expect(withSteps((s) => [s[0]!, { ...s[1]!, differentFrom: [RAISER, 'APPRAISER_CHECK'] }, ...s.slice(2)])).toBe(false);
    // Payout steps may leave it out (the appraiser does not hold payout permissions anyway).
    expect(withSteps((s) => [...s.slice(0, 3), { ...s[3]!, differentFrom: [RAISER] }, s[4]!])).toBe(true);
  });
  it('RAISER and APPRAISER_OF_RECORD are reserved, not step codes', () => {
    expect(withSteps((s) => [{ ...s[0]!, code: 'APPRAISER_OF_RECORD' }, ...s.slice(1)])).toBe(false);
    expect(withSteps((s) => [{ ...s[0]!, code: 'RAISER' }, ...s.slice(1)])).toBe(false);
  });
  it('payout prepare is followed directly by a check by a different person, at the end', () => {
    expect(withSteps((s) => s.slice(0, 4))).toBe(false);
    expect(withSteps((s) => [s[0]!, s[3]!, s[1]!, s[2]!, s[4]!])).toBe(false);
    expect(withSteps((s) => [...s.slice(0, 4), { ...s[4]!, differentFrom: [RAISER] }])).toBe(false);
    expect(withSteps((s) => s.slice(0, 3))).toBe(true); // a chain without payout (3b servicing types)
  });
  it('gold-loan request data needs the appraisal, scheme version and amount', () => {
    const id = '7b2d3c1e-6f4a-4c3b-9d2e-1a2b3c4d5e6f';
    const ok = { appraisalId: id, concernId: id, schemeId: id, schemeVersion: 1, schemeChoiceReason: null, amountPaise: '10000000', eligiblePaise: '12000000', checklist: [] };
    expect(goldLoanRequestDataSchema.safeParse(ok).success).toBe(true);
    expect(goldLoanRequestDataSchema.safeParse({ ...ok, amountPaise: '0' }).success).toBe(false);
    expect(goldLoanRequestDataSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
});

describe('ledger', () => {
  it('balanced = debits equal credits over at least two positive lines', () => {
    expect(isBalanced([{ side: 'DR', amountPaise: 100n }, { side: 'CR', amountPaise: 60n }, { side: 'CR', amountPaise: 40n }])).toBe(true);
    expect(isBalanced([{ side: 'DR', amountPaise: 100n }, { side: 'CR', amountPaise: 99n }])).toBe(false);
    expect(isBalanced([{ side: 'DR', amountPaise: 100n }])).toBe(false);
    expect(isBalanced([{ side: 'DR', amountPaise: 0n }, { side: 'CR', amountPaise: 0n }])).toBe(false);
    expect(isBalanced([{ side: 'DR', amountPaise: -5n }, { side: 'CR', amountPaise: -5n }])).toBe(false);
  });
  it('account codes are stable and well-formed', () => {
    const codes = [accountCode.cash('HO'), accountCode.loanPrincipal('GRC', 'GOLD'), accountCode.interestIncome('MAX', 'BIKE'), accountCode.suspense(),
      accountCode.bank('7b2d3c1e-6f4a-4c3b-9d2e-1a2b3c4d5e6f')];
    expect(codes.slice(0, 4)).toEqual(['CASH:HO', 'LOAN_PRINCIPAL:GRC:GOLD', 'INTEREST_INCOME:MAX:BIKE', 'SUSPENSE']);
    for (const c of codes) expect(c).toMatch(ACCOUNT_CODE_PATTERN);
    for (const c of [accountCode.feeIncome('GRC', 'GOLD'), accountCode.customerPayable('GRC'), accountCode.rounding('GRC'),
      accountCode.gstPayable('GRC'), accountCode.stockGold('HO'), accountCode.openingEquity('GRC')]) expect(c).toMatch(ACCOUNT_CODE_PATTERN);
  });
  it('account kinds and their allowed types (IPM and SUSPENSE on either side)', () => {
    for (const k of ['FEE_INCOME', 'CUSTOMER_PAYABLE', 'ROUNDING', 'GST_PAYABLE', 'STOCK_GOLD'] as const) expect(ACCOUNT_KINDS).toContain(k);
    expect(isAllowedAccountType('IPM', 'ASSET') && isAllowedAccountType('IPM', 'LIABILITY')).toBe(true);
    expect(isAllowedAccountType('SUSPENSE', 'ASSET') && isAllowedAccountType('SUSPENSE', 'LIABILITY')).toBe(true);
    expect(isAllowedAccountType('CASH', 'LIABILITY')).toBe(false);
    expect(isAllowedAccountType('OTHER', 'EQUITY')).toBe(true);
    expect(Object.keys(ACCOUNT_KIND_TYPES).sort()).toEqual(ACCOUNT_KINDS.filter((k) => k !== 'OTHER').sort());
  });
  it('transaction kinds cover servicing and opening balances', () => {
    for (const k of ['INTEREST_CHARGE', 'PENAL_CHARGE', 'WAIVER', 'OPENING_BALANCE', 'PAYMENT', 'TOPUP', 'PART_RELEASE', 'CLOSURE', 'RENEWAL',
      'GOLD_PURCHASE', 'ADJUSTMENT', 'REVERSAL', 'DISBURSAL'] as const) expect(LEDGER_TXN_KINDS).toContain(k);
    expect(LEDGER_TXN_KINDS).not.toContain('OPENING');
  });
});

describe('payouts', () => {
  it('loan purposes are a subset of the purposes; UPI ids look like name@bank', () => {
    for (const p of LOAN_PAYOUT_PURPOSES) expect(PAYOUT_PURPOSES).toContain(p);
    expect(UPI_ID_PATTERN.test('kumar.r@okaxis')).toBe(true);
    expect(UPI_ID_PATTERN.test('kumar')).toBe(false);
    expect(UPI_ID_PATTERN.test('a@1bank')).toBe(false);
  });
});

describe('templates', () => {
  it('the agreement can state the scheme terms and the tenure end', () => {
    expect(TEMPLATE_PLACEHOLDERS_3A).toEqual(expect.arrayContaining(['schemeTerms', 'tenureEndDate']));
  });
  it('lists placeholders and refuses unknown ones', () => {
    expect(templatePlaceholders('Dear {{customerName}}, loan {{ loanNo }} for {{customerName}}')).toEqual(['customerName', 'loanNo']);
    expect(hasOnlyKnownPlaceholders('{{customerName}} {{loanNo}}')).toBe(true);
    expect(hasOnlyKnownPlaceholders('{{customerPan}}')).toBe(false);
    expect(hasOnlyKnownPlaceholders('{{customerName}')).toBe(false);
    expect(templateBodySchema.safeParse('## Agreement\n\nThis loan {{loanNo}} is given to {{customerName}}.').success).toBe(true);
  });
});

describe('3a stubs', () => {
  it('throw "not implemented" naming their track', () => {
    const bookable = { config: {} as never, upgradedFrom: null, assumed: [] };
    expect(() => accrue([], bookable, '2026-11-28')).toThrow('not implemented: 3a-A (accrue)');
    expect(() => valueGold([], [])).toThrow('not implemented: 3a-B (valueGold)');
    expect(() => eligibilityForSchemes({ rateDate: '', byPurity: [], totalNetMg: 0, metalValuePaise: 0n }, [], [])).toThrow('3a-B');
    expect(() => bestFit([], 'HIGHEST_ELIGIBLE_AMOUNT', { safeBelowBps: 9000 })).toThrow('3a-B');
  });
  it('accrue refuses a scheme version whose rules were assumed (upgraded v1), before anything else', () => {
    const v1 = {
      interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'DAYS_30', partMonth: 'PRO_RATA', minimumDays: 15, graceDays: 7, penalRateBps: 0,
      penalBasis: 'OVERDUE_INTEREST', rounding: 'RUPEE', tenureMonths: 12, maxLtvBps: 7500, loanPerGramPaise: { '916': '500000' }, emiMethod: null,
    };
    expect(() => accrue([], parseStoredSchemeConfig(v1), '2026-11-28')).toThrow(SchemeNotBookableError);
  });
});
