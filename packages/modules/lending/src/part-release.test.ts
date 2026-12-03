// Track C (real DB): part release — quote, request (placeholder OH chain), completion in one transaction, the Stage 4
// lot change and the release gate. H: the payment stand-in passes through to A's real postPaymentInTx.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  and, auditLog, customerEvents, documentJobs, eq, goldLotChanges, goldLots, jewels, loanEvents, payments, requests, type Tx,
} from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { servicingDues, parseStoredSchemeConfig, todayIST } from '@mmgc/domain';
import { TEST_SCHEME_CONFIG_V2_MMGC } from '@mmgc/db/testing';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@mmgc/platform';
import { makeStaff, seedBranch } from '@mmgc/platform/testing';
import { staff } from '@mmgc/db';
import { decideStep } from '@mmgc/workflow';
import { fakePostPaymentInTx } from './test-support/fake-payment';
import { TINY_PNG, fakeS3, putKeys, uploadedPartReleasePhoto } from './test-support/part-release-photo';
import { bookedLoan, freezeLot, loanLedgerNet, setupClosingWorld, type ClosingWorld } from './test-support/closing-world';
import { engineVsLedger, trialBalanceZero } from './test-support/payments-world';

vi.mock('./payments', async (importOriginal) => ({ ...(await importOriginal<typeof import('./payments')>()), postPaymentInTx: fakePostPaymentInTx }));
const {
  completePartRelease, partReleaseRequestLoan, partReleaseView, quotePartRelease, requestPartRelease, servicingReleaseGate, uploadPartReleasePhoto,
} = await import('./index');

let t: TestDb;
let w: ClosingWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupClosingWorld(t.db);
});
afterAll(async () => { await t?.drop(); });

const photo = (lotId: string, requestId: string) => `vault/gold-lots/${lotId}/part-release/${requestId}/${randomUUID()}.jpg`;
async function approve(requestId: string) {
  const [r] = await t.db.select({ version: requests.version }).from(requests).where(eq(requests.id, requestId));
  await decideStep(t.db, w.oh.actor, { requestId, expectedVersion: r!.version, decision: 'APPROVE' });
}

