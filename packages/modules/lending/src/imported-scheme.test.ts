// Track A: imported loans (3a M-1, I-2; product owner 2 Dec) — listed until an MD assigns a scheme version and the opening
// anchor (no default), a second MD confirms, then the loan is serviceable; an opening balance is corrected by an approved
// OPENING_CORRECTION (servicing.openingCorrection copied in, required), never by re-posting.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog, customerEvents, desc, eq, loanEvents, loans, requests, and } from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2_MMGC, createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { accountCode } from '@mmgc/domain';
import { SettingNotSetError } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import {
  applyImportedScheme, assignImportedScheme, assignableSchemes, listImportedLoansWithoutScheme, rateMatchSuggestion, registerSchemeSuggester,
} from './imported-scheme';
import { completeOpeningCorrection, requestOpeningCorrection } from './opening-correction';
import { quotePayment, takePayment } from './payments';
import { SERVICING_MESSAGES } from './servicing-state';
import { accountNet, confirmedPayment, engineVsLedger, importedLoan, setupPaymentsWorld, trialBalanceZero, type PaymentsWorld } from './test-support/payments-world';
import { postLoanOpeningBalance } from '@mmgc/ledger';

let t: TestDb;
let w: PaymentsWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
});
afterAll(async () => { await t.drop(); });

const approve = async (requestId: string, by: PaymentsWorld['md']) => {
  const [r] = await t.db.select().from(requests).where(eq(requests.id, requestId));
  return decideStep(t.db, by.actor, { requestId, expectedVersion: r!.version, decision: 'APPROVE' });
};

describe('the scheme suggestion (a hint only; product owner 2 Dec)', () => {
  const s = (o: Partial<Parameters<typeof rateMatchSuggestion>[1][number]>) => ({
    schemeId: 'a', schemeVersion: 2, code: 'GL2', name: 'Gold 2%', active: true, bookable: true, monthlyRateBps: 200, ...o,
  });
  it('names the one active, ready scheme whose monthly rate equals the Excel rate (2% a month = 200 bps)', () => {
    expect(rateMatchSuggestion(200, [s({}), s({ schemeId: 'b', code: 'GL3', monthlyRateBps: 300 })])).toEqual({
      schemeId: 'a', schemeVersion: 2, why: 'GL2 (Gold 2%, version 2) is the only ready scheme of this company with the Excel file’s monthly rate.',
    });
  });
  it('suggests nothing when the Excel has no rate, nothing matches, or more than one matches; never a scheme that is not ready or inactive', () => {
    expect(rateMatchSuggestion(null, [s({})])).toBeNull();
    expect(rateMatchSuggestion(250, [s({})])).toBeNull();
    expect(rateMatchSuggestion(200, [s({}), s({ schemeId: 'b' })])).toBeNull();
    expect(rateMatchSuggestion(200, [s({ bookable: false })])).toBeNull();
    expect(rateMatchSuggestion(200, [s({ active: false })])).toBeNull();
    expect(rateMatchSuggestion(200, [s({ monthlyRateBps: null })])).toBeNull();
  });
  it('the list uses the rate match while no AI suggester is registered (the test scheme is 3% a month, the sheet 2%: no hint)', async () => {
    const { loanId } = await importedLoan(t.db, w);
    const row = (await listImportedLoansWithoutScheme(t.db, w.md.actor)).find((r) => r.loanId === loanId)!;
    expect(row.sheetRateBpsPerMonth).toBe(200);
    expect(row.suggestion).toBeNull();
    expect((await assignableSchemes(t.db, w.md.actor, w.concernId)).find((x) => x.schemeId === w.scheme.schemeId)?.monthlyRateBps).toBe(TEST_SCHEME_CONFIG_V2_MMGC.rateBps);
  });
});

