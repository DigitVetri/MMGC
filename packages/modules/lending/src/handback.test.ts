// Track C (real DB): the hand-back — Stage 4's RETURN_TO_CUSTOMER hand-over started by startHandback (Stage 4's
// startHandover is registered; a recording fake here, since it is Stage 4 track A's), the release gate for a closed loan,
// and the slips' data. A's postPaymentInTx is the real one (H: the stand-in passes through).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actionItems, and, eq, type Tx } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { renderClosureSlip, mmgcLogoPng } from '@mmgc/pdf';
import { ConflictError, ForbiddenError, ValidationError } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import { requests } from '@mmgc/db';
import { fakePostPaymentInTx } from './test-support/fake-payment';
import { uploadedPartReleasePhoto } from './test-support/part-release-photo';
import { bookedLoan, freezeLot, pledgeOut, setupClosingWorld, type ClosingWorld } from './test-support/closing-world';

vi.mock('./payments', async (importOriginal) => ({ ...(await importOriginal<typeof import('./payments')>()), postPaymentInTx: fakePostPaymentInTx }));
const lending = await import('./index');
const { closeLoan, closingDocumentData, completePartRelease, handbackView, registerHandoverStarter, requestPartRelease, servicingReleaseGate, startHandback } = lending;

const started: unknown[] = [];
registerHandoverStarter(async (_db, _actor, input) => {
  started.push(input);
  return { handoverId: randomUUID(), ref: `HO${String(started.length).padStart(6, '0')}` };
});

let t: TestDb;
let w: ClosingWorld;
beforeAll(async () => {
  t = await createTestDb();
  w = await setupClosingWorld(t.db);
});
afterAll(async () => { await t?.drop(); });

const closed = async () => {
  const l = await bookedLoan(t.db, w, 5);
  const r = await closeLoan(t.db, w.ops.actor, { loanId: l.loanId, expectedTotalPaise: '9135000', mode: 'CASH' });
  return { ...l, closure: r };
};
const gate = (lotId: string) => t.db.transaction((tx) => servicingReleaseGate(tx as Tx, { lotId, purpose: 'RETURN_TO_CUSTOMER', jewelIds: null }));

describe('servicingReleaseGate (Stage 4 custodyReleaseGate)', () => {
  it('an open loan with nothing released: nothing may leave', async () => {
    const l = await bookedLoan(t.db, w, 5);
    expect(await gate(l.lotId)).toBeNull();
  });
  it('a loan closed at the counter: the whole lot may leave; other purposes never', async () => {
    const l = await closed();
    expect(await gate(l.lotId)).toEqual({ requestId: null, jewelIds: null });
    expect(await t.db.transaction((tx) => servicingReleaseGate(tx as Tx, { lotId: l.lotId, purpose: 'PLEDGE_DELIVERY', jewelIds: null }))).toBeNull();
  });
  it('H: @mmgc/custody registers it — the kernel’s custodyReleaseGate gives the same answer for a closed loan', async () => {
    const { custodyReleaseGate } = await import('@mmgc/custody');
    const l = await closed();
    expect(await t.db.transaction((tx) => custodyReleaseGate(tx as Tx, { lotId: l.lotId, purpose: 'RETURN_TO_CUSTOMER', jewelIds: null })))
      .toEqual({ requestId: null, jewelIds: null });
    expect(await t.db.transaction((tx) => custodyReleaseGate(tx as Tx, { lotId: l.lotId, purpose: 'PLEDGE_DELIVERY', jewelIds: null }))).toBeNull();
  });
  it('a closed loan whose lot is pledged out: nothing leaves until it is back', async () => {
    const l = await closed();
    await pledgeOut(t.db, w, l.lotId);
    expect(await gate(l.lotId)).toBeNull();
  });
});