describe('quotePartRelease (provisional answer 1.4)', () => {
  it('releasing the chain of a loan booked 5 days ago needs ₹50,450 (worked example), live as jewels are ticked', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const q = await quotePartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    // Ring kept: 8 g × ₹7,200 = ₹57,600; smallest of 75% (₹43,200) and 8 g × ₹5,000 (₹40,000) = ₹40,000 allowed.
    // ₹90,000 − ₹40,000 = ₹50,000 + 5 days' interest ₹450 first = ₹50,450; LTV after 40,000 / 57,600 = 69.44%.
    expect(q).toMatchObject({
      ok: true, refusal: null, jewelIds: [l.chainId], keptJewelIds: [l.ringId], rateDate: todayIST(), keptEligiblePaise: 4_000_000n,
      principalReductionPaise: 5_000_000n, requiredPaymentPaise: 5_045_000n, principalAfterPaise: 4_000_000n, ltvAfterBps: 6944,
      remainingNetMg: 8_000, remainingValuePaise: 5_760_000n,
    });
    expect(q.split).toEqual({ interestPaise: 45_000n, penalPaise: 0n, principalPaise: 5_000_000n });
    const ring = await quotePartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.ringId] });
    expect(ring.requiredPaymentPaise).toBe(3_045_000n);
  });
  it('every jewel ticked is a closing (NOTHING_KEPT), a jewel of another lot is refused', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const q = await quotePartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId, l.ringId] });
    expect(q).toMatchObject({ ok: false, refusal: 'NOTHING_KEPT', requiredPaymentPaise: 0n });
    expect(q.explain.join(' ')).toMatch(/closing the loan/);
    await expect(requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId, l.ringId] })).rejects.toThrow(/closing the loan/);
    const other = await bookedLoan(t.db, w, 5);
    await expect(quotePartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [other.chainId] })).rejects.toThrow(/not in this loan/);
  });
  it('needs partRelease.request (Accounts cannot quote it)', async () => {
    const l = await bookedLoan(t.db, w, 5);
    await expect(quotePartRelease(t.db, w.acc1.actor, { loanId: l.loanId, jewelIds: [l.chainId] })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('part release: request → approval → completion', () => {
  it('raises LOAN_PART_RELEASE with the quote, approved by an OH, completed at the counter in one transaction', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId], expectedRequiredPaise: '5045000' });
    const [r] = await t.db.select().from(requests).where(eq(requests.id, requestId));
    expect(r).toMatchObject({ type: 'LOAN_PART_RELEASE', status: 'PENDING', loanId: l.loanId, amountPaise: null });
    expect(r!.data).toMatchObject({ jewelIds: [l.chainId], keptJewelIds: [l.ringId], requiredPaymentPaise: '5045000', lotId: l.lotId });
    // Not yet approved: refused.
    await expect(completePartRelease(t.db, w.ops.actor, { requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: [photo(l.lotId, requestId)] }))
      .rejects.toThrow(/not approved/);
    await approve(requestId);
    expect((await partReleaseView(t.db, w.ops.actor, l.loanId)).request).toMatchObject({ id: requestId, status: 'COMPLETED' });

    const keys = [await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId)];
    const done = await completePartRelease(t.db, w.ops.actor, { requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: keys });
    expect(done.paymentId).not.toBeNull();
    // Payment split = the requirement's; PART_RELEASE event after it; Stage 4 lot change; jewels released; new reference.
    const evs = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, l.loanId));
    expect(evs.map((e) => e.kind)).toEqual(['DISBURSAL', 'PAYMENT', 'PART_RELEASE']);
    expect(evs[2]!.payload).toMatchObject({ requestId, releasedJewelIds: [l.chainId], keptJewelIds: [l.ringId], goldLotChangeId: done.lotChangeId, rule: 'REMAINING_WITHIN_SCHEME_ELIGIBILITY' });
    const [change] = await t.db.select().from(goldLotChanges).where(eq(goldLotChanges.id, done.lotChangeId));
    // Lot reference 20.500 g gross / 20.000 g net less the chain 12.500 / 12.000 = 8.000 / 8.000.
    expect(change).toMatchObject({ kind: 'PART_RELEASE', referenceGrossBeforeMg: 20_500, referenceGrossAfterMg: 8_000, referenceNetBeforeMg: 20_000, referenceNetAfterMg: 8_000, requestId, jewelIds: [l.chainId] });
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, l.lotId));
    expect(lot).toMatchObject({ referenceGrossMg: 8_000, referenceNetMg: 8_000, referencePhotoKeys: keys, status: 'UNDER_LOAN' });
    const js = await t.db.select().from(jewels).where(eq(jewels.goldLotId, l.lotId));
    expect(js.find((j) => j.id === l.chainId)).toMatchObject({ releasedByRequestId: requestId });
    expect(js.find((j) => j.id === l.chainId)!.releasedAt).not.toBeNull();
    expect(js.find((j) => j.id === l.ringId)!.releasedAt).toBeNull();
    // What is left: principal ₹40,000 (the engine), books still match the engine.
    const loanEvs = evs.map((e) => ({ ...e }));
    expect(servicingDues(loanEvs, parseStoredSchemeConfig(TEST_SCHEME_CONFIG_V2_MMGC), todayIST()).principalPaise).toBe(4_000_000n);
    expect(await loanLedgerNet(t.db, l.loanId)).toBe(4_000_000n);
    expect(await t.db.select().from(documentJobs).where(and(eq(documentJobs.sourceId, done.partReleaseEventId), eq(documentJobs.kind, 'PART_RELEASE_SLIP')))).toHaveLength(1);
    expect(await t.db.select().from(customerEvents).where(and(eq(customerEvents.entityId, l.loanId), eq(customerEvents.kind, 'LOAN_PART_RELEASED')))).toHaveLength(1);
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, l.loanId), eq(auditLog.action, 'loan.part_released')))).toHaveLength(1);

    // The release gate (Stage 4 custodyReleaseGate): the chain may leave to the customer; nothing else, no other purpose.
    const gate = (jewelIds: string[] | null, purpose: 'RETURN_TO_CUSTOMER' | 'TRANSFER' = 'RETURN_TO_CUSTOMER') =>
      t.db.transaction((tx) => servicingReleaseGate(tx as Tx, { lotId: l.lotId, purpose, jewelIds }));
    expect(await gate(null)).toEqual({ requestId, jewelIds: [l.chainId] });
    expect(await gate([l.chainId])).toEqual({ requestId, jewelIds: [l.chainId] });
    expect(await gate([l.ringId])).toBeNull();
    expect(await gate(null, 'TRANSFER')).toBeNull();

    // A replay completes nothing twice.
    await expect(completePartRelease(t.db, w.ops.actor, { requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: keys }))
      .rejects.toBeInstanceOf(ConflictError);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toHaveLength(1);
  });

  it('a frozen lot releases nothing (hard block): the request and the completion are refused', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    await approve(requestId);
    const key = await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId);
    await freezeLot(t.db, w, l.lotId);
    await expect(requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.ringId] })).rejects.toThrow(/frozen/);
    await expect(completePartRelease(t.db, w.ops.actor, { requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: [key] }))
      .rejects.toThrow(/frozen/);
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toHaveLength(0);
    const [chain] = await t.db.select().from(jewels).where(eq(jewels.id, l.chainId));
    expect(chain!.releasedAt).toBeNull();
  });

  it('a payment and a part release at the same time: exactly one goes through, the other sees the amount move (ConflictError), never half done', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    await approve(requestId);
    const key = await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId);
    const pay = t.db.transaction((tx) => fakePostPaymentInTx(tx as Tx, w.acc1.actor, {
      loanId: l.loanId, amountPaise: '45000', mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: null,
      expectedSplit: { interestPaise: '45000', penalPaise: '0', principalPaise: '0', feesPaise: '0', excessPaise: '0' },
    }));
    const release = completePartRelease(t.db, w.ops.actor, { requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: [key] });
    const [p, r] = await Promise.allSettled([pay, release]);
    // Whichever takes the loan first moves the other's figures: the ₹450 interest is paid either way, once.
    expect([p, r].filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(([p, r].find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    const released = (await t.db.select().from(jewels).where(eq(jewels.id, l.chainId)))[0]!.releasedAt !== null;
    const evs = await t.db.select({ kind: loanEvents.kind }).from(loanEvents).where(eq(loanEvents.loanId, l.loanId));
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toHaveLength(1);
    if (r.status === 'fulfilled') {
      expect(released).toBe(true);
      expect(evs.map((e) => e.kind)).toEqual(['DISBURSAL', 'PAYMENT', 'PART_RELEASE']);
      expect(await loanLedgerNet(t.db, l.loanId)).toBe(4_000_000n);
    } else {
      expect(released).toBe(false);
      expect(evs.map((e) => e.kind)).toEqual(['DISBURSAL', 'PAYMENT']);
      expect(await t.db.select().from(goldLotChanges).where(and(eq(goldLotChanges.lotId, l.lotId), eq(goldLotChanges.kind, 'PART_RELEASE')))).toHaveLength(0);
      expect(await loanLedgerNet(t.db, l.loanId)).toBe(9_000_000n);
    }
    const cmp = await engineVsLedger(t.db, l.loanId);
    expect(cmp.ledger).toEqual(cmp.engine);
    expect(await trialBalanceZero(t.db)).toBe(true);
  });

  it('a loan with a request already waiting refuses a second one', async () => {
    const l = await bookedLoan(t.db, w, 5);
    await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    await expect(requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.ringId] })).rejects.toBeInstanceOf(ConflictError);
    expect(await t.db.select().from(requests).where(and(eq(requests.loanId, l.loanId), eq(requests.type, 'LOAN_PART_RELEASE')))).toHaveLength(1);
  });
});

