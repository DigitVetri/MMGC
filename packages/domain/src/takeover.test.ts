// Stage 5 contracts: the pure takeover rules with hand-computed examples (arithmetic in the comments), the status graphs
// and the settings shapes. The DB repeats the graphs (0031 takeover_status_move_allowed / takeover_fundings_guard).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STAGE5_CHAINS, TAKEOVER_FUNDING_STATUS_GRAPH, TAKEOVER_STATUSES, TAKEOVER_STATUS_GRAPH, ageGroup, approverTier, canMove, collectionToleranceMg,
  escalationLevelDue, formatTakeoverRef, fundingChargeSplit, fundingLateLevel, gapDaysInterest, moneyAtRiskAmount, notImplemented5, overpayAllowed,
  takeoverEstimate, takeoverFee, takeoverPaymentModesSettingSchema,
} from './takeover';

const rate = (purity: number, ratePaisePerGram: bigint) => ({ id: `r${purity}`, purity, rateDate: '2026-12-03', ratePaisePerGram });
const H = 3_600_000;
const t0 = new Date('2026-12-03T00:00:00Z');
const at = (hours: number) => new Date(t0.getTime() + hours * H);

describe('takeoverEstimate (SL 5#9) — one valuation (3a valueGold)', () => {
  const lines = [
    { grossMg: 20_000, closingPaise: 6_000_000n, lenderChargesPaise: 50_000n, bufferPaise: 0n },
    { grossMg: 10_000, closingPaise: 3_000_000n, lenderChargesPaise: 0n, bufferPaise: 100_000n },
  ];
  it('PURITY_916: 30 g × 95 % = 28.500 g; stones 5 % of 28.500 g = 1.425 g → 27.075 g at ₹6,500/g', () => {
    const e = takeoverEstimate(lines, [rate(916, 650_000n), rate(750, 530_000n)], {
      countPercentBps: 9_500, stoneDeductionBps: 500, purityBasis: 'PURITY_916', minCoverBps: 10_000,
    });
    // counted gross = floor(30 000 × 9 500 / 10 000) = 28 500 mg; stones = 28 500 × 500 / 10 000 = 1 425 mg; net = 27 075 mg
    expect(e).toMatchObject({ receiptGrossMg: 30_000, countedGrossMg: 28_500, countedNetMg: 27_075, purityPpt: 916 });
    // value = 27 075 mg × 650 000 paise/g ÷ 1 000 = 17 598 750 paise (₹1,75,987.50)
    expect(e.valuation.metalValuePaise).toBe(17_598_750n);
    // payment = 60 000.00 + 500.00 + 30 000.00 + 1 000.00 = ₹91,500.00 = 9 150 000 paise
    expect(e.paymentPaise).toBe(9_150_000n);
    // cover = floor(17 598 750 × 10 000 / 9 150 000) = 19 233 bps (192.33 %) ≥ 100 %
    expect(e.coverBps).toBe(19_233);
    expect(e.covers).toBe(true);
  });
  it('LOWEST_ON_RATE_LIST values at the lowest purity on the day\'s list (750 here); cover below the minimum is reported', () => {
    const e = takeoverEstimate(lines, [rate(916, 650_000n), rate(750, 530_000n)], {
      countPercentBps: 9_500, stoneDeductionBps: 500, purityBasis: 'LOWEST_ON_RATE_LIST', minCoverBps: 20_000,
    });
    // 27 075 mg × 530 000 ÷ 1 000 = 14 349 750 paise; cover = floor(14 349 750 × 10 000 / 9 150 000) = 15 682 bps < 20 000
    expect(e.purityPpt).toBe(750);
    expect(e.valuation.metalValuePaise).toBe(14_349_750n);
    expect(e.coverBps).toBe(15_682);
    expect(e.covers).toBe(false);
  });
});

describe('moneyAtRiskAmount', () => {
  it('Σ closing + charges + buffer: (60 000 + 500) + (30 000 + 1 000) = ₹91,500', () => {
    expect(moneyAtRiskAmount([
      { closingPaise: 6_000_000n, lenderChargesPaise: 50_000n, bufferPaise: 0n }, { closingPaise: 3_000_000n, lenderChargesPaise: 0n, bufferPaise: 100_000n },
    ])).toBe(9_150_000n);
  });
});

