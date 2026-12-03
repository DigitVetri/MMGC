// Track A: imported loans (3a M-1, I-2; product owner 2 Dec) — listed until an MD assigns a scheme version and the opening
// anchor (no default) — one MD alone, applied at once (product owner 3 Dec), every MD told — then the loan is serviceable; an opening balance is corrected by an approved
// OPENING_CORRECTION (servicing.openingCorrection copied in, required), never by re-posting.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, auditLog, customerEvents, desc, eq, loanEvents, loans, requests, and } from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2_MMGC, createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { accountCode } from '@mmgc/domain';
import { ForbiddenError, SettingNotSetError } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import {
  aiSchemeSuggester, assignImportedScheme, assignableSchemes, clearSchemeSuggestionCache, listImportedLoansWithoutScheme, rateMatchSuggestion,
  type SchemeSuggester,
} from './imported-scheme';
import { completeOpeningCorrection, openingCorrectionsOf, requestOpeningCorrection } from './opening-correction';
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

describe('the AI scheme suggestion (H, controller 3 Dec: suggestion only)', () => {
  it('names the AI’s scheme with its reason; one call per company and Excel rate; no personal data sent', async () => {
    const calls: unknown[] = [];
    const s = aiSchemeSuggester(t.db, async (input) => { calls.push(input); return { schemeCode: input.schemes[0]!.code, reason: 'Same rate band', confidence: 0.8 }; });
    const loan = { loanId: crypto.randomUUID(), concernId: w.concernId, sheetRateBpsPerMonth: 200, principalPaise: 5_000_000n };
    const a = await s(loan);
    const b = await s({ ...loan, loanId: crypto.randomUUID() });
    expect(a?.why).toMatch(/^AI suggestion: .* — Same rate band$/);
    expect(b).toEqual(a);
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0] as object).sort()).toEqual(['principalPaise', 'schemes', 'sheetRateBpsPerMonth']);
  });
  it('a code the AI was not offered, or an AI failure, falls back to the rate-match hint (never an error on the page)', async () => {
    const loan = { loanId: crypto.randomUUID(), concernId: w.concernId, sheetRateBpsPerMonth: 777, principalPaise: 1n };
    expect(await aiSchemeSuggester(t.db, async () => ({ schemeCode: 'NOPE', reason: 'x', confidence: 1 }))(loan)).toBeNull();
    expect(await aiSchemeSuggester(t.db, async () => { throw new Error('AI down'); })(loan)).toBeNull();
  });
});

describe('final review P-I5: the suggester is an argument, time-boxed, and its AI answers kept for the day', () => {
  it('two MDs listing at once: each listing’s suggester (and so each AI call’s logged actor) is that MD’s own', async () => {
    const { loanId } = await importedLoan(t.db, w);
    const calls: string[] = [];
    const as = (who: string): SchemeSuggester => async () => {
      calls.push(who);
      await new Promise((r) => setTimeout(r, 50));
      return { schemeId: w.scheme.schemeId, schemeVersion: 1, why: `for ${who}` };
    };
    const [a, b] = await Promise.all([
      listImportedLoansWithoutScheme(t.db, w.md.actor, { suggester: as(w.md.id) }),
      listImportedLoansWithoutScheme(t.db, w.md2.actor, { suggester: as(w.md2.id) }),
    ]);
    expect(a.find((r) => r.loanId === loanId)!.suggestion?.why).toBe(`for ${w.md.id}`);
    expect(b.find((r) => r.loanId === loanId)!.suggestion?.why).toBe(`for ${w.md2.id}`);
    expect(new Set(calls)).toEqual(new Set([w.md.id, w.md2.id]));
  });

  it('a hanging suggester does not hold the list beyond its budget: the rate match is shown instead', async () => {
    const { loanId } = await importedLoan(t.db, w);
    const started = Date.now();
    const rows = await listImportedLoansWithoutScheme(t.db, w.md.actor, { suggester: () => new Promise(() => {}), budgetMs: 300 });
    expect(Date.now() - started).toBeLessThan(5_000);
    // The test scheme is 3% a month, the sheet 2%: the rate match has no hint.
    expect(rows.find((r) => r.loanId === loanId)!.suggestion).toBeNull();
  });

  it('a second listing the same day reuses the AI answer (no new call) — also through a new suggester', async () => {
    clearSchemeSuggestionCache();
    let calls = 0;
    const suggest = async (input: { schemes: { code: string }[] }) => { calls += 1; return { schemeCode: input.schemes[0]!.code, reason: 'Same band', confidence: 0.9 }; };
    const loan = { loanId: crypto.randomUUID(), concernId: w.concernId, sheetRateBpsPerMonth: 245, principalPaise: 1n };
    const first = await aiSchemeSuggester(t.db, suggest)(loan);
    const again = await aiSchemeSuggester(t.db, suggest)({ ...loan, loanId: crypto.randomUUID() });
    expect(again).toEqual(first);
    expect(calls).toBe(1);
    // A failure is not kept: the next listing asks again.
    let failing = 0;
    const down = async () => { failing += 1; throw new Error('AI down'); };
    const other = { ...loan, sheetRateBpsPerMonth: 246 };
    await aiSchemeSuggester(t.db, down)(other);
    await aiSchemeSuggester(t.db, down)(other);
    expect(failing).toBe(2);
  });
});