describe('final review P-I1: the reference photos must be this part release’s own uploads', () => {
  const complete = (requestId: string, keys: string[]) =>
    completePartRelease(t.db, w.ops.actor, { requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: keys });
  async function nothingDone(loanId: string, lotId: string, chainId: string) {
    expect(await t.db.select().from(payments).where(eq(payments.loanId, loanId))).toHaveLength(0);
    expect((await t.db.select().from(jewels).where(eq(jewels.id, chainId)))[0]!.releasedAt).toBeNull();
    expect(await t.db.select().from(goldLotChanges).where(and(eq(goldLotChanges.lotId, lotId), eq(goldLotChanges.kind, 'PART_RELEASE')))).toHaveLength(0);
  }

  it('refuses another lot’s key, another request’s key, a key never uploaded and a duplicate key ("Take the photo again")', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    await approve(requestId);
    const own = await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId);

    // (a) another lot's key (uploaded for that lot's own part release).
    const other = await bookedLoan(t.db, w, 5);
    const o = await requestPartRelease(t.db, w.ops.actor, { loanId: other.loanId, jewelIds: [other.chainId] });
    await approve(o.requestId);
    const otherLotKey = await uploadedPartReleasePhoto(t.db, w.ops.actor, o.requestId);
    // (b) another request's key on the same lot (well formed, under this lot, never uploaded for this request).
    const otherRequestKey = photo(l.lotId, o.requestId);
    // (c) a key of this request that was never uploaded.
    const neverUploaded = photo(l.lotId, requestId);
    for (const keys of [[otherLotKey], [otherRequestKey], [neverUploaded], [own, own]]) {
      const e = await complete(requestId, keys).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as Error).message).toMatch(/Take the photo again/);
    }
    await nothingDone(l.loanId, l.lotId, l.chainId);
    // The request's own upload completes it.
    await expect(complete(requestId, [own])).resolves.toMatchObject({ paymentId: expect.any(String) });
  });

  it('uploadPartReleasePhoto: not approved → 409, another branch → 404, wrong bytes → 400; the stored key is the request’s', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    process.env.S3_BUCKET_FILES ??= 'test-files';
    const up = (actor: typeof w.ops.actor, bytes: Uint8Array = TINY_PNG) => uploadPartReleasePhoto(t.db, fakeS3, actor, { requestId, file: { bytes } });
    await expect(up(w.ops.actor)).rejects.toBeInstanceOf(ConflictError);
    await approve(requestId);
    // A real Operations staff member of a second branch.
    const b2 = await seedBranch(t.db, 'B2');
    const opsB2 = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops B2' });
    await t.db.update(staff).set({ branchId: b2.id }).where(eq(staff.id, opsB2.id));
    const before = putKeys.length;
    await expect(up({ ...opsB2.actor, branchId: b2.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(up(w.ops.actor, new Uint8Array([1, 2, 3, 4]))).rejects.toBeInstanceOf(ValidationError);
    expect(putKeys.length).toBe(before);
    const { key } = await up(w.ops.actor);
    expect(key.startsWith(`vault/gold-lots/${l.lotId}/part-release/${requestId}/`)).toBe(true);
    expect(putKeys.at(-1)).toBe(key);
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.entityId, requestId), eq(auditLog.action, 'part_release.photo_uploaded')))).toHaveLength(1);
    // Final review P-M9: the request → loan lookup is scoped too (another branch's staff get nothing).
    expect(await partReleaseRequestLoan(t.db, w.ops.actor, requestId)).toBe(l.loanId);
    expect(await partReleaseRequestLoan(t.db, { ...opsB2.actor, branchId: b2.id }, requestId)).toBeNull();
    expect(await partReleaseRequestLoan(t.db, w.ops.actor, 'not-a-uuid')).toBeNull();
  });
});

