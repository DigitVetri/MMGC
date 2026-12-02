// Track A posting rules: worked examples (hand-computed) — every draft balances; zero buckets are left out.
import { describe, expect, it } from 'vitest';
import { isBalanced } from '@mmgc/domain';
import { postCreditAdjustment, postInterestRecognition, postOpeningCorrection, postPayment, postRefund } from './posting-rules-payment';

const ctx = {
  loanId: '00000000-0000-4000-8000-000000000001', subHead: 'GRC 5970', concernId: '00000000-0000-4000-8000-0000000000c1', concernCode: 'GRC',
  loanType: 'GOLD' as const, branchId: '00000000-0000-4000-8000-0000000000b1', businessDate: '2026-12-01',
};
const lines = (d: { entries: { accountCode: string; side: string; amountPaise: bigint }[] }) => d.entries.map((e) => `${e.side} ${e.accountCode} ${e.amountPaise}`);

describe('postPayment', () => {
  it('₹10,000 cash = interest ₹2,700 + penal ₹14.40 + principal ₹7,285.60: DR cash ₹10,000 / CR each bucket', () => {
    // 2,70,000 + 1,440 + 7,28,560 = 10,00,000 paise.
    const d = postPayment({
      ...ctx, paymentId: '00000000-0000-4000-8000-0000000000a1', receiptNo: 'GRC-R000001', mode: 'CASH', receivingAccountCode: 'CASH:HO',
      interestPaise: 270_000n, penalPaise: 1_440n, principalPaise: 728_560n, feesPaise: 0n, creditPaise: 0n,
    });
    expect(d.kind).toBe('PAYMENT');
    expect(d.source).toEqual({ type: 'payment', id: '00000000-0000-4000-8000-0000000000a1' });
    expect(lines(d)).toEqual([
      'DR CASH:HO 1000000', 'CR INTEREST_RECEIVABLE:GRC:GOLD 270000', 'CR PENAL_RECEIVABLE:GRC:GOLD 1440', 'CR LOAN_PRINCIPAL:GRC:GOLD 728560',
    ]);
    expect(isBalanced(d.entries)).toBe(true);
    expect(d.entries.every((e) => e.loanId === ctx.loanId)).toBe(true);
  });
  it('an excess of ₹500 is held as customer credit: CR customer payable ₹500, DR the whole ₹95,500', () => {
    // 90,00,000 principal + 0 interest + 50,000 excess = 90,50,000 … plus interest 5,00,000 = 95,50,000.
    const d = postPayment({
      ...ctx, paymentId: '00000000-0000-4000-8000-0000000000a2', receiptNo: 'GRC-R000002', mode: 'BANK', receivingAccountCode: 'BANK:main',
      interestPaise: 500_000n, penalPaise: 0n, principalPaise: 9_000_000n, feesPaise: 0n, creditPaise: 50_000n,
    });
    expect(lines(d)).toEqual(['DR BANK:main 9550000', 'CR INTEREST_RECEIVABLE:GRC:GOLD 500000', 'CR LOAN_PRINCIPAL:GRC:GOLD 9000000', 'CR CUSTOMER_PAYABLE:GRC 50000']);
    expect(isBalanced(d.entries)).toBe(true);
  });
  it('EMI fees go to fee receivable; nothing at all is refused', () => {
    const d = postPayment({
      ...ctx, loanType: 'BIKE', paymentId: '00000000-0000-4000-8000-0000000000a3', receiptNo: 'GRC-R000003', mode: 'UPI', receivingAccountCode: 'BANK:main',
      interestPaise: 0n, penalPaise: 0n, principalPaise: 0n, feesPaise: 50_000n, creditPaise: 0n,
    });
    expect(lines(d)).toEqual(['DR BANK:main 50000', 'CR FEE_RECEIVABLE:GRC:BIKE 50000']);
    expect(() => postPayment({ ...ctx, paymentId: 'x', receiptNo: 'r', mode: 'CASH', receivingAccountCode: 'CASH:HO', interestPaise: 0n, penalPaise: 0n, principalPaise: 0n, feesPaise: 0n, creditPaise: 0n }))
      .toThrow('more than zero');
  });
});

