import { describe, expect, it } from 'vitest';
import type { AppraisalEligibilitySnapshot, AppraisalValuationSnapshot, GoldLoanRequestData } from '@mmgc/domain';
import { goldLoanApprovalFigures } from './approval-summary';

// Final review I3 (PDF §7.1 "a one-screen summary"): the approver sees which scheme, its rate, the gold and the LTV at
// the amount asked for, without leaving the Approvals panel.
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const RATE = '33333333-3333-4333-8333-333333333333';
const valuation: AppraisalValuationSnapshot = {
  rateDate: '2026-11-27',
  byPurity: [{ purityPpt: 916, netMg: 19_950, goldRateId: RATE, ratePaisePerGram: '720000', valuePaise: '14364000' }],
  totalNetMg: 19_950,
  metalValuePaise: '14364000',
};
const offer = (schemeId: string, code: string, over: Partial<AppraisalEligibilitySnapshot['schemes'][number]> = {}) => ({
  schemeId, schemeVersion: 2, code, name: `Scheme ${code}`, eligible: true, reasons: [], eligiblePaise: '10000000', ltvBps: 6962, maxLtvBps: 7500,
  rateBps: 150, interestBasis: 'MONTHLY_RATE' as const, ...over,
});
const eligibility = (bestFit: string | null): AppraisalEligibilitySnapshot => ({
  schemes: [offer(A, 'GOLD-A'), offer(B, 'GOLD-B', { rateBps: 1800, interestBasis: 'ANNUAL_RATE', maxLtvBps: 8000 })],
  bestFitRule: bestFit ? 'HIGHEST_ELIGIBLE_AMOUNT' : null,
  bestFit: bestFit ? { schemeId: bestFit, schemeVersion: 2, reason: { code: 'HIGHEST_ELIGIBLE_AMOUNT', params: { amount: '₹1,00,000' } } } : null,
});
const data = (schemeId: string, amountPaise = '6000000'): GoldLoanRequestData => ({
  appraisalId: '44444444-4444-4444-8444-444444444444', concernId: '55555555-5555-4555-8555-555555555555', schemeId, schemeVersion: 2,
  schemeChoiceReason: null, amountPaise, eligiblePaise: '10000000', checklist: [],
});

describe('goldLoanApprovalFigures', () => {
  it('the chosen scheme (code, name, rate, max LTV), the gold, its value and the LTV at the amount', () => {
    expect(goldLoanApprovalFigures(data(A), valuation, eligibility(A))).toEqual({
      scheme: { code: 'GOLD-A', name: 'Scheme GOLD-A', version: 2, rateBps: 150, interestBasis: 'MONTHLY_RATE', maxLtvBps: 7500 },
      recommended: 'YES',
      netMg: 19_950,
      metalValuePaise: '14364000',
      rateDate: '2026-11-27',
      // ₹60,000 ÷ ₹1,43,640 = 41.77%
      ltvBps: 4177,
    });
  });
  it('marks a scheme other than the recommended one; says when there was no recommendation', () => {
    expect(goldLoanApprovalFigures(data(B), valuation, eligibility(A))).toMatchObject({ recommended: 'NO', scheme: { code: 'GOLD-B', rateBps: 1800, interestBasis: 'ANNUAL_RATE' } });
    expect(goldLoanApprovalFigures(data(B), valuation, eligibility(null))).toMatchObject({ recommended: 'NONE' });
  });
  it('missing or unreadable snapshots leave those figures out rather than guessing', () => {
    expect(goldLoanApprovalFigures(data(A), null, null)).toEqual({ scheme: null, recommended: 'NONE', netMg: null, metalValuePaise: null, rateDate: null, ltvBps: null });
    expect(goldLoanApprovalFigures(data(A), { ...valuation, metalValuePaise: '0' }, eligibility(A))).toMatchObject({ ltvBps: null });
    expect(goldLoanApprovalFigures(data('66666666-6666-4666-8666-666666666666'), valuation, eligibility(A))).toMatchObject({ scheme: null, recommended: 'NO' });
  });
});
