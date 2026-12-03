// Final review P-I11 (real DB): permission and branch refusals of the 3b counter services are typed and write nothing.
// The second branch's person is a REAL staff row of branch B2 (not an actor with a made-up branch id). OH, Accounts and
// MD are all-branch roles (platform ALL_BRANCH_ROLES), so the branch-bound case is Operations.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, loanEvents, loans, payments, requests, staff } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ForbiddenError, NotFoundError, type Actor } from '@mmgc/platform';
import { makeStaff, seedBranch } from '@mmgc/platform/testing';
import { closeLoan, quoteClosing } from './closing';
import { creditPanel, customerCredit, requestAdjustment, requestRefund } from './credit';
import { completePartRelease, partReleaseView, quotePartRelease, requestPartRelease } from './part-release';
import { listRenewalsDue } from './renewal';
import { bookedLoan, setupClosingWorld, type ClosingWorld } from './test-support/closing-world';

let t: TestDb;
let w: ClosingWorld;
let opsB2: Actor;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupClosingWorld(t.db);
  const b2 = await seedBranch(t.db, 'B2');
  const s = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops Branch Two' });
  await t.db.update(staff).set({ branchId: b2.id }).where(eq(staff.id, s.id));
  opsB2 = { ...s.actor, branchId: b2.id };
});
afterAll(async () => { await t?.drop(); });

const requestsOf = async (loanId: string) => t.db.select().from(requests).where(eq(requests.loanId, loanId));
const eventsOf = async (loanId: string) => t.db.select({ kind: loanEvents.kind }).from(loanEvents).where(eq(loanEvents.loanId, loanId));

describe('closing', () => {
  it('Accounts (no closing.request) → ForbiddenError; another branch’s Operations → NotFoundError; nothing written', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const total = (await quoteClosing(t.db, w.ops.actor, { loanId: l.loanId })).totalPaise.toString();
    const input = { loanId: l.loanId, expectedTotalPaise: total, mode: 'CASH', reference: null };
    await expect(closeLoan(t.db, w.acc1.actor, input)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(closeLoan(t.db, opsB2, input)).rejects.toBeInstanceOf(NotFoundError);
    await expect(quoteClosing(t.db, w.acc1.actor, { loanId: l.loanId })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(quoteClosing(t.db, opsB2, { loanId: l.loanId })).rejects.toBeInstanceOf(NotFoundError);
    expect((await eventsOf(l.loanId)).map((e) => e.kind)).toEqual(['DISBURSAL']);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toEqual([]);
    expect((await t.db.select({ s: loans.status }).from(loans).where(eq(loans.id, l.loanId)))[0]!.s).toBe('OPEN');
  });
});

describe('part release', () => {
  it('quote / request / view / complete: Accounts → ForbiddenError, another branch’s Operations → NotFoundError; no request', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const pick = { loanId: l.loanId, jewelIds: [l.chainId] };
    await expect(quotePartRelease(t.db, w.acc1.actor, pick)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(quotePartRelease(t.db, opsB2, pick)).rejects.toBeInstanceOf(NotFoundError);
    await expect(requestPartRelease(t.db, w.acc1.actor, pick)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requestPartRelease(t.db, opsB2, pick)).rejects.toBeInstanceOf(NotFoundError);
    await expect(partReleaseView(t.db, opsB2, l.loanId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await requestsOf(l.loanId)).toEqual([]);
    // A real request of this branch cannot be completed from the other branch.
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, pick);
    const complete = { requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: [`vault/gold-lots/${l.lotId}/part-release/${requestId}/${crypto.randomUUID()}.jpg`] };
    await expect(completePartRelease(t.db, w.acc1.actor, complete)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(completePartRelease(t.db, opsB2, complete)).rejects.toBeInstanceOf(NotFoundError);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toEqual([]);
  });
});

describe('customer credit', () => {
  it('adjustment request and the credit card: another branch’s Operations → NotFoundError; refund: Operations (no credit.refund.request) → ForbiddenError', async () => {
    const l = await bookedLoan(t.db, w, 5);
    await expect(requestAdjustment(t.db, opsB2, { toLoanId: l.loanId, amountPaise: '1000', reason: 'Use the credit' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(creditPanel(t.db, opsB2, w.customerId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(customerCredit(t.db, opsB2, w.customerId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(requestRefund(t.db, w.ops.actor, { customerId: w.customerId, concernId: w.concernId, amountPaise: '1000', mode: 'BANK', reason: 'Refund it' }))
      .rejects.toBeInstanceOf(ForbiddenError);
    expect(await t.db.select().from(requests).where(and(eq(requests.customerId, w.customerId), eq(requests.type, 'CREDIT_ADJUSTMENT')))).toEqual([]);
  });
});

describe('renewals due', () => {
  it('another branch’s Operations sees none of this branch’s loans; Accounts (no renewal.request) → ForbiddenError', async () => {
    const l = await bookedLoan(t.db, w, 400);
    expect((await listRenewalsDue(t.db, opsB2, {})).some((r) => r.loanId === l.loanId)).toBe(false);
    await expect(listRenewalsDue(t.db, w.acc1.actor, {})).rejects.toBeInstanceOf(ForbiddenError);
  });
});