describe('postInterestRecognition (the difference, 3a M-7)', () => {
  const source = { type: 'payment', id: '00000000-0000-4000-8000-0000000000a1' };
  it('engine interest ₹4,050 − receivable ₹2,700 = ₹1,350 recognised; penal ₹14.40 − 0 = ₹14.40', () => {
    const ds = postInterestRecognition({ ...ctx, interestPaise: 405_000n - 270_000n, penalPaise: 1_440n, source });
    expect(ds.map((d) => d.kind)).toEqual(['INTEREST_CHARGE', 'PENAL_CHARGE']);
    expect(lines(ds[0]!)).toEqual(['DR INTEREST_RECEIVABLE:GRC:GOLD 135000', 'CR INTEREST_INCOME:GRC:GOLD 135000']);
    expect(lines(ds[1]!)).toEqual(['DR PENAL_RECEIVABLE:GRC:GOLD 1440', 'CR PENAL_INCOME:GRC:GOLD 1440']);
    expect(ds.every((d) => isBalanced(d.entries) && d.source === source)).toBe(true);
  });
  it('negative (a reversal re-derived the past): −₹12 takes recognition back (DR income / CR receivable); 0 gives no draft', () => {
    const ds = postInterestRecognition({ ...ctx, interestPaise: -1_200n, penalPaise: 0n, source });
    expect(ds).toHaveLength(1);
    expect(lines(ds[0]!)).toEqual(['DR INTEREST_INCOME:GRC:GOLD 1200', 'CR INTEREST_RECEIVABLE:GRC:GOLD 1200']);
    expect(postInterestRecognition({ ...ctx, interestPaise: 0n, penalPaise: 0n, source })).toEqual([]);
  });
});

describe('credit, refund and opening correction', () => {
  it('credit ₹1,000 applied as interest ₹600 + principal ₹400: DR customer payable / CR the buckets', () => {
    const d = postCreditAdjustment({ ...ctx, requestId: '00000000-0000-4000-8000-0000000000e1', interestPaise: 60_000n, penalPaise: 0n, principalPaise: 40_000n, feesPaise: 0n });
    expect(d.kind).toBe('ADJUSTMENT');
    expect(d.source).toEqual({ type: 'request', id: '00000000-0000-4000-8000-0000000000e1' });
    expect(lines(d)).toEqual(['DR CUSTOMER_PAYABLE:GRC 100000', 'CR INTEREST_RECEIVABLE:GRC:GOLD 60000', 'CR LOAN_PRINCIPAL:GRC:GOLD 40000']);
  });
  it('refund ₹500 by bank: DR customer payable / CR the payout’s bank account (kind REFUND, source payout)', () => {
    const d = postRefund({ concernId: ctx.concernId, concernCode: 'GRC', branchId: ctx.branchId, businessDate: ctx.businessDate, payoutId: '00000000-0000-4000-8000-0000000000f1', amountPaise: 50_000n, sourceAccountCode: 'BANK:main' });
    expect(d.kind).toBe('REFUND');
    expect(lines(d)).toEqual(['DR CUSTOMER_PAYABLE:GRC 50000', 'CR BANK:main 50000']);
  });
  it('opening up by ₹2,000 principal + ₹120 interest: DR principal, DR interest receivable / CR opening equity ₹2,120; down mirrors it', () => {
    const up = postOpeningCorrection({ ...ctx, loanEventId: '00000000-0000-4000-8000-0000000000d1', direction: 'UP', principalPaise: 200_000n, interestPaise: 12_000n });
    expect(lines(up)).toEqual(['DR LOAN_PRINCIPAL:GRC:GOLD 200000', 'DR INTEREST_RECEIVABLE:GRC:GOLD 12000', 'CR OPENING_EQUITY:GRC 212000']);
    const down = postOpeningCorrection({ ...ctx, loanEventId: '00000000-0000-4000-8000-0000000000d1', direction: 'DOWN', principalPaise: 200_000n, interestPaise: 0n });
    expect(lines(down)).toEqual(['CR LOAN_PRINCIPAL:GRC:GOLD 200000', 'DR OPENING_EQUITY:GRC 200000']);
    expect(isBalanced(down.entries)).toBe(true);
  });
});
