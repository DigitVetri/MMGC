// Track F: the pure condition evaluators (PDF §12.1). Every condition is tested just below / at / above its MD-set
// threshold; missing data never passes (fail closed); the evidence lists every condition with its threshold and the value
// seen. Thresholds here are TEST values, not MMGC rules (MMGC starts with no policies, F-1).
import { describe, expect, it } from 'vitest';
import { policyEvidenceSchema, type PolicyConditions } from '@mmgc/domain';
import { evaluatePolicyConditions, type PolicyFacts } from './policy-conditions';

const meta = { policyCode: 'SMALL_TOPUP', policyVersion: 3, evaluatedAt: new Date('2026-12-02T04:30:00Z') };

const TOP_UP: PolicyConditions = { type: 'TOP_UP', requireKycVerified: true, noOverdueMonths: 6, maxLtvAfterBps: 7000, maxAmountPaise: '5000000' };
const RENEWAL: PolicyConditions = { type: 'RENEWAL', cleanHistoryMonths: 6, maxLtvBps: 7000 };
const REPEAT: PolicyConditions = { type: 'REPEAT_CUSTOMER_GOLD_LOAN', minClosedLoans: 2, maxAmountPaise: '10000000', maxLtvBps: 7000 };

/** A loan with six clean months of history (window from 2 Jun 2026; the loan began on 1 Mar 2026). */
const clean = { loanId: 'L1', windowFrom: '2026-06-02', historyFrom: '2026-03-01', overdueCount: 0, unreadable: null } as const;

const facts = (over: Partial<PolicyFacts> = {}): PolicyFacts => ({
  amountPaise: 4_999_999n, ltvBps: 6999, kycVerified: true, overdueInWindow: false, closedLoans: 0, repayment: clean, sameGold: true, ...over,
});

const byCondition = (e: { checks: { condition: string; passed: boolean }[] }) => Object.fromEntries(e.checks.map((c) => [c.condition, c.passed]));

