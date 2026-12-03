// Test helpers for the 3b servicing engine — outside src, so never part of the package's runtime code.
import { expect } from 'vitest';
import type { Accrual } from '../src/interest';
import type { LoanEventLike } from '../src/loan-balance';
import {
  eventColumnsFor, type ClosureReason, type ClosingRulesChoice, type OpeningCorrectionInterestRule, type PaymentMode, type RenewalDayInterest, type RenewalDirection,
  type ServicingEventKind, type TopUpRules,
} from '../src/servicing-events';

/** A deterministic UUID (v4 shape) for test ids. */
export const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export interface Split {
  interest: bigint;
  penal: bigint;
  principal: bigint;
}

/** Builds a loan's events in order (seq 1, 2, 3 …; id = uid(seq)); each method returns the event it added. */
export class Book {
  readonly events: LoanEventLike[] = [];
  private add(kind: LoanEventLike['kind'], eventDate: string, payload: unknown, cols?: { principalPaise: bigint; interestPaise: bigint }): LoanEventLike {
    const seq = this.events.length + 1;
    const c = cols ?? eventColumnsFor(kind as ServicingEventKind, payload);
    const e: LoanEventLike = { id: uid(seq), seq, kind, eventDate, principalPaise: c.principalPaise, interestPaise: c.interestPaise, payload };
    this.events.push(e);
    return e;
  }
  disburse(date: string, paise: bigint): LoanEventLike {
    return this.add('DISBURSAL', date, {}, { principalPaise: paise, interestPaise: 0n });
  }
  opening(date: string, principal: bigint, interest: bigint): LoanEventLike {
    return this.add('OPENING_BALANCE', date, { monthsDue: null, lastPaidDate: null, lastPaidPaise: null }, { principalPaise: principal, interestPaise: interest });
  }
  pay(date: string, s: Split, opts: { mode?: PaymentMode; excess?: bigint; excessHandling?: 'CUSTOMER_CREDIT' | 'REFUND' } = {}): LoanEventLike {
    const excess = opts.excess ?? 0n;
    return this.add('PAYMENT', date, {
      paymentId: uid(1000 + this.events.length + 1), mode: opts.mode ?? 'CASH', amountPaise: String(s.interest + s.penal + s.principal + excess),
      split: { interestPaise: String(s.interest), penalPaise: String(s.penal), principalPaise: String(s.principal) },
      excessPaise: String(excess), excessHandling: excess > 0n ? (opts.excessHandling ?? 'CUSTOMER_CREDIT') : 'NONE',
    });
  }
  topUp(date: string, amount: bigint, settled: { interest: bigint; penal: bigint }, rules: TopUpRules): LoanEventLike {
    return this.add('TOP_UP', date, {
      requestId: uid(2000 + this.events.length + 1), amountPaise: String(amount),
      settled: { interestPaise: String(settled.interest), penalPaise: String(settled.penal) },
      netPayoutPaise: String(amount - settled.interest - settled.penal), goldRateIds: [uid(9001)], rules,
    });
  }
  partRelease(date: string): LoanEventLike {
    return this.add('PART_RELEASE', date, {
      requestId: uid(3000 + this.events.length + 1), releasedJewelIds: [uid(7001)], keptJewelIds: [uid(7002)], goldLotChangeId: null,
      rule: 'REMAINING_WITHIN_SCHEME_ELIGIBILITY', principalReductionPaise: '0', keptEligiblePaise: '100', goldRateIds: [uid(9001)],
    });
  }
  /** `renewalDayInterest` (M-3, TBC): IN only; defaults here to BOTH_LOANS so tests read as before (the payload needs it). */
  renewal(
    date: string, direction: RenewalDirection, principal: bigint, renewalDayInterest: RenewalDayInterest = 'BOTH_LOANS', oldLoanChargedRenewalDay?: boolean,
  ): LoanEventLike {
    return this.add('RENEWAL', date, {
      direction, requestId: uid(4000 + this.events.length + 1), otherLoanId: uid(8001), principalPaise: String(principal),
      renewalDayInterest: direction === 'IN' ? renewalDayInterest : null,
      ...(oldLoanChargedRenewalDay === undefined ? {} : { oldLoanChargedRenewalDay }),
    });
  }
  close(date: string, reason: ClosureReason = 'CLOSURE', closingRules: ClosingRulesChoice = 'APPLY'): LoanEventLike {
    return this.add('CLOSURE', date, { reason, closingRules });
  }
  reverse(date: string, target: LoanEventLike, reason = 'wrong entry'): LoanEventLike {
    return this.add('REVERSAL', date, { reversesEventId: target.id!, requestId: uid(5000 + this.events.length + 1), reason });
  }
  creditIn(date: string, s: Split): LoanEventLike {
    return this.add('ADJUSTMENT_IN', date, {
      reason: 'CUSTOMER_CREDIT', requestId: uid(6000 + this.events.length + 1), creditEntryId: uid(6500 + this.events.length + 1),
      split: { interestPaise: String(s.interest), penalPaise: String(s.penal), principalPaise: String(s.principal) }, correctionInterest: null,
    });
  }
  /** An imported opening balance that was too low (I-3: `rule` = setting servicing.openingCorrection at the time). */
  correctOut(date: string, principal: bigint, interest: bigint, rule: OpeningCorrectionInterestRule): LoanEventLike {
    return this.add('ADJUSTMENT_OUT', date, {
      reason: 'OPENING_CORRECTION', requestId: uid(6800 + this.events.length + 1), principalPaise: String(principal), interestPaise: String(interest),
      correctionInterest: rule,
    });
  }
  /** An imported opening balance that was too high (I-3). */
  correctIn(date: string, s: Split, rule: OpeningCorrectionInterestRule): LoanEventLike {
    return this.add('ADJUSTMENT_IN', date, {
      reason: 'OPENING_CORRECTION', requestId: uid(6900 + this.events.length + 1), creditEntryId: null,
      split: { interestPaise: String(s.interest), penalPaise: String(s.penal), principalPaise: String(s.principal) }, correctionInterest: rule,
    });
  }
  raw(kind: LoanEventLike['kind'], date: string, payload: unknown, cols: { principalPaise: bigint; interestPaise: bigint }): LoanEventLike {
    return this.add(kind, date, payload, cols);
  }
}

export const KEEP: TopUpRules = { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' };

/** Σ lines (settlement lines negative) = interest + penal due = total − principal; dues never negative. */
export function checkServicingInvariants(a: Accrual): void {
  const sum = a.breakdown.reduce((t, l) => t + l.amountPaise, 0n);
  expect(sum).toBe(a.interestPaise + a.penalPaise);
  expect(a.totalPaise).toBe(a.principalPaise + a.interestPaise + a.penalPaise);
  expect(a.interestPaise >= 0n && a.penalPaise >= 0n && a.principalPaise >= 0n).toBe(true);
  const rounding = a.breakdown.filter((l) => l.kind === 'ROUNDING').reduce((t, l) => t + l.amountPaise, 0n);
  expect(rounding).toBe(a.roundingAdjustmentPaise);
}