describe('ageGroup (DV 5.113: 6 / 24 / 72 h)', () => {
  it.each([[0, 0], [5.99, 0], [6, 1], [23.99, 1], [24, 2], [71.99, 2], [72, 3], [500, 3]])('%s h → group %s', (h, g) => {
    expect(ageGroup(t0, at(h), [6, 24, 72])).toBe(g);
  });
});

describe('escalationLevelDue (ladder 4 / 8 / 24 / 48 h; MDs repeat every 6 h)', () => {
  const ladder = { ownerAfterHours: 4, departmentHeadAfterHours: 8, ohAfterHours: 24, mdsAfterHours: 48 };
  it('each level once, in order', () => {
    expect(escalationLevelDue(t0, at(3.9), ladder, 0, null, 6)).toBeNull();
    expect(escalationLevelDue(t0, at(4), ladder, 0, null, 6)).toEqual({ level: 1, repeat: false });
    expect(escalationLevelDue(t0, at(5), ladder, 1, at(4), 6)).toBeNull();
    expect(escalationLevelDue(t0, at(8), ladder, 1, at(4), 6)).toEqual({ level: 2, repeat: false });
  });
  it('a watch that missed hours raises only the highest level due (no flood)', () => {
    expect(escalationLevelDue(t0, at(30), ladder, 0, null, 6)).toEqual({ level: 3, repeat: false });
  });
  it('at the MD level: a repeat 6 h after the last one (48 → 54), not before', () => {
    expect(escalationLevelDue(t0, at(53.9), ladder, 4, at(48), 6)).toBeNull();
    expect(escalationLevelDue(t0, at(54), ladder, 4, at(48), 6)).toEqual({ level: 4, repeat: true });
  });
});

describe('overpayAllowed (SL 5#14 — the lower of ₹ and %)', () => {
  // approved ₹1,00,000 = 10 000 000 paise; 1 % = 100 000 paise (₹1,000); ₹500 cap = 50 000 paise → allowance ₹500
  const tol = { maxPaise: '50000', maxBps: 100 };
  it('₹500 more → allowed; ₹500.01 more → back to the approver', () => {
    expect(overpayAllowed(10_000_000n, 10_050_000n, tol)).toEqual({ allowed: true, excessPaise: 50_000n, allowancePaise: 50_000n });
    expect(overpayAllowed(10_000_000n, 10_050_001n, tol).allowed).toBe(false);
  });
  it('the % is lower on a small loan: ₹10,000 × 1 % = ₹100 < ₹500', () => {
    expect(overpayAllowed(1_000_000n, 1_010_001n, tol)).toMatchObject({ allowed: false, allowancePaise: 10_000n });
  });
  it('a lower figure is always fine', () => expect(overpayAllowed(10_000_000n, 9_000_000n, tol).allowed).toBe(true));
});

describe('gapDaysInterest (SL 5#12) — paid 1 Dec, booked 11 Dec (10 days), ₹1,00,000', () => {
  it('LOAN_DATED_FROM_PAYMENT_DAY: no separate charge; the loan runs from 1 Dec', () => {
    expect(gapDaysInterest(10_000_000n, '2026-12-01', '2026-12-11', { kind: 'LOAN_DATED_FROM_PAYMENT_DAY' }))
      .toEqual({ interestPaise: 0n, days: 10, disbursalDate: '2026-12-01' });
  });
  it('NONE: nothing; the loan runs from booking', () => {
    expect(gapDaysInterest(10_000_000n, '2026-12-01', '2026-12-11', { kind: 'NONE' })).toEqual({ interestPaise: 0n, days: 10, disbursalDate: '2026-12-11' });
  });
  it('SEPARATE_MONTHLY_RATE 2 %: 10 000 000 × 200 × 10 ÷ (10 000 × 30) = 66 666.67 → 66 667 paise (₹666.67)', () => {
    expect(gapDaysInterest(10_000_000n, '2026-12-01', '2026-12-11', { kind: 'SEPARATE_MONTHLY_RATE', bpsPerMonth: 200 }).interestPaise).toBe(66_667n);
  });
});

