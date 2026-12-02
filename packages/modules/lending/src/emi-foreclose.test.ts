// Track E: foreclosure = the foreclosure charge (FEE_CHARGE + posting) + a payment of today's quote (A's postPaymentInTx,
// split = the quote) + C's closeLoanInTx (CLOSURE), in one transaction. A and C are stubs on this branch (H wires them),
// so their two calls are replaced here and checked for exactly what E passes them; the rest runs on the database.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, documents, eq, ledgerTransactions, loanEvents, requests, type Tx } from '@mmgc/db';
import { createTestDb, insertTestEmiScheme, type TestDb } from '@mmgc/db/testing';
import { addDays, emiSchemeConfigSchema, todayIST } from '@mmgc/domain';
import { ConflictError, updateSetting } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import { setupPayoutWorld, type PayoutWorld } from './test-support/payout-world';

const calls = vi.hoisted(() => ({ payment: [] as unknown[], close: [] as unknown[], failClose: false }));
vi.mock('./payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./payments')>()),
  postPaymentInTx: async (_tx: unknown, _actor: unknown, input: unknown) => {
    calls.payment.push(input);
    return { paymentId: randomUUID(), receiptNo: 'GRC-R000001', loanEventId: randomUUID(), ledgerTransactionId: randomUUID(), recognitionTransactionIds: [], creditPaise: 0n, refundRequestId: null, documentJobId: randomUUID() };
  },
}));
vi.mock('./closing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./closing')>()),
  closeLoanInTx: async (_tx: unknown, _actor: unknown, input: unknown) => {
    if (calls.failClose) throw new Error('closing failed');
    calls.close.push(input);
    return { loanId: (input as { loanId: string }).loanId, closureEventId: randomUUID(), ledgerTransactionId: null, lotId: null, documentJobId: null };
  },
}));
const { bookEmiLoan, forecloseEmiLoan, preparePayout, quoteForeclosure, submitEmiLoan } = await import('./index');

const CONFIG = emiSchemeConfigSchema.parse({
  schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps: 1_200, rateBasis: 'REDUCING_PER_ANNUM', tenureMonths: { min: 3, max: 36 },
  emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' }, firstEmi: { kind: 'ONE_MONTH_AFTER' }, brokenPeriodInterest: { kind: 'NONE' },
  rounding: { mode: 'PAISA', tieBreak: 'HALF_UP', residualOn: 'LAST_INSTALMENT' }, lateCharge: { kind: 'NONE' }, bounceCharge: { kind: 'NONE' },
  foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'FIXED', paise: '100000' }, interest: 'TO_NEXT_EMI_DATE' },
  allocationOrder: ['FEES', 'INTEREST', 'PRINCIPAL'], minAmountPaise: null, maxAmountPaise: null,
});