describe('final review C-4: a part-release payment is not reversed once the jewels are released', () => {
  it('the reversal of the payment made for the release is refused (raising it and carrying it out); the jewels stay released', async () => {
    const { requestPaymentReversal, reversePayment, PAYMENT_MESSAGES } = await import('./payments');
    const l = await bookedLoan(t.db, w, 5);
    // An earlier ordinary payment, reversal raised before the part release (allowed then), carried out after it.
    const early = await t.db.transaction((tx) => fakePostPaymentInTx(tx as Tx, w.acc1.actor, {
      loanId: l.loanId, amountPaise: '45000', mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: null,
      expectedSplit: { interestPaise: '45000', penalPaise: '0', principalPaise: '0', feesPaise: '0', excessPaise: '0' },
    }));
    const earlyRev = await requestPaymentReversal(t.db, w.oh.actor, { paymentId: early.paymentId, reason: 'Bounced' });
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    await approve(requestId);
    const done = await completePartRelease(t.db, w.ops.actor, {
      requestId, expectedRequiredPaise: '5000000', payment: { mode: 'CASH' }, referencePhotoKeys: [await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId)],
    });
    expect(done.paymentId).not.toBeNull();
    await expect(requestPaymentReversal(t.db, w.oh.actor, { paymentId: done.paymentId!, reason: 'The UPI payment bounced' }))
      .rejects.toThrow(PAYMENT_MESSAGES.reverseReleased);
    const [er] = await t.db.select({ version: requests.version }).from(requests).where(eq(requests.id, earlyRev.requestId));
    await decideStep(t.db, w.md.actor, { requestId: earlyRev.requestId, expectedVersion: er!.version, decision: 'APPROVE' });
    await expect(reversePayment(t.db, w.oh.actor, { requestId: earlyRev.requestId })).rejects.toThrow(PAYMENT_MESSAGES.reverseReleased);
    const [p] = await t.db.select().from(payments).where(eq(payments.id, early.paymentId));
    expect(p!.reversedByRequestId).toBeNull();
  });
});

