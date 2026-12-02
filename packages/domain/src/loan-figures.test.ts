import { describe, expect, it } from 'vitest';
import { LAKH, cfg, disbursal, stored } from '../test/interest-helpers';
import { accrue } from './interest';
import { loanBalance, openingBalanceOf, type LoanBalanceInput } from './loan-figures';
import type { LoanEventLike } from './loan-balance';

// I3 (Stage 2 final review, done at 3a integration): ONE derivation of a loan's balance — the customers list, the
// Customer 360, the loan page and the opening-balance posting all read it, for native and imported loans alike.
const opening = (over: Partial<LoanEventLike> = {}): LoanEventLike => ({
  seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-11-01', principalPaise: 80_000_00n, interestPaise: 1_234_56n,
  payload: { monthsDue: 2, lastPaidDate: '2026-09-15', lastPaidPaise: '150000' }, ...over,
});
const native = (over: Partial<LoanBalanceInput> = {}): LoanBalanceInput => ({
  source: 'NATIVE', loanDate: '2026-11-01', openingAnchor: null, scheme: stored(cfg()), events: [disbursal('2026-11-01', LAKH)], ...over,
});
const imported = (over: Partial<LoanBalanceInput> = {}): LoanBalanceInput => ({
  source: 'IMPORT', loanDate: '2025-04-01', openingAnchor: null, scheme: null, events: [opening()], ...over,
});

describe('loanBalance: native loans accrue with the pinned scheme (track A)', () => {
  it('a booked loan’s balance is the accrual as of the day: principal + interest + penal = total', () => {
    const r = loanBalance(native(), '2026-12-01');
    const a = accrue([disbursal('2026-11-01', LAKH)], stored(cfg()), '2026-12-01');
    expect(r.kind).toBe('ACCRUED');
    if (r.kind !== 'ACCRUED') return;
    expect(r.accrual).toEqual(a);
    expect(r.balance).toEqual({
      principalPaise: a.principalPaise, interestPaise: a.interestPaise, penalPaise: a.penalPaise, totalPaise: a.totalPaise, asOf: '2026-12-01',
      monthsDue: null, lastPaidDate: null, lastPaidPaise: null,
    });
    expect(r.balance.totalPaise).toBe(r.balance.principalPaise + r.balance.interestPaise + r.balance.penalPaise);
    expect(r.balance.interestPaise).toBeGreaterThan(0n);
  });
  it('a scheme version with assumed rules, or no scheme at all, reads as unreadable (never ₹0, never a guess)', () => {
    expect(loanBalance(native({ scheme: { ...stored(cfg()), assumed: ['dayCount'] } }), '2026-12-01')).toMatchObject({ kind: 'UNREADABLE', problem: 'NOT_BOOKABLE' });
    expect(loanBalance(native({ scheme: null }), '2026-12-01')).toMatchObject({ kind: 'UNREADABLE', problem: 'NOT_BOOKABLE' });
    expect(loanBalance(native({ scheme: null, schemeUnreadable: true }), '2026-12-01')).toMatchObject({ kind: 'UNREADABLE', problem: 'NOT_BOOKABLE' });
  });
  it('an event the engine cannot apply yet reads as unreadable EVENTS', () => {
    const events = [disbursal('2026-11-01', LAKH), { ...disbursal('2026-11-05', 1n), seq: 2, kind: 'PAYMENT' as const }];
    expect(loanBalance(native({ events }), '2026-12-01')).toMatchObject({ kind: 'UNREADABLE', problem: 'EVENTS' });
  });
});