describe('TOP_UP (KYC verified, no overdue in N months, LTV after below X %, amount below ₹Y)', () => {
  it('approves when every condition holds, with complete evidence (policy, version, each threshold and value seen)', () => {
    const r = evaluatePolicyConditions(TOP_UP, facts(), meta);
    expect(r.matches).toBe(true);
    expect(policyEvidenceSchema.parse(r.evidence)).toEqual(r.evidence);
    expect(r.evidence).toEqual({
      policyCode: 'SMALL_TOPUP', policyVersion: 3, type: 'TOP_UP', evaluatedAt: '2026-12-02T04:30:00.000Z',
      checks: [
        { condition: 'KYC_VERIFIED', threshold: true, actual: true, passed: true },
        { condition: 'LOAN_HISTORY_READABLE', threshold: true, actual: true, passed: true },
        { condition: 'HISTORY_COVERS_WINDOW', threshold: '2026-06-02', actual: '2026-03-01', passed: true },
        { condition: 'NO_OVERDUE_MONTHS', threshold: 6, actual: 0, passed: true },
        { condition: 'LTV_BELOW_BPS', threshold: 7000, actual: 6999, passed: true },
        { condition: 'AMOUNT_BELOW_PAISE', threshold: '5000000', actual: '4999999', passed: true },
      ],
    });
  });
  it('amount: ₹49,999.99 passes; exactly ₹50,000 and ₹50,000.01 do not ("below")', () => {
    expect(evaluatePolicyConditions(TOP_UP, facts({ amountPaise: 4_999_999n }), meta).matches).toBe(true);
    expect(evaluatePolicyConditions(TOP_UP, facts({ amountPaise: 5_000_000n }), meta).matches).toBe(false);
    const above = evaluatePolicyConditions(TOP_UP, facts({ amountPaise: 5_000_001n }), meta);
    expect(above.matches).toBe(false);
    expect(byCondition(above.evidence)).toMatchObject({ AMOUNT_BELOW_PAISE: false, LTV_BELOW_BPS: true });
  });
  it('LTV: 69.99 % passes; exactly 70.00 % and 70.01 % do not; an unknown LTV never passes', () => {
    expect(evaluatePolicyConditions(TOP_UP, facts({ ltvBps: 6999 }), meta).matches).toBe(true);
    expect(evaluatePolicyConditions(TOP_UP, facts({ ltvBps: 7000 }), meta).matches).toBe(false);
    expect(evaluatePolicyConditions(TOP_UP, facts({ ltvBps: 7001 }), meta).matches).toBe(false);
    const unknown = evaluatePolicyConditions(TOP_UP, facts({ ltvBps: null }), meta);
    expect(unknown.matches).toBe(false);
    expect(unknown.evidence.checks.find((c) => c.condition === 'LTV_BELOW_BPS')).toEqual({ condition: 'LTV_BELOW_BPS', threshold: 7000, actual: null, passed: false });
  });
  it('KYC not verified fails', () => {
    const r = evaluatePolicyConditions(TOP_UP, facts({ kycVerified: false }), meta);
    expect(r.matches).toBe(false);
    expect(byCondition(r.evidence).KYC_VERIFIED).toBe(false);
  });
  it('one overdue in the window fails (the count is the evidence)', () => {
    const r = evaluatePolicyConditions(TOP_UP, facts({ overdueInWindow: true, repayment: { ...clean, overdueCount: 1 } }), meta);
    expect(r.matches).toBe(false);
    expect(r.evidence.checks.find((c) => c.condition === 'NO_OVERDUE_MONTHS')).toEqual({ condition: 'NO_OVERDUE_MONTHS', threshold: 6, actual: 1, passed: false });
  });
  it('history: starting on the window\'s first day passes; one day later does not (a younger loan is not proven clean — F-6)', () => {
    expect(evaluatePolicyConditions(TOP_UP, facts({ repayment: { ...clean, historyFrom: '2026-06-02' } }), meta).matches).toBe(true);
    const young = evaluatePolicyConditions(TOP_UP, facts({ repayment: { ...clean, historyFrom: '2026-06-03' } }), meta);
    expect(young.matches).toBe(false);
    expect(byCondition(young.evidence)).toMatchObject({ HISTORY_COVERS_WINDOW: false, NO_OVERDUE_MONTHS: true });
  });
  it('a loan whose dues cannot be worked out (scheme rule missing, AM-15) fails closed and the evidence says why', () => {
    const r = evaluatePolicyConditions(TOP_UP, facts({
      overdueInWindow: null, repayment: { loanId: 'L1', windowFrom: null, historyFrom: null, overdueCount: null, unreadable: 'SCHEME_RULE_MISSING' },
    }), meta);
    expect(r.matches).toBe(false);
    expect(r.evidence.checks.slice(1, 4)).toEqual([
      { condition: 'LOAN_HISTORY_READABLE', threshold: true, actual: 'SCHEME_RULE_MISSING', passed: false },
      { condition: 'HISTORY_COVERS_WINDOW', threshold: 6, actual: null, passed: false },
      { condition: 'NO_OVERDUE_MONTHS', threshold: 6, actual: null, passed: false },
    ]);
  });
  it('no repayment facts at all (missing data) never passes', () => {
    expect(evaluatePolicyConditions(TOP_UP, facts({ repayment: null, overdueInWindow: null }), meta).matches).toBe(false);
    expect(evaluatePolicyConditions(TOP_UP, facts({ repayment: undefined, overdueInWindow: false }), meta).matches).toBe(false);
  });
  it('overdueInWindow and the repayment facts must agree (a contradiction fails closed)', () => {
    expect(evaluatePolicyConditions(TOP_UP, facts({ overdueInWindow: true }), meta).matches).toBe(false);
    expect(evaluatePolicyConditions(TOP_UP, facts({ overdueInWindow: null }), meta).matches).toBe(false);
  });
});