describe('final review C-2: a part release and a purchase of the same loan’s gold never overlap', () => {
  it('an approved part release not yet done at the counter (or one waiting) blocks starting a purchase of the loan’s gold', async () => {
    const { startPurchase, PURCHASE_GOLD_MESSAGES } = await import('./purchase');
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    await expect(startPurchase(t.db, w.ops.actor, { source: 'LOAN_LOT', customerId: w.customerId, loanId: l.loanId }))
      .rejects.toThrow(PURCHASE_GOLD_MESSAGES.partReleaseInFlight);
    await approve(requestId);
    await expect(startPurchase(t.db, w.ops.actor, { source: 'LOAN_LOT', customerId: w.customerId, loanId: l.loanId }))
      .rejects.toThrow(PURCHASE_GOLD_MESSAGES.partReleaseInFlight);
  });

  it('a purchase in progress blocks raising a part release and completing an approved one (nothing released)', async () => {
    const { PURCHASE_IN_FLIGHT_MESSAGE } = await import('./part-release');
    const { goldPurchases: gp, sql: q } = await import('@mmgc/db');
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    await approve(requestId);
    // The purchase as if its start had slipped past the start guard (DB guards bypassed for this test row only).
    await t.db.transaction(async (tx) => {
      await tx.execute(q`SET LOCAL session_replication_role = replica`);
      await tx.insert(gp).values({
        ref: `PUR${String(Math.floor(Math.random() * 900_000) + 100_000)}`, customerId: w.customerId, branchId: w.branchId, source: 'LOAN_LOT',
        sourceLoanId: l.loanId, lotId: l.lotId, rateDate: todayIST(), valuation: {}, goldValuePaise: 14_400_000n, deductionLines: [], deductionsPaise: 0n,
        loanSettlementPaise: 9_045_000n, netPayablePaise: 5_355_000n, shortfallPaise: 0n, createdBy: w.ops.id,
      });
    });
    await expect(completePartRelease(t.db, w.ops.actor, {
      requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: [await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId)],
    })).rejects.toThrow(PURCHASE_IN_FLIGHT_MESSAGE);
    expect((await t.db.select().from(jewels).where(eq(jewels.id, l.chainId)))[0]!.releasedAt).toBeNull();
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toHaveLength(0);
    const other = await bookedLoan(t.db, w, 5);
    await t.db.transaction(async (tx) => {
      await tx.execute(q`SET LOCAL session_replication_role = replica`);
      await tx.insert(gp).values({
        ref: `PUR${String(Math.floor(Math.random() * 900_000) + 100_000)}`, customerId: w.customerId, branchId: w.branchId, source: 'LOAN_LOT',
        sourceLoanId: other.loanId, lotId: other.lotId, rateDate: todayIST(), valuation: {}, goldValuePaise: 14_400_000n, deductionLines: [], deductionsPaise: 0n,
        loanSettlementPaise: 9_045_000n, netPayablePaise: 5_355_000n, shortfallPaise: 0n, createdBy: w.ops.id,
      });
    });
    await expect(requestPartRelease(t.db, w.ops.actor, { loanId: other.loanId, jewelIds: [other.chainId] })).rejects.toThrow(PURCHASE_IN_FLIGHT_MESSAGE);
  });

  it('3b merge (M1 C-2 with M2 C-7): a prepared top-up payout refuses the approved part release; once it is gone, a purchase in progress still does', async () => {
    const { PURCHASE_IN_FLIGHT_MESSAGE } = await import('./part-release');
    const { TOP_UP_PAYOUT_IN_FLIGHT_MESSAGE } = await import('./servicing-state');
    const { goldPurchases: gp, payouts: po, sql: q } = await import('@mmgc/db');
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    await approve(requestId);
    const key = await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId);
    const complete = () => completePartRelease(t.db, w.ops.actor, {
      requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: [key],
    });
    // A top-up payout of the loan prepared and not yet checked (row written directly, DB guards bypassed for this test only).
    const payoutId = randomUUID();
    await t.db.transaction(async (tx) => {
      await tx.execute(q`SET LOCAL session_replication_role = replica`);
      await tx.insert(po).values({
        id: payoutId, requestId: randomUUID(), requestRound: 1, purpose: 'TOPUP', beneficiaryType: 'CUSTOMER', customerId: w.customerId, loanId: l.loanId,
        branchId: w.branchId, amountPaise: 1_000_000n, mode: 'CASH', sourceAccountId: randomUUID(), status: 'PREPARED', preparedBy: w.ops.id,
      } as never);
    });
    await expect(complete()).rejects.toThrow(TOP_UP_PAYOUT_IN_FLIGHT_MESSAGE);
    // The top-up payout gone; a purchase of the loan's gold in progress instead.
    await t.db.transaction(async (tx) => {
      await tx.execute(q`SET LOCAL session_replication_role = replica`);
      await tx.execute(q`DELETE FROM payouts WHERE id = ${payoutId}`);
      await tx.insert(gp).values({
        ref: `PUR${String(Math.floor(Math.random() * 900_000) + 100_000)}`, customerId: w.customerId, branchId: w.branchId, source: 'LOAN_LOT',
        sourceLoanId: l.loanId, lotId: l.lotId, rateDate: todayIST(), valuation: {}, goldValuePaise: 14_400_000n, deductionLines: [], deductionsPaise: 0n,
        loanSettlementPaise: 9_045_000n, netPayablePaise: 5_355_000n, shortfallPaise: 0n, createdBy: w.ops.id,
      });
    });
    await expect(complete()).rejects.toThrow(PURCHASE_IN_FLIGHT_MESSAGE);
    // Nothing released and no money taken either time.
    expect((await t.db.select().from(jewels).where(eq(jewels.id, l.chainId)))[0]!.releasedAt).toBeNull();
    expect(await t.db.select().from(payments).where(eq(payments.loanId, l.loanId))).toHaveLength(0);
  });
});