describe('loanBalance: imported loans', () => {
  it('without a scheme: the sheet’s balance at its as-of date, marked "scheme not assigned yet" (no interest made up)', () => {
    const r = loanBalance(imported(), '2026-12-01');
    expect(r).toEqual({
      kind: 'IMPORTED', pending: 'SCHEME_NOT_ASSIGNED',
      balance: {
        principalPaise: 80_000_00n, interestPaise: 1_234_56n, penalPaise: 0n, totalPaise: 81_234_56n, asOf: '2026-11-01', monthsDue: 2,
        lastPaidDate: '2026-09-15', lastPaidPaise: 150_000n,
      },
    });
  });
  it('with a scheme but no opening anchor chosen: still the sheet’s balance, waiting for the anchor', () => {
    expect(loanBalance(imported({ scheme: stored(cfg()) }), '2026-12-01')).toMatchObject({ kind: 'IMPORTED', pending: 'IMPORT_ANCHOR' });
  });
  it('money review I-2: a version missing a rule added later (partMonthAfterByDays) still charges the loans under it', () => {
    // Not bookable (no new loan or assignment), but chargeable: the engine refuses only a loan that needs the rule.
    const s = stored(cfg({ monthCounting: 'CALENDAR_FROM_LOAN_DATE', partMonthAsFull: { thresholdDays: 15 }, partMonthAppliesOn: 'ANY_SETTLEMENT',
      partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE' }));
    expect(s.config.partMonthAfterByDays).toBeNull();
    expect(loanBalance(imported({ scheme: s, openingAnchor: 'AS_OF_DATE' }), '2026-12-01')).toMatchObject({ kind: 'ACCRUED' });
    expect(loanBalance(native({ scheme: s }), '2026-12-01')).toMatchObject({ kind: 'ACCRUED' });
  });
  it('with a scheme that is not bookable: the sheet’s balance, waiting for the MD to choose the rules', () => {
    expect(loanBalance(imported({ scheme: { ...stored(cfg()), assumed: ['dayCount'] }, openingAnchor: 'AS_OF_DATE' }), '2026-12-01'))
      .toMatchObject({ kind: 'IMPORTED', pending: 'NOT_BOOKABLE' });
  });
  it('with a scheme and the anchor: accrues from the as-of date, months counted from the anchor', () => {
    const s = stored(cfg());
    const asOfDate = loanBalance(imported({ scheme: s, openingAnchor: 'AS_OF_DATE' }), '2026-12-01');
    expect(asOfDate).toMatchObject({ kind: 'ACCRUED' });
    if (asOfDate.kind !== 'ACCRUED') return;
    expect(asOfDate.accrual).toEqual(accrue([opening()], s, '2026-12-01', { openingAnchor: { kind: 'AS_OF_DATE' } }));
    expect(asOfDate.balance.monthsDue).toBeNull();
    const original = loanBalance(imported({ scheme: s, openingAnchor: 'ORIGINAL_LOAN_DATE' }), '2026-12-01');
    if (original.kind !== 'ACCRUED') throw new Error('expected ACCRUED');
    expect(original.accrual).toEqual(accrue([opening()], s, '2026-12-01', { openingAnchor: { kind: 'ORIGINAL_LOAN_DATE', loanDate: '2025-04-01' } }));
  });
  it('ORIGINAL_LOAN_DATE without a loan date, or a bad opening row, reads as unreadable EVENTS', () => {
    expect(loanBalance(imported({ scheme: stored(cfg()), openingAnchor: 'ORIGINAL_LOAN_DATE', loanDate: null }), '2026-12-01'))
      .toMatchObject({ kind: 'UNREADABLE', problem: 'EVENTS' });
    expect(loanBalance(imported({ events: [opening({ principalPaise: -1n })] }), '2026-12-01')).toMatchObject({ kind: 'UNREADABLE', problem: 'EVENTS' });
    expect(loanBalance(imported({ events: [opening(), opening({ seq: 2 })] }), '2026-12-01')).toMatchObject({ kind: 'UNREADABLE', problem: 'EVENTS' });
    expect(loanBalance(imported({ events: [opening({ payload: { monthsDue: -1 } })] }), '2026-12-01')).toMatchObject({ kind: 'UNREADABLE', problem: 'EVENTS' });
  });
});

describe('loanBalance: no events', () => {
  it('a loan with no events (a closed imported row) has a zero balance, and says so', () => {
    expect(loanBalance(imported({ events: [] }), '2026-12-01')).toEqual({
      kind: 'NONE',
      balance: { principalPaise: 0n, interestPaise: 0n, penalPaise: 0n, totalPaise: 0n, asOf: null, monthsDue: null, lastPaidDate: null, lastPaidPaise: null },
    });
  });
});

describe('openingBalanceOf (the sheet’s figures; the importer’s totals and the opening-balance posting read it)', () => {
  it('reads the one OPENING_BALANCE event and refuses anything else', () => {
    expect(openingBalanceOf([opening()]).totalPaise).toBe(81_234_56n);
    expect(() => openingBalanceOf([disbursal('2026-11-01', LAKH)])).toThrow();
  });
});
