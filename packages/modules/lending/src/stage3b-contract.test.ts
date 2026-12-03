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
    // Every track has landed (A, B, D, E): each type's terms come from its track, never a stub (their own tests cover them
    // against the database; here the empty transaction / unreadable data makes each one refuse in its own way).
    for (const type of ['LOAN_TOPUP', 'GOLD_PURCHASE', 'EMI_LOAN', 'CREDIT_REFUND']) {
      const failure = await lending.payoutTermsFor(tx, actor, req(type)).then(() => '', (e: unknown) => String(e));
      expect(failure, type).not.toMatch(/not implemented/);
    }
    // Track A landed: a CREDIT_REFUND's terms come from its (here unreadable) request data.
    await expect(lending.payoutTermsFor(tx, actor, req('CREDIT_REFUND'))).rejects.toThrow('refund request’s details could not be read');
    await expect(lending.payoutTermsFor(tx, actor, req('PAYMENT_REVERSAL'))).rejects.toThrow('This request has no payout.');
  });
  it('completes each purpose through its track, and refuses a purpose that is not the request type’s', async () => {
    const run = (type: string, purpose: string) =>
      lending.completePayout(tx, actor, { payout: pay(purpose), request: req(type), businessDate: '2026-12-01', referencePhotoKeys: [] });
    for (const [type, purpose] of [['LOAN_TOPUP', 'TOPUP'], ['GOLD_PURCHASE', 'GOLD_PURCHASE'], ['EMI_LOAN', 'LOAN_DISBURSAL']] as const) {
      const failure = await run(type, purpose).then(() => '', (e: unknown) => String(e));
      expect(failure, type).not.toMatch(/not implemented/);
    }
    await expect(run('CREDIT_REFUND', 'REFUND')).rejects.toThrow('refund request’s details could not be read');
    await expect(run('LOAN_TOPUP', 'LOAN_DISBURSAL')).rejects.toThrow('purpose does not match');
    expect(() => lending.bookedGoldLoan({ kind: 'REFUND_COMPLETED', loanId: null, ledgerTransactionId: 'x', creditEntryId: 'y' })).toThrow();
  });
});

describe('dues provider by loan type', () => {
  it('gold → the servicing engine (contracts part 2); EMI loan types → track E', async () => {
    expect(lending.duesProviderFor('GOLD')).toBe(lending.goldLoanDues);
    for (const t of ['UNSECURED', 'BIKE', 'CAR'] as const) expect(lending.duesProviderFor(t)).toBe(lending.emiLoanDues);
  });
});

describe('track services (signatures fixed by the contract; every track has landed)', () => {
  const services: Record<string, readonly string[]> = {
    a: ['quotePayment', 'takePayment', 'requestBackdatedPayment', 'requestPaymentReversal', 'reversePayment', 'listReceipts', 'customerCredit',
      'requestAdjustment', 'completeAdjustment', 'requestRefund', 'listImportedLoansWithoutScheme', 'assignImportedScheme', 'applyImportedScheme'],
    b: ['quoteTopUp', 'listTopUpEligible', 'requestTopUp', 'listRenewalsDue', 'quoteRenewal', 'requestRenewal', 'completeRenewal'],
    c: ['quotePartRelease', 'requestPartRelease', 'completePartRelease', 'quoteClosing', 'closeLoan', 'closeLoanInTx', 'startHandback', 'servicingReleaseGate'],
    d: ['startPurchase', 'quotePurchase', 'recordConsent', 'confirmConsent', 'submitPurchase', 'cancelPurchase', 'listPurchases', 'listStock'],
    e: ['submitEmiLoan', 'quoteForeclosure', 'listEmiOverdue', 'saveVehicle', 'setVehicleStatus'],
  };
  for (const [track, fns] of Object.entries(services)) {
    it(`track ${track.toUpperCase()}: exported and no longer a stub`, async () => {
      for (const fn of fns) {
        const f = (lending as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[fn];
        expect(typeof f, fn).toBe('function');
        const failure = await Promise.resolve().then(() => f!(tx, actor, {})).then(() => '', (e: unknown) => String(e));
        expect(failure, fn).not.toMatch(/not implemented/);
      }
    });
  }
});