describe('RENEWAL (same gold, clean repayment history over N months, LTV below X %)', () => {
  it('approves with the evidence of each condition', () => {
    const r = evaluatePolicyConditions(RENEWAL, facts({ amountPaise: 99_000_000n }), { ...meta, policyCode: 'CLEAN_RENEWAL' });
    expect(r.matches).toBe(true);
    expect(r.evidence.type).toBe('RENEWAL');
    expect(r.evidence.checks.map((c) => c.condition)).toEqual(['SAME_GOLD', 'LOAN_HISTORY_READABLE', 'HISTORY_COVERS_WINDOW', 'CLEAN_HISTORY_MONTHS', 'LTV_BELOW_BPS']);
  });
  it('LTV boundary 69.99 / 70.00 / 70.01 %; other gold or unknown gold fails', () => {
    expect(evaluatePolicyConditions(RENEWAL, facts({ ltvBps: 6999 }), meta).matches).toBe(true);
    expect(evaluatePolicyConditions(RENEWAL, facts({ ltvBps: 7000 }), meta).matches).toBe(false);
    expect(evaluatePolicyConditions(RENEWAL, facts({ ltvBps: 7001 }), meta).matches).toBe(false);
    expect(evaluatePolicyConditions(RENEWAL, facts({ sameGold: false }), meta).matches).toBe(false);
    expect(evaluatePolicyConditions(RENEWAL, facts({ sameGold: null }), meta).matches).toBe(false);
    expect(evaluatePolicyConditions(RENEWAL, facts({ sameGold: undefined }), meta).matches).toBe(false);
  });
  it('an overdue in the window fails', () => {
    expect(evaluatePolicyConditions(RENEWAL, facts({ overdueInWindow: true, repayment: { ...clean, overdueCount: 2 } }), meta).matches).toBe(false);
  });
});

describe('REPEAT_CUSTOMER_GOLD_LOAN (at least N closed loans, amount below ₹Y, LTV below X %)', () => {
  it('closed loans: 1 fails, 2 (= N) and 3 pass', () => {
    expect(evaluatePolicyConditions(REPEAT, facts({ closedLoans: 1 }), meta).matches).toBe(false);
    expect(evaluatePolicyConditions(REPEAT, facts({ closedLoans: 2 }), meta).matches).toBe(true);
    expect(evaluatePolicyConditions(REPEAT, facts({ closedLoans: 3 }), meta).matches).toBe(true);
  });
  it('amount and LTV are strictly below; repayment history is not one of its conditions', () => {
    const base = { closedLoans: 2, repayment: null, overdueInWindow: null } as const;
    expect(evaluatePolicyConditions(REPEAT, facts({ ...base, amountPaise: 9_999_999n }), meta).matches).toBe(true);
    expect(evaluatePolicyConditions(REPEAT, facts({ ...base, amountPaise: 10_000_000n }), meta).matches).toBe(false);
    expect(evaluatePolicyConditions(REPEAT, facts({ ...base, ltvBps: 7000 }), meta).matches).toBe(false);
    expect(evaluatePolicyConditions(REPEAT, facts({ ...base, ltvBps: null }), meta).matches).toBe(false);
    const r = evaluatePolicyConditions(REPEAT, facts({ ...base }), meta);
    expect(r.evidence.checks).toEqual([
      { condition: 'MIN_CLOSED_LOANS', threshold: 2, actual: 2, passed: true },
      { condition: 'AMOUNT_BELOW_PAISE', threshold: '10000000', actual: '4999999', passed: true },
      { condition: 'LTV_BELOW_BPS', threshold: 7000, actual: 6999, passed: true },
    ]);
  });
});

describe('INTEREST_UPI_POSTING', () => {
  it('never matches before the payment gateway (Stage 11)', () => {
    const r = evaluatePolicyConditions({ type: 'INTEREST_UPI_POSTING' }, facts(), meta);
    expect(r.matches).toBe(false);
    expect(r.evidence.checks).toEqual([{ condition: 'PAYMENT_GATEWAY', threshold: true, actual: false, passed: false }]);
  });
});
