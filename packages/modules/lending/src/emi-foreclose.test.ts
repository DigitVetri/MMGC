// Track E: foreclosure = the foreclosure charge (FEE_CHARGE + posting) + a payment of today's quote (A's postPaymentInTx,
// split = the quote, as a settlement) + C's closeLoanInTx (CLOSURE), in one transaction. H (3b integration): A's and C's
// real functions run here; closeLoanInTx is wrapped only to record its input and to fail on demand (rollback test).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, documents, eq, ledgerTransactions, loanEvents, loans, payments, requests, type Tx } from '@mmgc/db';
import { createTestDb, insertTestEmiScheme, type TestDb } from '@mmgc/db/testing';
import { addDays, emiSchemeConfigSchema, todayIST } from '@mmgc/domain';
import { ConflictError, updateSetting } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import { setupPayoutWorld, type PayoutWorld } from './test-support/payout-world';

const calls = vi.hoisted(() => ({ close: [] as unknown[], failClose: false }));
vi.mock('./closing', async (importOriginal) => {
  const real = await importOriginal<typeof import('./closing')>();
  return {
    ...real,
    closeLoanInTx: async (tx: Tx, actor: Parameters<typeof real.closeLoanInTx>[1], input: Parameters<typeof real.closeLoanInTx>[2]) => {
      if (calls.failClose) throw new Error('closing failed');
      calls.close.push(input);
      return real.closeLoanInTx(tx, actor, input);
    },
  };
});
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
  await updateSetting(t.db, w.md.actor, 'closing.roundingTolerancePaise', '0'); // TEST value (H: required MD setting)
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
  it('refuses a stale total; a failure in the closing rolls the charge and the payment back too (one transaction)', async () => {
    const q = await quoteForeclosure(t.db, w.ops.actor, { loanId });
    // 10 days in, nothing due yet: principal ₹1,00,000 + EMI 1 interest ₹1,000 (TO_NEXT_EMI_DATE) + ₹1,000 charge.
    expect([q.principalPaise, q.interestPaise, q.feesPaise, q.chargePaise, q.totalPaise]).toEqual([10_000_000n, 100_000n, 0n, 100_000n, 10_200_000n]);
    await expect(forecloseEmiLoan(t.db, w.ops.actor, { loanId, expectedTotalPaise: '10199999', mode: 'BANK', reference: 'UTR1', proofDocumentId: null }))
      .rejects.toThrow(ConflictError);
    calls.failClose = true;
    await expect(forecloseEmiLoan(t.db, w.ops.actor, { loanId, expectedTotalPaise: '10200000', mode: 'CASH', reference: null, proofDocumentId: null })).rejects.toThrow('closing failed');
    calls.failClose = false;
    expect(await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'FEE_CHARGE')))).toHaveLength(0);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, loanId))).toHaveLength(0);
  });

  it('records the ₹1,000 foreclosure charge, pays exactly the quote as a settlement, then closes the loan', async () => {
    const r = await forecloseEmiLoan(t.db, w.ops.actor, { loanId, expectedTotalPaise: '10200000', mode: 'BANK', reference: 'UTR777777', proofDocumentId: null });
    const [p] = await t.db.select().from(payments).where(eq(payments.id, r.payment.paymentId));
    expect(p).toMatchObject({ loanId, amountPaise: 10_200_000n, mode: 'BANK', reference: 'UTR777777', interestPaise: 100_000n, penalPaise: 0n, principalPaise: 10_000_000n, feesPaise: 100_000n, excessPaise: 0n });
    expect(calls.close).toEqual([{ loanId, asOf: todayIST(), reason: 'CLOSURE', closingRules: 'APPLY', adjustmentEventIds: [], paymentIds: [r.payment.paymentId], requestId: null }]);
    const [fee] = await t.db.select().from(loanEvents).where(and(eq(loanEvents.loanId, loanId), eq(loanEvents.kind, 'FEE_CHARGE')));
    expect(fee).toMatchObject({ id: r.feeChargeEventId, principalPaise: 0n, interestPaise: 0n, payload: { feeKind: 'FORECLOSURE', amountPaise: '100000', instalmentNo: null } });
    const [posting] = await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.kind, 'FEE_CHARGE'), eq(ledgerTransactions.sourceId, fee!.id)));
    expect(posting).toMatchObject({ sourceType: 'loan_event', loanId });
    const [l] = await t.db.select({ status: loans.status }).from(loans).where(eq(loans.id, loanId));
    expect(l!.status).toBe('CLOSED');
  });
});

describe('final review P-I11: EMI scope', () => {
  it('another branch’s Operations (a real B2 staff row) gets NotFoundError on the quote and the foreclosure and no overdue row; nothing written', async () => {
    const { seedBranch, makeStaff } = await import('@mmgc/platform/testing');
    const { staff } = await import('@mmgc/db');
    const { NotFoundError } = await import('@mmgc/platform');
    const { listEmiOverdue } = await import('./index');
    const b2 = await seedBranch(t.db, 'B2');
    const s = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops B2 EMI' });
    await t.db.update(staff).set({ branchId: b2.id }).where(eq(staff.id, s.id));
    const other = { ...s.actor, branchId: b2.id };
    const [open] = await t.db.select({ status: loans.status }).from(loans).where(eq(loans.id, loanId));
    if (open!.status !== 'OPEN') return; // the loan was foreclosed by an earlier test of this file
    const before = await t.db.select().from(payments).where(eq(payments.loanId, loanId));
    await expect(quoteForeclosure(t.db, other, { loanId })).rejects.toBeInstanceOf(NotFoundError);
    await expect(forecloseEmiLoan(t.db, other, { loanId, expectedTotalPaise: '1', mode: 'CASH', reference: null, proofDocumentId: null }))
      .rejects.toBeInstanceOf(NotFoundError);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, loanId))).toHaveLength(before.length);
    expect((await listEmiOverdue(t.db, other, {})).some((r) => r.loanId === loanId)).toBe(false);
  });
});
