import { describe, expect, it } from 'vitest';
import { DEFAULT_GOLD_LOAN_CHAIN } from '@mmgc/domain';
import { chainPaths, humanStep } from './chain-preview';

describe('chain preview', () => {
  it('shows the steps an amount up to and above the OH limit goes through', () => {
    const p = chainPaths(DEFAULT_GOLD_LOAN_CHAIN, { ohMaxPaise: '20000000' });
    expect(p.atOrBelow).toEqual(['APPRAISER_CHECK', 'OH_APPROVAL', 'PAYOUT_PREPARE', 'PAYOUT_CHECK']);
    expect(p.above).toEqual(['APPRAISER_CHECK', 'MD_APPROVAL', 'PAYOUT_PREPARE', 'PAYOUT_CHECK']);
    expect(p.limitPaise).toBe('20000000');
  });
  it('a chain without conditions has one path', () => {
    const chain = { schemaVersion: 1 as const, steps: DEFAULT_GOLD_LOAN_CHAIN.steps.filter((s) => !s.when) };
    const p = chainPaths(chain, { ohMaxPaise: '1' });
    expect(p.atOrBelow).toEqual(p.above);
  });
  it('humanStep reads a code as words', () => {
    expect(humanStep('APPRAISER_CHECK')).toBe('Appraiser check');
    expect(humanStep('OH_APPROVAL')).toBe('OH approval');
  });
});