describe('takeoverFee (SL 5#11)', () => {
  it('PERCENT 0.5 % of ₹1,00,000 = ₹500, GST 18 % = ₹90', () => {
    expect(takeoverFee(10_000_000n, { fee: { kind: 'PERCENT', bps: 50, minimumPaise: '20000' }, gstBps: 1_800 })).toEqual({ feePaise: 50_000n, gstPaise: 9_000n });
  });
  it('PERCENT below the minimum takes the minimum: 0.5 % of ₹10,000 = ₹50 < ₹200', () => {
    expect(takeoverFee(1_000_000n, { fee: { kind: 'PERCENT', bps: 50, minimumPaise: '20000' }, gstBps: 0 }).feePaise).toBe(20_000n);
  });
  it('FIXED ₹750 with GST 18 % = ₹135; NONE = 0', () => {
    expect(takeoverFee(1n, { fee: { kind: 'FIXED', paise: '75000' }, gstBps: 1_800 })).toEqual({ feePaise: 75_000n, gstPaise: 13_500n });
    expect(takeoverFee(1n, { fee: { kind: 'NONE' }, gstBps: 1_800 })).toEqual({ feePaise: 0n, gstPaise: 0n });
  });
});

describe('fundingChargeSplit (SL 5#26 × PO payer)', () => {
  const pct = { charge: { kind: 'PERCENT' as const, bps: 100 }, gstBps: 1_800 };
  it('CUSTOMER pays 1 % of ₹2,00,000 = ₹2,000 + GST ₹360 = ₹2,360', () => {
    expect(fundingChargeSplit(20_000_000n, 10, pct, { kind: 'CUSTOMER' }))
      .toEqual({ chargePaise: 200_000n, gstPaise: 36_000n, customerPaise: 236_000n, newLenderPaise: 0n });
  });
  it('SHARED 40 %: customer 236 000 × 0.4 = 94 400; new lender 141 600', () => {
    expect(fundingChargeSplit(20_000_000n, 10, pct, { kind: 'SHARED', customerShareBps: 4_000 })).toMatchObject({ customerPaise: 94_400n, newLenderPaise: 141_600n });
  });
  it('NEW_LENDER pays all; NONE → no charge at all', () => {
    expect(fundingChargeSplit(20_000_000n, 10, pct, { kind: 'NEW_LENDER' })).toMatchObject({ customerPaise: 0n, newLenderPaise: 236_000n });
    expect(fundingChargeSplit(20_000_000n, 10, pct, { kind: 'NONE' })).toEqual({ chargePaise: 0n, gstPaise: 0n, customerPaise: 0n, newLenderPaise: 0n });
  });
  it('MONTHLY_INTEREST 1.5 %: 31 days = 2 started months → 20 000 000 × 150 × 2 ÷ 10 000 = 600 000 paise', () => {
    expect(fundingChargeSplit(20_000_000n, 31, { charge: { kind: 'MONTHLY_INTEREST', bpsPerMonth: 150 }, gstBps: 0 }, { kind: 'CUSTOMER' }).chargePaise).toBe(600_000n);
  });
  it('FIXED ₹1,000, GST 0 → ₹1,000', () => {
    expect(fundingChargeSplit(1n, 1, { charge: { kind: 'FIXED', paise: '100000' }, gstBps: 0 }, { kind: 'CUSTOMER' }).customerPaise).toBe(100_000n);
  });
});

describe('fundingLateLevel (DV 5.159–5.161: OH 4 h, MDs 24 h, repeat 6 h)', () => {
  const alerts = { ohAfterHoursLate: 4, mdsAfterHoursLate: 24, repeatEveryHours: 6 };
  it('not late → null; 4 h → OH; 24 h → MDs; repeats every 6 h', () => {
    expect(fundingLateLevel(t0, at(3.9), alerts, 0, null)).toBeNull();
    expect(fundingLateLevel(t0, at(4), alerts, 0, null)).toEqual({ level: 1, repeat: false });
    expect(fundingLateLevel(t0, at(24), alerts, 1, at(4))).toEqual({ level: 2, repeat: false });
    expect(fundingLateLevel(t0, at(29.9), alerts, 2, at(24))).toBeNull();
    expect(fundingLateLevel(t0, at(30), alerts, 2, at(24))).toEqual({ level: 2, repeat: true });
  });
});

