// H (3b integration): track F's auto-approval policies decide requests raised by track B's REAL services (the request
// data F reads — ltvAfterBps, lotId — is what B writes). A top-up the MD's TOP_UP policy approves skips the OH step and
// goes to the payout; a renewal the RENEWAL policy approves is COMPLETED at once (no payout step) and B's counter step
// completes it; a paused policy leaves the next request to people. Every threshold here is a TEST value.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, approvals, eq, loans, requests } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { pausePolicy, savePolicyVersion } from '@mmgc/workflow';
import type { PayoutWorld } from './test-support/payout-world';
import { TODAY, approveRate, bookTestLoan, daysAgo, setupTopUpWorld } from './test-support/topup-world';

const { completeRenewal, quoteRenewal, quoteTopUp, requestRenewal, requestTopUp } = await import('./index');

let t: TestDb;
let w: PayoutWorld;
let md2: TestStaff;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupTopUpWorld(t.db);
  md2 = await makeStaff(t.db, { roles: ['MD'], name: 'Second MD' });
  await approveRate(t.db, w, TODAY, 750_000n);
});
afterAll(async () => { await t?.drop(); });

const req = async (id: string) => (await t.db.select().from(requests).where(eq(requests.id, id)))[0]!;

describe('policies on B’s real requests', () => {
  it('TOP_UP policy approves a clean top-up (KYC ok, no overdue in 1 month, LTV and amount under the MD’s numbers); paused → people decide', async () => {
    const { policyId } = await savePolicyVersion(t.db, w.md.actor, {
      code: 'H_TOPUP', type: 'TOP_UP', reason: 'TEST policy for the integration',
      conditions: { type: 'TOP_UP', requireKycVerified: true, noOverdueMonths: 1, maxLtvAfterBps: 9_000, maxAmountPaise: '5000000' }, expectedVersion: 0,
    });
    // Booked 33 days ago: its first interest fell due 3 days ago, still inside the 7 grace days — nothing overdue.
    const { loanId } = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(33) });
    const q = await quoteTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000' });
    const r = await requestTopUp(t.db, w.ops.actor, { loanId, amountPaise: '1000000', expectedNetPayoutPaise: q.netPayoutPaise.toString() });
    const row = await req(r.requestId);
    expect(row).toMatchObject({ status: 'PENDING', currentStep: 'PAYOUT_PREPARE' });
    expect((row.data as { ltvAfterBps: number }).ltvAfterBps).toBeLessThanOrEqual(9_000);
    const [a] = await t.db.select().from(approvals).where(eq(approvals.requestId, r.requestId));
    expect(a).toMatchObject({ policyCode: 'H_TOPUP', policyVersion: 1 });

    await pausePolicy(t.db, md2.actor, { policyId, reason: 'TEST: paused by another MD' });
    const other = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(33) });
    const q2 = await quoteTopUp(t.db, w.ops.actor, { loanId: other.loanId, amountPaise: '1000000' });
    const r2 = await requestTopUp(t.db, w.ops.actor, { loanId: other.loanId, amountPaise: '1000000', expectedNetPayoutPaise: q2.netPayoutPaise.toString() });
    expect(await req(r2.requestId)).toMatchObject({ status: 'PENDING', currentStep: 'OH_APPROVAL' });
  });

  it('RENEWAL policy approves a renewal on the same gold → COMPLETED at once; B’s counter step then renews it (new loan, old CLOSED)', async () => {
    await savePolicyVersion(t.db, w.md.actor, {
      code: 'H_RENEW', type: 'RENEWAL', reason: 'TEST policy for the integration', conditions: { type: 'RENEWAL', cleanHistoryMonths: 1, maxLtvBps: 9_000 }, expectedVersion: 0,
    });
    const loan = await bookTestLoan(t.db, w, { amountPaise: 6_000_000n, loanDate: daysAgo(33) });
    const q = await quoteRenewal(t.db, w.ops.actor, { loanId: loan.loanId });
    const o = q.schemes.find((s) => s.schemeId === w.scheme.schemeId)!;
    const r = await requestRenewal(t.db, w.ops.actor, {
      loanId: loan.loanId, schemeId: o.schemeId, schemeVersion: o.schemeVersion, schemeChoiceReason: null, expectedRequiredPaymentPaise: o.requiredPaymentPaise.toString(),
    });
    const row = await req(r.requestId);
    expect(row.status).toBe('COMPLETED');
    expect((row.data as { lotId: string }).lotId).toBe(loan.lotId);
    const done = await completeRenewal(t.db, w.ops.actor, {
      requestId: r.requestId, expectedPaymentPaise: o.requiredPaymentPaise.toString(),
      payment: o.requiredPaymentPaise > 0n ? { mode: 'CASH', reference: null, proofDocumentId: null } : null,
    });
    const [old] = await t.db.select({ status: loans.status }).from(loans).where(eq(loans.id, loan.loanId));
    expect(old!.status).toBe('CLOSED');
    const [fresh] = await t.db.select().from(loans).where(and(eq(loans.id, done.newLoanId), eq(loans.renewedFromLoanId, loan.loanId)));
    expect(fresh).toMatchObject({ status: 'OPEN', goldLotId: loan.lotId });
  });
});