describe('final review I-7: an opening lot (registered by purity lines) cannot be part-released', () => {
  it('quote and request are refused in plain words; the closure slip lists the opening lines', async () => {
    const { OPENING_LOT_PART_RELEASE_MESSAGE } = await import('./part-release');
    const { goldLotOpenings: o, goldLotOpeningLines: ol, sql: q } = await import('@mmgc/db');
    const l = await bookedLoan(t.db, w, 5);
    // The lot as if registered at go-live (rows written directly, DB guards bypassed for this test only).
    await t.db.transaction(async (tx) => {
      await tx.execute(q`SET LOCAL session_replication_role = replica`);
      const [op] = await tx.insert(o).values({
        loanId: l.loanId, branchId: w.branchId, status: 'CONFIRMED', grossMg: 20_500, netMg: 20_000, jewelCount: 2, photoKeys: ['vault/x.jpg'],
        registeredBy: w.ops.id, registeredDeviceId: 'device-a-0000000000000000', decidedBy: w.oh.id, decidedAt: new Date(),
        decidedDeviceId: 'device-b-0000000000000000', lotId: l.lotId,
      } as never).returning({ id: o.id });
      await tx.insert(ol).values({ openingId: op!.id, lineNo: 1, purityPpt: 916, grossMg: 20_500, netMg: 20_000, jewelCount: 2, description: 'Chain and ring' });
      await tx.execute(q`UPDATE jewels SET gold_lot_id = NULL WHERE gold_lot_id = ${l.lotId}`);
    });
    await expect(quotePartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] })).rejects.toThrow(OPENING_LOT_PART_RELEASE_MESSAGE);
    await expect(requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] })).rejects.toThrow(OPENING_LOT_PART_RELEASE_MESSAGE);
    const { closeLoan, closingDocumentData } = await import('./index');
    const r = await closeLoan(t.db, w.ops.actor, { loanId: l.loanId, expectedTotalPaise: '9135000', mode: 'CASH' });
    const slip = await closingDocumentData(t.db, { kind: 'CLOSURE_SLIP', sourceType: 'loan_event', sourceId: r.closureEventId, loanId: l.loanId, createdAt: new Date() });
    expect(slip.jewels).toEqual([{ lineNo: 1, description: 'Chain and ring', category: 'OPENING', grossMg: 20_500, netMg: 20_000, purityPpt: 916 }]);
  });
});

describe('H: the document outbox', () => {
  it('every document job this file queued is generated by the runner (no kind without a generator, none failing)', async () => {
    const { runDocumentJobs: run } = await import('./index');
    const { documentJobs: dj, isNull: none, and: both, sql: q } = await import('@mmgc/db');
    for (let i = 0; i < 10; i++) if ((await run(t.db, new Date(Date.now() + 60_000))).done === 0) break;
    const pending = await t.db.select({ kind: dj.kind, attempts: dj.attempts }).from(dj).where(both(none(dj.doneAt), q`${dj.nextAttemptAt} < 'infinity'`));
    expect(pending).toEqual([]);
  });
});
