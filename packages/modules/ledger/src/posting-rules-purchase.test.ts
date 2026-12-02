// Track D: the gold-purchase posting — worked examples by hand, one per option of purchase.deductionAccounting (D-6,
// TBC with the CA), with and without a loan netted, and the shortfall the customer pays (D-4 CUSTOMER_PAYS_DIFFERENCE).
import { describe, expect, it } from 'vitest';
import { isBalanced, type LedgerEntryDraft } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import { postGoldPurchase, type GoldPurchasePostingInput } from './posting-rules-purchase';

const P = '00000000-0000-4000-8000-0000000000a1';
const L = '00000000-0000-4000-8000-0000000000b2';
const base: GoldPurchasePostingInput = {
  purchaseId: P, purchaseRef: 'PUR000001', branchId: '00000000-0000-4000-8000-0000000000c3', branchCode: 'B1', concernId: null, concernCode: null,
  businessDate: '2026-12-02', goldValuePaise: 10_000_000n, deductionsPaise: 360_000n, deductionAccounting: 'PRICE_REDUCTION',
  settlement: { loanId: null, principalPaise: 0n, interestPaise: 0n, penalPaise: 0n }, netPayablePaise: 9_640_000n, shortfallPaise: 0n,
  payoutSourceAccountCode: 'CASH:B1',
};
const withLoan = (over: Partial<GoldPurchasePostingInput> = {}): GoldPurchasePostingInput => ({
  ...base, concernId: '00000000-0000-4000-8000-0000000000d4', concernCode: 'GRC',
  // Settlement ₹51,600 = principal ₹50,000 + interest ₹1,500 + penal ₹100; net = ₹1,00,000 − ₹3,600 − ₹51,600 = ₹44,800.
  settlement: { loanId: L, principalPaise: 5_000_000n, interestPaise: 150_000n, penalPaise: 10_000n }, netPayablePaise: 4_480_000n, ...over,
});
const lines = (e: LedgerEntryDraft[]) => e.map((x) => `${x.side} ${x.accountCode} ${x.amountPaise}`);

describe('postGoldPurchase (track D)', () => {
  it('fresh gold, PRICE_REDUCTION: value ₹1,00,000 − deductions ₹3,600 = stock at ₹96,400, all of it paid out', () => {
    const d = postGoldPurchase(base);
    expect(d.kind).toBe('GOLD_PURCHASE');
    expect(d.source).toEqual({ type: 'gold_purchase', id: P });
    expect(d.loanId).toBeNull();
    expect(lines(d.entries)).toEqual(['DR STOCK_GOLD:B1 9640000', 'CR CASH:B1 9640000']);
    expect(isBalanced(d.entries)).toBe(true);
  });

  it('loan netted, PRICE_REDUCTION: stock ₹96,400 = the loan buckets ₹51,600 + the payout ₹44,800', () => {
    const d = postGoldPurchase(withLoan());
    expect(lines(d.entries)).toEqual([
      'DR STOCK_GOLD:B1 9640000',
      'CR LOAN_PRINCIPAL:GRC:GOLD 5000000', 'CR INTEREST_RECEIVABLE:GRC:GOLD 150000', 'CR PENAL_RECEIVABLE:GRC:GOLD 10000',
      'CR CASH:B1 4480000',
    ]);
    expect(d.entries.filter((e) => e.accountCode.startsWith('LOAN_') || e.accountCode.includes('RECEIVABLE')).every((e) => e.loanId === L)).toBe(true);
    expect(d.loanId).toBe(L);
    expect(d.concernId).toBe(withLoan().concernId);
    expect(isBalanced(d.entries)).toBe(true);
  });

  it('loan netted, FEE_INCOME: stock at the full value ₹1,00,000; the deductions ₹3,600 are fee income', () => {
    const d = postGoldPurchase(withLoan({ deductionAccounting: 'FEE_INCOME' }));
    // DR 10,000,000 = CR 360,000 + 5,000,000 + 150,000 + 10,000 + 4,480,000.
    expect(lines(d.entries)).toEqual([
      'DR STOCK_GOLD:B1 10000000',
      'CR FEE_INCOME:GRC:GOLD 360000',
      'CR LOAN_PRINCIPAL:GRC:GOLD 5000000', 'CR INTEREST_RECEIVABLE:GRC:GOLD 150000', 'CR PENAL_RECEIVABLE:GRC:GOLD 10000',
      'CR CASH:B1 4480000',
    ]);
    expect(isBalanced(d.entries)).toBe(true);
  });

  it('shortfall (CUSTOMER_PAYS_DIFFERENCE): value ₹50,000 − ₹1,800 − loan ₹51,600 → the customer pays ₹3,400 in; nothing is paid out', () => {
    // 5,000,000 − 180,000 − 5,160,000 = −340,000 → net 0, shortfall 340,000.
    const d = postGoldPurchase(withLoan({ goldValuePaise: 5_000_000n, deductionsPaise: 180_000n, netPayablePaise: 0n, shortfallPaise: 340_000n }));
    expect(lines(d.entries)).toEqual([
      'DR STOCK_GOLD:B1 4820000', 'DR CASH:B1 340000',
      'CR LOAN_PRINCIPAL:GRC:GOLD 5000000', 'CR INTEREST_RECEIVABLE:GRC:GOLD 150000', 'CR PENAL_RECEIVABLE:GRC:GOLD 10000',
    ]);
    expect(isBalanced(d.entries)).toBe(true);
  });

  it('no deductions: zero lines are left out', () => {
    const d = postGoldPurchase({ ...base, deductionsPaise: 0n, netPayablePaise: 10_000_000n, deductionAccounting: 'FEE_INCOME', concernCode: 'GRC', concernId: withLoan().concernId });
    expect(lines(d.entries)).toEqual(['DR STOCK_GOLD:B1 10000000', 'CR CASH:B1 10000000']);
  });

  it('refuses figures that do not add up, a loan bucket without its loan, fee income without a concern, and a payout without its source', () => {
    expect(() => postGoldPurchase({ ...base, netPayablePaise: 9_640_001n })).toThrow(ValidationError);
    expect(() => postGoldPurchase({ ...base, netPayablePaise: 1n, shortfallPaise: 1n })).toThrow(ValidationError);
    expect(() => postGoldPurchase(withLoan({ settlement: { ...withLoan().settlement, loanId: null } }))).toThrow(ValidationError);
    expect(() => postGoldPurchase({ ...base, deductionAccounting: 'FEE_INCOME' })).toThrow(/concern/);
    expect(() => postGoldPurchase({ ...base, payoutSourceAccountCode: null })).toThrow(ValidationError);
    expect(() => postGoldPurchase({ ...base, goldValuePaise: 0n, deductionsPaise: 0n, netPayablePaise: 0n })).toThrow(ValidationError);
  });
});