describe('collectionToleranceMg (SL 5#18 — the lower of mg and %)', () => {
  it('25 g receipt: 2 % = 500 mg vs 1 000 mg → 500; 100 g: 2 % = 2 000 mg vs 1 000 mg → 1 000', () => {
    expect(collectionToleranceMg(25_000, { mg: 1_000, bps: 200 })).toBe(500);
    expect(collectionToleranceMg(100_000, { mg: 1_000, bps: 200 })).toBe(1_000);
  });
  it('% rounds down (never more generous): 2 % of 12 345 mg = 246.9 → 246', () => expect(collectionToleranceMg(12_345, { mg: 1_000, bps: 200 })).toBe(246));
});

describe('approverTier (SL 5#3)', () => {
  const l = { ohMaxPaise: '20000000', oneMdMaxPaise: '100000000' };
  it('≤ ₹2,00,000 OH; ≤ ₹10,00,000 one MD; above both MDs', () => {
    expect(approverTier(20_000_000n, l)).toBe('OH');
    expect(approverTier(20_000_001n, l)).toBe('ONE_MD');
    expect(approverTier(100_000_001n, l)).toBe('BOTH_MDS');
  });
});

describe('status graphs', () => {
  it('a takeover never goes back once paid, and a loss never closes it directly from OPEN cases', () => {
    expect(canMove('PAID', 'APPROVED')).toBe(false);
    expect(canMove('CLOSED', 'IN_RECOVERY')).toBe(false);
    expect(canMove('SUBMITTED', 'DRAFT')).toBe(true);
    expect(canMove('APPROVED', 'CANCELLED')).toBe(true);
    expect(canMove('PAID', 'CANCELLED')).toBe(false);
    for (const s of TAKEOVER_STATUSES) expect(TAKEOVER_STATUS_GRAPH[s], s).not.toContain(s);
  });
  it('the DB function lists exactly the domain graph (0031)', () => {
    const sql = readFileSync(new URL('../../db/drizzle/0031_stage5_guards.sql', import.meta.url), 'utf8');
    const body = sql.slice(sql.indexOf('CREATE FUNCTION takeover_status_move_allowed'), sql.indexOf('CREATE FUNCTION takeovers_guard'));
    const inDb = [...body.matchAll(/'([A-Z_]+>[A-Z_]+)'/g)].map((m) => m[1]).sort();
    const inDomain = Object.entries(TAKEOVER_STATUS_GRAPH).flatMap(([f, ts]) => ts.map((x) => `${f}>${x}`)).sort();
    expect(inDb).toEqual(inDomain);
    const fBody = sql.slice(sql.indexOf('CREATE FUNCTION takeover_fundings_guard'), sql.indexOf('CREATE TRIGGER takeover_fundings_guard'));
    const fDb = [...fBody.matchAll(/'([A-Z_]+>[A-Z_]+)'/g)].map((m) => m[1]).sort();
    expect(fDb).toEqual(Object.entries(TAKEOVER_FUNDING_STATUS_GRAPH).flatMap(([f, ts]) => ts.map((x) => `${f}>${x}`)).sort());
  });
  it('the seeded chains (0031) equal DEFAULT_STAGE5_CHAINS', () => {
    const sql = readFileSync(new URL('../../db/drizzle/0031_stage5_guards.sql', import.meta.url), 'utf8');
    for (const [type, chain] of Object.entries(DEFAULT_STAGE5_CHAINS)) {
      const m = new RegExp(`\\('${type}', 1, '([^']+)'::jsonb`).exec(sql);
      expect(m, type).not.toBeNull();
      expect(JSON.parse(m![1]!), type).toEqual(chain);
    }
  });
});

describe('misc', () => {
  it('refs, stubs and payment modes', () => {
    expect(formatTakeoverRef(1)).toBe('TKO000001');
    expect(() => notImplemented5('b', 'x')).toThrow('not implemented: s5-b (x)');
    expect(takeoverPaymentModesSettingSchema.safeParse({ modes: ['BANK', 'CHEQUE'], cashMaxPaise: null }).success).toBe(false);
  });
});