describe('assigning a scheme to an imported loan', () => {
  it('lists the loan, refuses servicing until then; ONE MD assigns (scheme + anchor, no default) and it applies at once; every MD is told', async () => {
    const { loanId } = await importedLoan(t.db, w);
    const suggester: SchemeSuggester = async (l) => ({ schemeId: w.scheme.schemeId, schemeVersion: 1, why: `Sheet rate ${l.sheetRateBpsPerMonth} bps` });
    const listed = (await listImportedLoansWithoutScheme(t.db, w.md.actor, { suggester })).find((r) => r.loanId === loanId)!;
    expect(listed).toMatchObject({ principalPaise: 5_000_000n, interestPaise: 120_000n, asOf: '2026-10-31', pendingRequestId: null, sheetRateBpsPerMonth: 200 });
    expect(listed.suggestion?.why).toBe('Sheet rate 200 bps');
    await expect(quotePayment(t.db, w.ops.actor, { loanId, amountPaise: '1000' })).rejects.toThrow(SERVICING_MESSAGES.schemeNotAssigned);
    expect((await assignableSchemes(t.db, w.md.actor, w.concernId)).find((s) => s.schemeId === w.scheme.schemeId)).toMatchObject({ bookable: true });
    // No default: the anchor must be chosen.
    await expect(assignImportedScheme(t.db, w.md.actor, { loanId, ...w.scheme, reason: 'Matches the sheet' }))
      .rejects.toMatchObject({ fieldErrors: { openingAnchor: expect.stringContaining('Choose where interest') } });
    // Only an MD may assign.
    await expect(assignImportedScheme(t.db, w.ops.actor, { loanId, ...w.scheme, openingAnchor: 'AS_OF_DATE', reason: 'Matches the sheet' })).rejects.toBeInstanceOf(ForbiddenError); // P-I11
    expect(await assignImportedScheme(t.db, w.md.actor, { loanId, ...w.scheme, openingAnchor: 'AS_OF_DATE', reason: 'Matches the sheet' })).toEqual({ loanId });
    const [l] = await t.db.select().from(loans).where(eq(loans.id, loanId));
    expect(l).toMatchObject({ schemeId: w.scheme.schemeId, schemeVersion: 1, openingAnchor: 'AS_OF_DATE' });
    expect(await t.db.select().from(requests).where(and(eq(requests.loanId, loanId), eq(requests.type, 'IMPORTED_SCHEME_ASSIGN')))).toHaveLength(0);
    expect(await t.db.select().from(customerEvents).where(and(eq(customerEvents.entityId, loanId), eq(customerEvents.kind, 'IMPORTED_SCHEME_ASSIGNED')))).toHaveLength(1);
    const [a] = await t.db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1);
    expect(a).toMatchObject({ action: 'loan.imported_scheme_assigned', actorStaffId: w.md.id, reason: 'Matches the sheet' });
    // Every MD sees it in My actions (one note for the MD role).
    const [note] = await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, loanId), eq(actionItems.kind, 'payments.importedSchemeAssigned')));
    expect(note).toMatchObject({ assigneeRole: 'MD', doneAt: null, href: `/loans/${loanId}` });
    expect((await listImportedLoansWithoutScheme(t.db, w.md.actor)).some((r) => r.loanId === loanId)).toBe(false);
    await expect(assignImportedScheme(t.db, w.md2.actor, { loanId, ...w.scheme, openingAnchor: 'AS_OF_DATE', reason: 'Again' })).rejects.toThrow('already has its scheme');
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
    // P-I11: Operations (no openingCorrection.request) is refused and nothing is raised; Accounts and MD are all-branch roles.
    await expect(requestOpeningCorrection(t.db, w.ops.actor, { loanId, direction: 'UP', principalPaise: '200000', interestPaise: '10000', reason: 'Sheet typo' }))
      .rejects.toBeInstanceOf(ForbiddenError);
    await expect(openingCorrectionsOf(t.db, w.ops.actor, loanId)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await t.db.select().from(requests).where(and(eq(requests.loanId, loanId), eq(requests.type, 'OPENING_CORRECTION')))).toEqual([]);
    const req = await requestOpeningCorrection(t.db, w.acc1.actor, { loanId, direction: 'UP', principalPaise: '200000', interestPaise: '10000', reason: 'Sheet typo' });
    await expect(completeOpeningCorrection(t.db, w.ops.actor, { requestId: req.requestId })).rejects.toBeInstanceOf(ForbiddenError);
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
