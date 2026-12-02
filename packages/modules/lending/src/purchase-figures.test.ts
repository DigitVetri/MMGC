// Track D — worked examples of the purchase figures (PDF §7.5: "value from the latest approved rate and deductions, any
// outstanding loan netted off"). Every option of the MD's settings: deductions as % of value and fixed, with and without
// a loan, and both shortfall choices (purchase.shortfall, D-4 TBC). Arithmetic by hand in the comments.
import { describe, expect, it } from 'vitest';
import type { PurchaseDeductionsSetting } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import { purchaseFigures } from './purchase';

// TEST values (STAGE3B_TEST_SETTINGS — not MMGC's rules): stone 1 %, purity 0.5 %, melting 2 %, testing ₹100 fixed.
const TEST: PurchaseDeductionsSetting = {
  STONE_WEIGHT: { kind: 'PERCENT_OF_VALUE', bps: 100 }, PURITY_ADJUSTMENT: { kind: 'PERCENT_OF_VALUE', bps: 50 },
  MELTING_LOSS: { kind: 'PERCENT_OF_VALUE', bps: 200 }, TESTING_CHARGE: { kind: 'FIXED', paise: '10000' },
};
const NONE: PurchaseDeductionsSetting = {
  STONE_WEIGHT: { kind: 'FIXED', paise: '0' }, PURITY_ADJUSTMENT: { kind: 'PERCENT_OF_VALUE', bps: 0 },
  MELTING_LOSS: { kind: 'FIXED', paise: '0' }, TESTING_CHARGE: { kind: 'FIXED', paise: '0' },
};
const amounts = (f: ReturnType<typeof purchaseFigures>) => f.lines.map((l) => [l.code, l.kind, l.bps, l.amountPaise]);

describe('purchaseFigures — worked examples', () => {
  it('fresh gold 14 g of 916 at ₹7,000 = ₹98,000: deductions 1 % + 0.5 % + 2 % + ₹100 fixed = ₹3,530; net ₹94,470', () => {
    // 98,000 × 1 % = 980.00; × 0.5 % = 490.00; × 2 % = 1,960.00; fixed 100.00 → 3,530.00. 98,000 − 3,530 = 94,470.
    const f = purchaseFigures({ goldValuePaise: 9_800_000n, deductions: TEST, settlementPaise: 0n, shortfall: 'REFUSE' });
    expect(amounts(f)).toEqual([
      ['STONE_WEIGHT', 'PERCENT_OF_VALUE', 100, '98000'], ['PURITY_ADJUSTMENT', 'PERCENT_OF_VALUE', 50, '49000'],
      ['MELTING_LOSS', 'PERCENT_OF_VALUE', 200, '196000'], ['TESTING_CHARGE', 'FIXED', null, '10000'],
    ]);
    expect([f.deductionsPaise, f.netPayablePaise, f.shortfallPaise]).toEqual([353_000n, 9_447_000n, 0n]);
  });

  it('the customer’s loan netted: ₹15,123.45 to close → net ₹94,470 − ₹15,123.45 = ₹79,346.55', () => {
    const f = purchaseFigures({ goldValuePaise: 9_800_000n, deductions: TEST, settlementPaise: 1_512_345n, shortfall: 'REFUSE' });
    expect([f.deductionsPaise, f.netPayablePaise, f.shortfallPaise]).toEqual([353_000n, 7_934_655n, 0n]);
  });

  it('the loan is more than the gold after deductions: REFUSE says so; CUSTOMER_PAYS_DIFFERENCE gives the shortfall', () => {
    // ₹10,000 of gold: 100 + 50 + 200 + 100 = ₹450 deductions → ₹9,550; the loan is ₹10,000 → ₹450 short.
    const input = { goldValuePaise: 1_000_000n, deductions: TEST, settlementPaise: 1_000_000n } as const;
    expect(() => purchaseFigures({ ...input, shortfall: 'REFUSE' })).toThrow(/more than the gold is worth after deductions/);
    const f = purchaseFigures({ ...input, shortfall: 'CUSTOMER_PAYS_DIFFERENCE' });
    expect([f.deductionsPaise, f.netPayablePaise, f.shortfallPaise]).toEqual([45_000n, 0n, 45_000n]);
  });

  it('the loan exactly equal to the gold after deductions: net 0 and no shortfall (nothing to pay out)', () => {
    const f = purchaseFigures({ goldValuePaise: 1_000_000n, deductions: TEST, settlementPaise: 955_000n, shortfall: 'REFUSE' });
    expect([f.netPayablePaise, f.shortfallPaise]).toEqual([0n, 0n]);
  });

  it('“no deductions” is saved on purpose as zero lines: net = value', () => {
    const f = purchaseFigures({ goldValuePaise: 9_800_000n, deductions: NONE, settlementPaise: 0n, shortfall: 'REFUSE' });
    expect([f.deductionsPaise, f.netPayablePaise]).toEqual([0n, 9_800_000n]);
    expect(f.lines.map((l) => l.amountPaise)).toEqual(['0', '0', '0', '0']);
  });

  it('a percentage is rounded half up to the paisa, as every money figure of the gold (valueGold)', () => {
    // 333 paise × 0.5 % = 1.665 → 2 paise; × 1 % = 3.33 → 3 paise.
    const f = purchaseFigures({
      goldValuePaise: 333n, deductions: { ...NONE, STONE_WEIGHT: { kind: 'PERCENT_OF_VALUE', bps: 50 }, MELTING_LOSS: { kind: 'PERCENT_OF_VALUE', bps: 100 } },
      settlementPaise: 0n, shortfall: 'REFUSE',
    });
    expect(f.lines.map((l) => l.amountPaise)).toEqual(['2', '0', '3', '0']);
    expect(f.netPayablePaise).toBe(328n);
  });

  it('deductions that take the whole value are refused (plain words), as is gold worth nothing', () => {
    expect(() => purchaseFigures({ goldValuePaise: 10_000n, deductions: { ...NONE, TESTING_CHARGE: { kind: 'FIXED', paise: '10000' } }, settlementPaise: 0n, shortfall: 'REFUSE' }))
      .toThrow(ValidationError);
    expect(() => purchaseFigures({ goldValuePaise: 0n, deductions: NONE, settlementPaise: 0n, shortfall: 'REFUSE' })).toThrow(ValidationError);
  });
});
