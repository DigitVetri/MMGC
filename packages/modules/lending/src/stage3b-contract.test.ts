// Stage 3b contracts in @mmgc/lending: the payout dispatcher routes each purpose + request type to its track, the dues
// provider routes by loan type, and every track service exists with its owner's stub (bodies replaced by the tracks).
import { describe, expect, it } from 'vitest';
import * as lending from './index';
import type { PayoutRecord, RequestRecord } from './types-3b';

const tx = {} as never;
const actor = { staffId: 's', roles: ['ACCOUNTS'], branchId: 'b', ip: null } as const;
const req = (type: string) => ({ id: 'r', type, customerId: 'c', amountPaise: 1n, data: {} }) as unknown as RequestRecord;
const pay = (purpose: string) => ({ id: 'p', purpose }) as unknown as PayoutRecord;

describe('payout purpose dispatcher', () => {
  it('asks each 3b type’s track for its payout terms', async () => {
    for (const [type, track] of [['LOAN_TOPUP', 'b'], ['GOLD_PURCHASE', 'd'], ['EMI_LOAN', 'e'], ['CREDIT_REFUND', 'a']] as const) {
      await expect(lending.payoutTermsFor(tx, actor, req(type)), type).rejects.toThrow(`not implemented: 3b-${track}`);
    }
    await expect(lending.payoutTermsFor(tx, actor, req('PAYMENT_REVERSAL'))).rejects.toThrow('This request has no payout.');
  });
  it('completes each purpose through its track, and refuses a purpose that is not the request type’s', async () => {
    const run = (type: string, purpose: string) =>
      lending.completePayout(tx, actor, { payout: pay(purpose), request: req(type), businessDate: '2026-12-01', referencePhotoKeys: [] });
    await expect(run('LOAN_TOPUP', 'TOPUP')).rejects.toThrow('not implemented: 3b-b (completeTopUp)');
    await expect(run('GOLD_PURCHASE', 'GOLD_PURCHASE')).rejects.toThrow('not implemented: 3b-d (completePurchase)');
    await expect(run('EMI_LOAN', 'LOAN_DISBURSAL')).rejects.toThrow('not implemented: 3b-e (bookEmiLoan)');
    await expect(run('CREDIT_REFUND', 'REFUND')).rejects.toThrow('not implemented: 3b-a (completeRefund)');
    await expect(run('LOAN_TOPUP', 'LOAN_DISBURSAL')).rejects.toThrow('purpose does not match');
    expect(() => lending.bookedGoldLoan({ kind: 'REFUND_COMPLETED', loanId: null, ledgerTransactionId: 'x', creditEntryId: 'y' })).toThrow();
  });
});

describe('dues provider by loan type', () => {
  it('gold → the servicing engine (contracts part 2); EMI loan types → track E', async () => {
    expect(lending.duesProviderFor('GOLD')).toBe(lending.goldLoanDues);
    for (const t of ['UNSECURED', 'BIKE', 'CAR'] as const) expect(lending.duesProviderFor(t)).toBe(lending.emiLoanDues);
    await expect(lending.emiLoanDues(tx, 'l', '2026-12-01')).rejects.toThrow('not implemented: 3b-e');
  });
});

describe('track stubs (signatures fixed; bodies are the tracks’)', () => {
  const stubs: Record<string, readonly string[]> = {
    a: ['quotePayment', 'takePayment', 'requestBackdatedPayment', 'requestPaymentReversal', 'reversePayment', 'listReceipts', 'customerCredit',
      'requestAdjustment', 'completeAdjustment', 'requestRefund', 'listImportedLoansWithoutScheme', 'assignImportedScheme', 'applyImportedScheme'],
    b: ['quoteTopUp', 'listTopUpEligible', 'requestTopUp', 'listRenewalsDue', 'quoteRenewal', 'requestRenewal', 'completeRenewal'],
    d: ['startPurchase', 'quotePurchase', 'recordConsent', 'confirmConsent', 'submitPurchase', 'cancelPurchase', 'listPurchases', 'listStock'],
    e: ['submitEmiLoan', 'quoteForeclosure', 'listEmiOverdue', 'saveVehicle', 'setVehicleStatus'],
  };
  it('track C is implemented (part release, closing, hand-back): the signatures are still exported', () => {
    for (const fn of ['quotePartRelease', 'requestPartRelease', 'completePartRelease', 'quoteClosing', 'closeLoan', 'closeLoanInTx', 'startHandback', 'servicingReleaseGate']) {
      expect(typeof (lending as unknown as Record<string, unknown>)[fn], fn).toBe('function');
    }
  });
  for (const [track, fns] of Object.entries(stubs)) {
    it(`track ${track.toUpperCase()}`, async () => {
      for (const fn of fns) {
        const f = (lending as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[fn];
        expect(typeof f, fn).toBe('function');
        await expect(f!(tx, actor, {}), fn).rejects.toThrow(`not implemented: 3b-${track} (${fn})`);
      }
    });
  }
});
