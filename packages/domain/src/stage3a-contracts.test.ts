import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GOLD_LOAN_CHAIN, RAISER, accountCode, accrue, appraisalEligibilitySchema, appraisalValuationSchema, bestFit, chainDefinitionSchema,
  CUSTOMER_UPLOAD_DOCUMENT_TYPES, DOCUMENT_TYPE_CATEGORY, DOCUMENT_TYPES, eligibilityForSchemes, formatGoldLotNo, goldLoanRequestDataSchema,
  hasOnlyKnownPlaceholders, isBalanced, isValidHuid, netWeightMg, normaliseHuid, templateBodySchema, templatePlaceholders, valueGold,
  ACCOUNT_CODE_PATTERN, type ChainDefinition, type SchemeConfigV2,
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
    expect(appraisalEligibilitySchema.safeParse({
      schemes: [{ schemeId: id, schemeVersion: 1, code: 'G1', name: 'Gold', eligible: false, reasons: ['LTV_EXCEEDED'], eligiblePaise: '0', ltvBps: null, maxLtvBps: 7500 }],
      bestFit: null,
    }).success).toBe(true);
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
  });
});

describe('templates', () => {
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
    expect(() => accrue([], {} as SchemeConfigV2, '2026-11-28')).toThrow('not implemented: 3a-A (accrue)');
    expect(() => valueGold([], [])).toThrow('not implemented: 3a-B (valueGold)');
    expect(() => eligibilityForSchemes({ rateDate: '', byPurity: [], totalNetMg: 0, metalValuePaise: 0n }, [], [])).toThrow('3a-B');
    expect(() => bestFit([])).toThrow('3a-B');
  });
});
