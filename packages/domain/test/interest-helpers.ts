// Test helpers for the interest engine tests — outside src, so never part of the package's runtime code.
import { expect } from 'vitest';
import type { Accrual } from '../src/interest';
import type { LoanEventLike } from '../src/loan-balance';
import { schemeConfigV2Schema, type SchemeConfigV2, type SchemeConfigV2Input } from '../src/scheme-v2';

/** A plain monthly scheme with no penal, no minimum days, one due date a year, rounding per line to the paisa. */
export function cfg(over: Partial<SchemeConfigV2Input> = {}): SchemeConfigV2 {
  return schemeConfigV2Schema.parse({
    schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 300, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30', annualToDaily: null, minimumDays: 0,
    graceDays: 0, penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null, partMonthAsFull: null, monthCounting: null,
    interestDueCycle: { kind: 'DAYS', days: 365 }, roundingMode: 'PAISA', roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_BREAKDOWN_LINE',
    allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'], loanPerGramPaise: { '916': '500000' }, maxLtvBps: 7500,
    tenure: { unit: 'DAYS', count: 365 }, minAmountPaise: null, maxAmountPaise: null, emiMethod: null, ...over,
  });
}
export const stored = (config: SchemeConfigV2) => ({ config, upgradedFrom: null, assumed: [] });
export const disbursal = (date: string, paise: bigint): LoanEventLike => ({
  seq: 1, kind: 'DISBURSAL', eventDate: date, principalPaise: paise, interestPaise: 0n, payload: {},
});
export const LAKH = 10_000_000n; // ₹1,00,000

/** The contract invariant: Σ lines (the ROUNDING line included) = interest + penal = total − principal; nothing negative but rounding. */
export function checkInvariants(a: Accrual): void {
  const sum = a.breakdown.reduce((t, l) => t + l.amountPaise, 0n);
  expect(sum).toBe(a.interestPaise + a.penalPaise);
  expect(a.totalPaise).toBe(a.principalPaise + a.interestPaise + a.penalPaise);
  expect(a.interestPaise >= 0n && a.penalPaise >= 0n).toBe(true);
  const rounding = a.breakdown.filter((l) => l.kind === 'ROUNDING').reduce((t, l) => t + l.amountPaise, 0n);
  expect(rounding).toBe(a.roundingAdjustmentPaise);
  for (const l of a.breakdown) if (l.kind !== 'ROUNDING') expect(l.amountPaise >= 0n).toBe(true);
}