describe('startHandback', () => {
  it('a closed loan: starts Stage 4’s RETURN_TO_CUSTOMER hand-over of the whole lot to the witness, on their own phone', async () => {
    const l = await closed();
    const v = await handbackView(t.db, w.locker.actor, l.loanId);
    expect(v.readiness).toEqual({ kind: 'WHOLE_LOT' });
    expect(v.witnesses.map((x) => x.id)).toContain(w.witness.id);
    expect(v.witnesses.map((x) => x.id)).not.toContain(w.locker.id);
    const r = await startHandback(t.db, w.locker.actor, { loanId: l.loanId, witnessStaffId: w.witness.id, giverPhotoKeys: [`vault/gold-lots/${l.lotId}/handback/1.jpg`] });
    expect(r.ref).toMatch(/^HO/);
    expect(started.at(-1)).toEqual({
      lotId: l.lotId, purpose: 'RETURN_TO_CUSTOMER', to: { kind: 'CUSTOMER', locationId: null, staffId: w.witness.id, role: null },
      giverPhotoKeys: [`vault/gold-lots/${l.lotId}/handback/1.jpg`], geo: { status: 'NOT_REQUIRED' }, jewelIds: null,
    });
  });
  it('a completed part release: hands back only its jewels', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    const [rq] = await t.db.select({ version: requests.version }).from(requests).where(eq(requests.id, requestId));
    await decideStep(t.db, w.oh.actor, { requestId, expectedVersion: rq!.version, decision: 'APPROVE' });
    const done = await completePartRelease(t.db, w.ops.actor, {
      requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: [await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId)],
    });
    const v = await handbackView(t.db, w.locker.actor, l.loanId);
    expect(v.readiness).toMatchObject({ kind: 'JEWELS', requestId, jewels: [{ id: l.chainId, lineNo: 1 }] });
    await startHandback(t.db, w.locker.actor, { loanId: l.loanId, witnessStaffId: w.witness.id });
    expect(started.at(-1)).toMatchObject({ purpose: 'RETURN_TO_CUSTOMER', jewelIds: [l.chainId] });

    // The part-release slip's data: the jewels released and kept, the payment, the principal left.
    const slip = await closingDocumentData(t.db, { kind: 'PART_RELEASE_SLIP', sourceType: 'loan_event', sourceId: done.partReleaseEventId, loanId: l.loanId, createdAt: new Date() });
    expect(slip).toMatchObject({
      kind: 'PART_RELEASE_SLIP', amountSettledPaise: 5_045_000n, jewels: [{ lineNo: 1, description: 'Chain' }],
      partRelease: { keptJewels: [{ lineNo: 2, description: 'Ring' }], principalAfterPaise: 4_000_000n },
    });
    expect(slip.receiptNos).toHaveLength(1);
  });
  it('refuses in plain words: an open loan, the giver as witness, a frozen lot, a pledged lot (and asks the Banker)', async () => {
    const open = await bookedLoan(t.db, w, 5);
    await expect(startHandback(t.db, w.locker.actor, { loanId: open.loanId, witnessStaffId: w.witness.id })).rejects.toThrow(/open and nothing has been released/);
    const a = await closed();
    await expect(startHandback(t.db, w.locker.actor, { loanId: a.loanId, witnessStaffId: w.locker.id })).rejects.toBeInstanceOf(ValidationError);
    await expect(startHandback(t.db, w.locker.actor, { loanId: a.loanId, witnessStaffId: randomUUID() })).rejects.toThrow(/witness of this branch/);
    const f = await closed();
    await freezeLot(t.db, w, f.lotId);
    await expect(startHandback(t.db, w.locker.actor, { loanId: f.loanId, witnessStaffId: w.witness.id })).rejects.toThrow(/frozen/);
    const p = await closed();
    await pledgeOut(t.db, w, p.lotId);
    await expect(startHandback(t.db, w.locker.actor, { loanId: p.loanId, witnessStaffId: w.witness.id })).rejects.toBeInstanceOf(ConflictError);
    const items = await t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'closing.pledgeReleaseNeeded'), eq(actionItems.entityId, p.lotId)));
    expect(items).toHaveLength(1);
    // Operations cannot give gold (custody.handover.give).
    await expect(startHandback(t.db, w.ops.actor, { loanId: a.loanId, witnessStaffId: w.witness.id })).rejects.toBeInstanceOf(ForbiddenError); // P-I11
  });
});