let t: TestDb;
let w: PayoutWorld;
let loanId = '';
beforeAll(async () => {
  t = await createTestDb();
  w = await setupPayoutWorld(t.db);
  await updateSetting(t.db, w.md.actor, 'loan.series', [{ concernCode: 'GRC', loanType: 'UNSECURED', prefix: 'PL-', nextNumber: 1, padding: 3 }]);
  await updateSetting(t.db, w.md.actor, 'approval.limits', { ohMaxPaise: '20000000' });
  const s = await insertTestEmiScheme(t.db, w.concernId, 'UNSECURED', CONFIG);
  const r = await submitEmiLoan(t.db, w.ops.actor, {
    customerId: w.customerId, loanType: 'UNSECURED', schemeId: s.schemeId, schemeVersion: 1, amountPaise: '10000000', tenureMonths: 12, vehicle: null, checklist: [],
  });
  const v = async () => (await t.db.select({ v: requests.version }).from(requests).where(eq(requests.id, r.requestId)))[0]!.v;
  await decideStep(t.db, w.oh.actor, { requestId: r.requestId, expectedVersion: await v(), decision: 'APPROVE' });
  const [proof] = await t.db.insert(documents).values({
    customerId: w.customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${w.customerId}/payout-proofs/${r.requestId}/${randomUUID()}.png`,
    sha256: 'b'.repeat(64), mime: 'image/png', sizeBytes: 10, uploadedBy: w.acc1.id,
  }).returning();
  const { payoutId } = await preparePayout(t.db, w.acc1.actor, {
    requestId: r.requestId, expectedVersion: await v(), purpose: 'LOAN_DISBURSAL', mode: 'BANK', sourceAccountId: w.bankAccountId,
    beneficiaryKycSecretId: w.bankSecretId, reference: 'UTR55554444', proofDocumentId: proof!.id,
  });
  const done = await t.db.transaction(async (tx) => {
    const [req] = await tx.select().from(requests).where(eq(requests.id, r.requestId));
    const { payouts } = await import('@mmgc/db');
    const [p] = await tx.select().from(payouts).where(eq(payouts.id, payoutId));
    return bookEmiLoan(tx as Tx, w.acc2.actor, { payout: p!, request: req!, businessDate: addDays(todayIST(), -10), referencePhotoKeys: [] });
  });
  loanId = done.loanId!;
});
afterAll(async () => { await t.drop(); });

describe('forecloseEmiLoan', () => {
  it('records the ₹1,000 foreclosure charge, pays exactly the quote, then closes the loan — refusing a stale total', async () => {
    const q = await quoteForeclosure(t.db, w.ops.actor, { loanId });
    // 10 days in, nothing due yet: principal ₹1,00,000 + EMI 1 interest ₹1,000 (TO_NEXT_EMI_DATE) + ₹1,000 charge.
    expect([q.principalPaise, q.interestPaise, q.feesPaise, q.chargePaise, q.totalPaise]).toEqual([10_000_000n, 100_000n, 0n, 100_000n, 10_200_000n]);
    await expect(forecloseEmiLoan(t.db, w.ops.actor, { loanId, expectedTotalPaise: '10199999', mode: 'BANK', reference: 'UTR1', proofDocumentId: null }))
      .rejects.toThrow(ConflictError);
    const r = await forecloseEmiLoan(t.db, w.ops.actor, { loanId, expectedTotalPaise: '10200000', mode: 'BANK', reference: 'UTR777777', proofDocumentId: null });
    expect(calls.payment).toEqual([{
      loanId, amountPaise: '10200000', mode: 'BANK', reference: 'UTR777777', proofDocumentId: null, excessChoice: null,
      expectedSplit: { interestPaise: '100000', penalPaise: '0', principalPaise: '10000000', feesPaise: '100000', excessPaise: '0' },
    }]);
    expect(calls.close).toEqual([{ loanId, asOf: todayIST(), reason: 'CLOSURE', closingRules: 'APPLY', adjustmentEventIds: [], paymentIds: [expect.any(String)], requestId: null }]);
    const [fee] = await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'FEE_CHARGE')));
    expect(fee).toMatchObject({ id: r.feeChargeEventId, principalPaise: 0n, interestPaise: 0n, payload: { feeKind: 'FORECLOSURE', amountPaise: '100000', instalmentNo: null } });
    const [posting] = await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.kind, 'FEE_CHARGE'), eq(ledgerTransactions.sourceId, fee!.id)));
    expect(posting).toMatchObject({ sourceType: 'loan_event', loanId });
  });

  it('a failure in the closing rolls the charge back too (one transaction)', async () => {
    const before = await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'FEE_CHARGE')));
    calls.failClose = true;
    // The quote now counts the recorded charge (charged once): total unchanged.
    await expect(forecloseEmiLoan(t.db, w.ops.actor, { loanId, expectedTotalPaise: '10200000', mode: 'CASH', reference: null, proofDocumentId: null })).rejects.toThrow('closing failed');
    expect(await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'FEE_CHARGE')))).toHaveLength(before.length);
  });
});