describe('assigning a scheme to an imported loan', () => {
  it('lists the loan, refuses servicing until then; MD raises (scheme + anchor, no default), a second MD confirms, apply → serviceable', async () => {
    const { loanId } = await importedLoan(t.db, w);
    registerSchemeSuggester(async (l) => ({ schemeId: w.scheme.schemeId, schemeVersion: 1, why: `Sheet rate ${l.sheetRateBpsPerMonth} bps` }));
    const listed = (await listImportedLoansWithoutScheme(t.db, w.md.actor)).find((r) => r.loanId === loanId)!;
    registerSchemeSuggester(null);
    expect(listed).toMatchObject({ principalPaise: 5_000_000n, interestPaise: 120_000n, asOf: '2026-10-31', pendingRequestId: null, sheetRateBpsPerMonth: 200 });
    expect(listed.suggestion?.why).toBe('Sheet rate 200 bps');
    await expect(quotePayment(t.db, w.ops.actor, { loanId, amountPaise: '1000' })).rejects.toThrow(SERVICING_MESSAGES.schemeNotAssigned);
    expect((await assignableSchemes(t.db, w.md.actor, w.concernId)).find((s) => s.schemeId === w.scheme.schemeId)).toMatchObject({ bookable: true });
    // No default: the anchor must be chosen.
    await expect(assignImportedScheme(t.db, w.md.actor, { loanId, ...w.scheme, reason: 'Matches the sheet' }))
      .rejects.toMatchObject({ fieldErrors: { openingAnchor: expect.stringContaining('Choose where interest') } });
    const req = await assignImportedScheme(t.db, w.md.actor, { loanId, ...w.scheme, openingAnchor: 'AS_OF_DATE', reason: 'Matches the sheet' });
    await expect(assignImportedScheme(t.db, w.md.actor, { loanId, ...w.scheme, openingAnchor: 'AS_OF_DATE', reason: 'Again' })).rejects.toThrow('already waiting');
    // The raiser cannot confirm their own (a second MD does).
    await expect(approve(req.requestId, w.md)).rejects.toThrow();
    await expect(applyImportedScheme(t.db, w.md.actor, { requestId: req.requestId })).rejects.toThrow('has not confirmed');
    await approve(req.requestId, w.md2);
    expect(await applyImportedScheme(t.db, w.md.actor, { requestId: req.requestId })).toEqual({ loanId });
    const [l] = await t.db.select().from(loans).where(eq(loans.id, loanId));
    expect(l).toMatchObject({ schemeId: w.scheme.schemeId, schemeVersion: 1, openingAnchor: 'AS_OF_DATE' });
    expect(await t.db.select().from(customerEvents).where(and(eq(customerEvents.entityId, loanId), eq(customerEvents.kind, 'IMPORTED_SCHEME_ASSIGNED')))).toHaveLength(1);
    const [a] = await t.db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1);
    expect(a!.action).toBe('loan.imported_scheme_assigned');
    expect((await listImportedLoansWithoutScheme(t.db, w.md.actor)).some((r) => r.loanId === loanId)).toBe(false);
    await expect(applyImportedScheme(t.db, w.md.actor, { requestId: req.requestId })).rejects.toThrow('already has its scheme');
    // Serviceable once its opening balance is in the ledger.
    await postLoanOpeningBalance(t.db, null, loanId);
    expect((await quotePayment(t.db, w.ops.actor, { loanId, amountPaise: '1000' })).loanId).toBe(loanId);
  });

  it('refuses a scheme version missing a rule MMGC still has to confirm (AM-15), and another concern’s scheme', async () => {
    const { loanId } = await importedLoan(t.db, w);
    // A version saved before 2 Dec: one-month part months without the I-2 rule.
    const missing = await insertTestScheme(t.db, w.concernId, {
      ...TEST_SCHEME_CONFIG_V2_MMGC, partMonthAsFull: { thresholdDays: 1 }, partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthAfterByDays: null,
    });
    await expect(assignImportedScheme(t.db, w.md.actor, { loanId, ...missing, openingAnchor: 'AS_OF_DATE', reason: 'x'.repeat(5) })).rejects.toThrow(/missing a rule/);
    expect((await assignableSchemes(t.db, w.md.actor, w.concernId)).find((s) => s.schemeId === missing.schemeId)).toMatchObject({ bookable: false });
    await expect(assignImportedScheme(t.db, w.md.actor, { loanId, schemeId: crypto.randomUUID(), schemeVersion: 1, openingAnchor: 'AS_OF_DATE', reason: 'Wrong' }))
      .rejects.toThrow('Choose a gold scheme of this loan’s concern');
  });
});

