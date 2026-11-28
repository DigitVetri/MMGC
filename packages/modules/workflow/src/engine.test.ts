import { describe, expect, it } from 'vitest';
import { DEFAULT_GOLD_LOAN_CHAIN, type ChainDefinition } from '@mmgc/domain';
import { escalationTarget, nextApplicableStep, slaDueAt, stepApplies, stepLabel, stepPendingKey } from './engine';

const limits = { 'approval.limits.ohMaxPaise': 20_000_000n };

describe('stepApplies', () => {
  const oh = DEFAULT_GOLD_LOAN_CHAIN.steps[1]!;
  const md = DEFAULT_GOLD_LOAN_CHAIN.steps[2]!;
  it('LTE / GT compare the amount with the limit (equal goes to the OH)', () => {
    expect(stepApplies(oh, { amountPaise: 20_000_000n, limits })).toBe(true);
    expect(stepApplies(md, { amountPaise: 20_000_000n, limits })).toBe(false);
    expect(stepApplies(oh, { amountPaise: 20_000_001n, limits })).toBe(false);
    expect(stepApplies(md, { amountPaise: 20_000_001n, limits })).toBe(true);
  });
  it('a step without a condition always applies', () => {
    expect(stepApplies(DEFAULT_GOLD_LOAN_CHAIN.steps[0]!, { amountPaise: null, limits: {} })).toBe(true);
  });
  it('refuses a condition it cannot evaluate (no amount, or the limit was not read)', () => {
    expect(() => stepApplies(oh, { amountPaise: null, limits })).toThrow(/amount/);
    expect(() => stepApplies(oh, { amountPaise: 1n, limits: {} })).toThrow(/limit/);
  });
});

describe('nextApplicableStep', () => {
  it('walks from an index, collecting the skipped steps', () => {
    const small = nextApplicableStep(DEFAULT_GOLD_LOAN_CHAIN, 1, { amountPaise: 1_000n, limits });
    expect(small.step?.code).toBe('OH_APPROVAL');
    expect(small.skipped).toEqual([]);
    const big = nextApplicableStep(DEFAULT_GOLD_LOAN_CHAIN, 1, { amountPaise: 30_000_000n, limits });
    expect(big.step?.code).toBe('MD_APPROVAL');
    expect(big.skipped.map((s) => s.code)).toEqual(['OH_APPROVAL']);
    const afterOh = nextApplicableStep(DEFAULT_GOLD_LOAN_CHAIN, 2, { amountPaise: 1_000n, limits });
    expect(afterOh.step?.code).toBe('PAYOUT_PREPARE');
    expect(afterOh.skipped.map((s) => s.code)).toEqual(['MD_APPROVAL']);
  });
  it('returns null past the last step', () => {
    expect(nextApplicableStep(DEFAULT_GOLD_LOAN_CHAIN, 5, { amountPaise: 1n, limits }).step).toBeNull();
    const onlyConditional: ChainDefinition = { schemaVersion: 1, steps: [DEFAULT_GOLD_LOAN_CHAIN.steps[2]!] };
    const r = nextApplicableStep(onlyConditional, 0, { amountPaise: 1n, limits });
    expect(r.step).toBeNull();
    expect(r.skipped).toHaveLength(1);
  });
});

describe('SLA and escalation', () => {
  it('slaDueAt adds whole hours', () => {
    expect(slaDueAt(new Date('2026-11-28T10:00:00Z'), 4).toISOString()).toBe('2026-11-28T14:00:00.000Z');
  });
  const due = new Date('2026-11-28T10:00:00Z');
  const th = { personAfterHours: 0, departmentHeadAfterHours: 2, ohAfterHours: 4 };
  const at = (h: number) => new Date(due.getTime() + h * 3_600_000);
  it('levels follow the hours after the deadline', () => {
    expect(escalationTarget(due, at(-0.01), th)).toBe(0);
    expect(escalationTarget(due, at(0), th)).toBe(1);
    expect(escalationTarget(due, at(1.99), th)).toBe(1);
    expect(escalationTarget(due, at(2), th)).toBe(2);
    expect(escalationTarget(due, at(4), th)).toBe(3);
    expect(escalationTarget(due, at(400), th)).toBe(3);
  });
  it('equal thresholds jump straight to the higher level', () => {
    expect(escalationTarget(due, at(1), { personAfterHours: 1, departmentHeadAfterHours: 1, ohAfterHours: 1 })).toBe(3);
  });
});

describe('labels and keys', () => {
  it('stepLabel reads a step code as words', () => {
    expect(stepLabel('APPRAISER_CHECK')).toBe('Appraiser check');
    expect(stepLabel('MD_APPROVAL')).toBe('MD approval');
    expect(stepLabel('OH_APPROVAL')).toBe('OH approval');
  });
  it('the My-actions key is the contract one', () => {
    expect(stepPendingKey('r1', 2, 'OH_APPROVAL')).toBe('workflow.step:r1:2:OH_APPROVAL');
  });
});