describe('closure slip data', () => {
  it('the settling payment, its receipt and the jewels to hand back; renders', async () => {
    const l = await closed();
    const d = await closingDocumentData(t.db, { kind: 'CLOSURE_SLIP', sourceType: 'loan_event', sourceId: l.closure.closureEventId, loanId: l.loanId, createdAt: new Date() });
    expect(d).toMatchObject({
      kind: 'CLOSURE_SLIP', amountSettledPaise: 9_135_000n, lotNo: expect.any(String), partRelease: null,
      settlement: [{ label: 'Principal', paise: 9_000_000n }, { label: 'Interest', paise: 135_000n }, { label: 'Penal', paise: 0n }],
    });
    expect(d.jewels.map((j) => j.description)).toEqual(['Chain', 'Ring']);
    const pdf = await renderClosureSlip(d, null, {
      language: 'en', draft: false, branding: { companyName: 'MMGC', companyLegalName: 'MMGC Ltd', companyAddress: 'Coimbatore', companyPhone: '0', logoPng: mmgcLogoPng() },
    });
    expect(pdf.byteLength).toBeGreaterThan(1000);
    await expect(closingDocumentData(t.db, { kind: 'CLOSURE_SLIP', sourceType: 'loan_event', sourceId: randomUUID(), loanId: l.loanId, createdAt: new Date() }))
      .rejects.toThrow(/not found/);
  });
});

describe('final review I-6: the slips add exactly the payments the closure / part release names', () => {
  const pay = (loanId: string, interest: bigint, principal: bigint) => t.db.transaction((tx) => fakePostPaymentInTx(tx as Tx, w.acc1.actor, {
    loanId, amountPaise: (interest + principal).toString(), mode: 'CASH', reference: null, proofDocumentId: null, excessChoice: null,
    expectedSplit: { interestPaise: interest.toString(), penalPaise: '0', principalPaise: principal.toString(), feesPaise: '0', excessPaise: '0' },
  }));
  it('a morning payment, then the closing: the closure slip shows only the closing payment and its receipt', async () => {
    const { quoteClosing } = lending;
    const l = await bookedLoan(t.db, w, 5);
    const morning = await pay(l.loanId, 45_000n, 500_000n);
    const q = await quoteClosing(t.db, w.ops.actor, { loanId: l.loanId });
    const r = await closeLoan(t.db, w.ops.actor, { loanId: l.loanId, expectedTotalPaise: q.totalPaise.toString(), mode: 'CASH' });
    const d = await closingDocumentData(t.db, { kind: 'CLOSURE_SLIP', sourceType: 'loan_event', sourceId: r.closureEventId, loanId: l.loanId, createdAt: new Date() });
    expect(d.amountSettledPaise).toBe(q.totalPaise);
    expect(d.receiptNos).toHaveLength(1);
    expect(d.receiptNos).not.toContain(morning.receiptNo);
  });
  it('a ₹0 part release after a same-day payment: no payment is printed as paid for the release', async () => {
    const l = await bookedLoan(t.db, w, 5);
    await pay(l.loanId, 45_000n, 3_000_000n); // principal ₹60,000: the chain kept covers it, releasing the ring needs ₹0
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.ringId], expectedRequiredPaise: '0' });
    const [rq] = await t.db.select({ version: requests.version }).from(requests).where(eq(requests.id, requestId));
    await decideStep(t.db, w.oh.actor, { requestId, expectedVersion: rq!.version, decision: 'APPROVE' });
    const done = await completePartRelease(t.db, w.ops.actor, {
      requestId, expectedRequiredPaise: '0', payment: null, referencePhotoKeys: [`vault/gold-lots/${l.lotId}/part-release/${requestId}/${randomUUID()}.jpg`],
    });
    expect(done.paymentId).toBeNull();
    const slip = await closingDocumentData(t.db, { kind: 'PART_RELEASE_SLIP', sourceType: 'loan_event', sourceId: done.partReleaseEventId, loanId: l.loanId, createdAt: new Date() });
    expect(slip.amountSettledPaise).toBe(0n);
    expect(slip.receiptNos).toEqual([]);
  });
});