describe('opening-balance correction (OPENING_CORRECTION; servicing.openingCorrection required)', () => {
  it('refused while the setting is unset; up by ₹2,000 principal + ₹100 sheet interest: one ADJUSTMENT_OUT, posted against opening equity; the ledger follows the engine at the next payment', async () => {
    const { loanId } = await importedLoan(t.db, w, { assign: true, postOpening: true });
    // A database where no MD has chosen servicing.openingCorrection yet: refused with the setting's own message.
    const t2 = await createTestDb();
    try {
      const w2 = await setupPaymentsWorld(t2.db, undefined, { 'servicing.openingCorrection': null });
      const unset = await importedLoan(t2.db, w2, { assign: true, postOpening: true });
      await expect(requestOpeningCorrection(t2.db, w2.acc1.actor, { loanId: unset.loanId, direction: 'UP', principalPaise: '200000', interestPaise: '10000', reason: 'Sheet typo' }))
        .rejects.toBeInstanceOf(SettingNotSetError);
    } finally {
      await t2.drop();
    }
    const req = await requestOpeningCorrection(t.db, w.acc1.actor, { loanId, direction: 'UP', principalPaise: '200000', interestPaise: '10000', reason: 'Sheet typo' });
    const [r] = await t.db.select().from(requests).where(eq(requests.id, req.requestId));
    expect((r!.data as { correctionInterest: string }).correctionInterest).toBe('CATCH_UP_DUE_ON_CORRECTION_DATE');
    await expect(completeOpeningCorrection(t.db, w.acc1.actor, { requestId: req.requestId })).rejects.toThrow('not approved yet');
    await approve(req.requestId, w.md);
    const done = await completeOpeningCorrection(t.db, w.acc1.actor, { requestId: req.requestId });
    const [ev] = await t.db.select().from(loanEvents).where(eq(loanEvents.id, done.loanEventId));
    expect(ev).toMatchObject({ kind: 'ADJUSTMENT_OUT', principalPaise: 200_000n, interestPaise: 10_000n });
    expect(await accountNet(t.db, loanId, accountCode.loanPrincipal('GRC', 'GOLD'))).toBe(5_200_000n);
    await expect(completeOpeningCorrection(t.db, w.acc1.actor, { requestId: req.requestId })).rejects.toThrow('already been applied');
    await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 150_000n));
    const cmp = await engineVsLedger(t.db, loanId);
    expect(cmp.ledger).toEqual(cmp.engine);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('down by ₹500 principal: ADJUSTMENT_IN (no credit entry), principal falls; only an imported loan', async () => {
    const { loanId } = await importedLoan(t.db, w, { assign: true, postOpening: true });
    const req = await requestOpeningCorrection(t.db, w.md.actor, { loanId, direction: 'DOWN', principalPaise: '50000', interestPaise: '0', reason: 'Sheet too high' });
    await approve(req.requestId, w.md2);
    const done = await completeOpeningCorrection(t.db, w.md.actor, { requestId: req.requestId });
    const [ev] = await t.db.select().from(loanEvents).where(eq(loanEvents.id, done.loanEventId));
    expect(ev!.kind).toBe('ADJUSTMENT_IN');
    expect(await accountNet(t.db, loanId, accountCode.loanPrincipal('GRC', 'GOLD'))).toBe(4_950_000n);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });
});
