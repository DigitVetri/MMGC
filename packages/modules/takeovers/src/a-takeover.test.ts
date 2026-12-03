// Stage 5 · A — real-DB tests: lenders (adder ≠ approver, private moneylender needs an MD), lender accounts (recorder ≠
// verifier, masked), the takeover case (KYC hard block, one open per customer — two connections at once, duplicate open
// lender loan no., compulsory fields, AI receipt must be confirmed, submit copies the snapshot + estimate and raises the
// request, an MD's later edit leaves the snapshot alone, cancel), the estimate's worked example and enquiries.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  actionItems, and, customers, eq, goldRates, lenderPaymentAccounts, requests, takeoverEnquiries, takeovers, documents, takeoverReceipts,
} from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { todayIST } from '@mmgc/domain';
import { ConflictError, ForbiddenError, SettingNotSetError, TwoPersonViolation, ValidationError, updateSetting } from '@mmgc/platform';
import { STAGE5_TEST_SETTINGS, makeStaff, seedConcern, saveStage5TestSettings, type TestStaff } from '@mmgc/platform/testing';
import { addLender, approveLender, listLenders, setLenderWarning } from './lenders';
import { listLenderAccounts, recordLenderAccount, verifyLenderAccount } from './lender-accounts';
import { addLenderLoan, cancelTakeover, getTakeover, listTakeovers, removeLenderLoan, startTakeover, submitTakeover } from './takeover';
import { confirmReceipt, readReceiptWithAi, uploadReceipt } from './receipts';
import { estimateTakeover } from './estimate';
import { recordEnquiry } from './enquiries';
import { searchTakeovers } from './search';

let t: TestDb;
let ops: TestStaff; let ops2: TestStaff; let oh: TestStaff; let md: TestStaff; let acc1: TestStaff; let acc2: TestStaff;
let concernId: string;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  ops2 = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  acc1 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  acc2 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  concernId = (await seedConcern(t.db, 'GRC')).id;
  // ₹7,500 / g at 916 (TEST rate).
  await t.db.insert(goldRates).values({ rateDate: todayIST(), purity: 916, ratePaisePerGram: 750_000n, status: 'APPROVED', decidedBy: md.id, decidedAt: new Date() });
});
afterAll(async () => { await t.drop(); });

async function customer(riskFlags: string[] = []) {
  n += 1;
  const [c] = await t.db.insert(customers).values({ cid: `CID9${String(n).padStart(3, '0')}${String(Date.now() % 100000).padStart(5, '0')}`, branchId: ops.actor.branchId, fullName: `Kavitha ${n}`, nameNormalised: `kavitha ${n}`, riskFlags }).returning();
  return c!.id;
}
async function lender(kind: 'BANK' | 'PRIVATE_MONEYLENDER' = 'BANK') {
  n += 1;
  const { lenderId } = await addLender(t.db, ops.actor, { kind, name: `Lender ${n}`, branchName: 'Main', town: 'Salem', contactPhone: null, isSource: true, isNewLender: false, usualReleaseHours: 2 });
  return lenderId;
}
const line = (takeoverId: string, lenderId: string, over: Record<string, unknown> = {}) => ({
  takeoverId, lenderId, lenderLoanNo: `LN${n}-${Math.random().toString(36).slice(2, 7)}`, loanDate: '2026-10-01', rateBpsPerMonth: 150,
  grossMg: 20_000, netMg: 19_000, itemCount: 2, closingPaise: '10000000', lenderChargesPaise: '50000', jewels: [{ description: 'Chain', itemCount: 1, grossMg: 12_000 }], ...over,
});
const start = async (customerId: string) => startTakeover(t.db, ops.actor, { customerId, branchId: ops.actor.branchId, concernId, expectedOutcome: 'LOAN', referralPartnerId: null, switchReasonCode: null, switchReasonNote: null });

describe('settings are required', () => {
  it('refuses to add a lender while takeover.lenderTypes is unset', async () => {
    await expect(addLender(t.db, ops.actor, { kind: 'BANK', name: 'X', branchName: null, town: null, contactPhone: null, isSource: true, isNewLender: false, usualReleaseHours: null }))
      .rejects.toBeInstanceOf(SettingNotSetError);
    await saveStage5TestSettings(t.db, md.id);
  });
});

describe('lenders', () => {
  it('is added NEW_UNCHECKED and approved by an OH other than the adder; the OH item closes', async () => {
    const id = await lender();
    await expect(approveLender(t.db, ops.actor, { lenderId: id, version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    const ohAdded = await addLender(t.db, oh.actor, { kind: 'NBFC', name: `OH Lender ${n}`, branchName: null, town: 'Erode', contactPhone: null, isSource: true, isNewLender: false, usualReleaseHours: null });
    await expect(approveLender(t.db, oh.actor, { lenderId: ohAdded.lenderId, version: 1 })).rejects.toBeInstanceOf(TwoPersonViolation);
    const r = await approveLender(t.db, oh.actor, { lenderId: id, version: 1 });
    expect(r.version).toBe(2);
    const open = await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, `takeover.lenderToApprove:${id}`)));
    expect(open[0]!.doneAt).not.toBeNull();
  });
  it('a private moneylender needs an MD (setting), the same lender twice is refused, the warning needs a reason', async () => {
    const id = await lender('PRIVATE_MONEYLENDER');
    await expect(approveLender(t.db, oh.actor, { lenderId: id, version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    await approveLender(t.db, md.actor, { lenderId: id, version: 1 });
    const [l] = await listLenders(t.db, ops.actor, { q: `Lender ${n}` });
    await expect(addLender(t.db, ops2.actor, { kind: l!.kind, name: l!.name, branchName: 'Main', town: 'Salem', contactPhone: null, isSource: true, isNewLender: false, usualReleaseHours: null }))
      .rejects.toBeInstanceOf(ConflictError);
    await expect(setLenderWarning(t.db, oh.actor, { lenderId: id, version: 2, doNotTakeOver: true, reason: null })).rejects.toBeInstanceOf(ValidationError);
    await setLenderWarning(t.db, oh.actor, { lenderId: id, version: 2, doNotTakeOver: true, reason: 'Auctions early' });
  });
});

describe('lender payment accounts', () => {
  it('recorded by one Accounts person with a proof, verified by another; shown masked', async () => {
    const id = await lender();
    const key = `lender-accounts/${id}/${crypto.randomUUID()}.jpg`;
    await expect(recordLenderAccount(t.db, acc1.actor, { kind: 'BANK', lenderId: id, holderName: 'Lender', ifsc: 'SBIN0001234', accountNumber: '123456789012', bankName: 'SBI', proofFileKey: `lender-accounts/${crypto.randomUUID()}/${crypto.randomUUID()}.jpg` }))
      .rejects.toBeInstanceOf(ValidationError);
    const { accountId } = await recordLenderAccount(t.db, acc1.actor, { kind: 'BANK', lenderId: id, holderName: 'Lender', ifsc: 'sbin0001234', accountNumber: '123456789012', bankName: 'SBI', proofFileKey: key });
    await expect(recordLenderAccount(t.db, acc2.actor, { kind: 'BANK', lenderId: id, holderName: 'Lender', ifsc: 'SBIN0001234', accountNumber: '123456789012', bankName: 'SBI', proofFileKey: key }))
      .rejects.toBeInstanceOf(ConflictError);
    await expect(verifyLenderAccount(t.db, acc1.actor, { accountId })).rejects.toBeInstanceOf(TwoPersonViolation);
    await verifyLenderAccount(t.db, acc2.actor, { accountId });
    const [v] = await listLenderAccounts(t.db, acc1.actor, id);
    expect(v).toMatchObject({ masked: '•••• 9012', verified: true, retired: false, ifsc: 'SBIN0001234' });
    const [raw] = await t.db.select().from(lenderPaymentAccounts).where(eq(lenderPaymentAccounts.id, accountId));
    expect(raw!.ciphertext).not.toContain('123456789012');
  });
});

describe('the takeover case', () => {
  it('KYC is a hard block at raise', async () => {
    const c = await customer(['AADHAAR_UNVERIFIED']);
    await expect(start(c)).rejects.toThrow(/KYC/);
  });

  it('one open takeover per customer, even two at once on separate connections', async () => {
    const c = await customer();
    const results = await Promise.allSettled([start(c), startTakeover(t.db, ops2.actor, { customerId: c, branchId: ops.actor.branchId, concernId, expectedOutcome: 'LOAN', referralPartnerId: null, switchReasonCode: null, switchReasonNote: null })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
  });

  it('a lender loan number open in another takeover is refused; lines are added and removed only while a draft', async () => {
    const l = await lender();
    const a = await start(await customer());
    const b = await start(await customer());
    const first = line(a.takeoverId, l);
    await addLenderLoan(t.db, ops.actor, first);
    await expect(addLenderLoan(t.db, ops.actor, { ...first, takeoverId: b.takeoverId })).rejects.toBeInstanceOf(ConflictError);
    const x = await addLenderLoan(t.db, ops.actor, line(b.takeoverId, l));
    await removeLenderLoan(t.db, ops.actor, { lenderLoanId: x.lenderLoanId });
    expect((await getTakeover(t.db, ops.actor, b.takeoverId)).lines).toHaveLength(0);
  });

  it('submit: compulsory fields, the AI receipt confirmed, then snapshot + estimate copied and the request raised', async () => {
    const l = await lender();
    await approveLender(t.db, oh.actor, { lenderId: l, version: 1 });
    const c = await customer();
    const { takeoverId } = await start(c);
    const { lenderLoanId } = await addLenderLoan(t.db, ops.actor, line(takeoverId, l, { lenderLoanNo: null, closingPaise: null }));
    await expect(submitTakeover(t.db, ops.actor, { takeoverId, version: 1 })).rejects.toThrow(/loan number, date, gross weight/);
    // An AI-read receipt (fields stored with it) blocks the submit until a person confirms its figures.
    const documentId = crypto.randomUUID();
    const s3Key = `vault/customers/${c}/takeovers/${takeoverId}/${documentId}.jpg`;
    const { receiptId } = await uploadReceipt(t.db, ops.actor, {
      lenderLoanId, documentId, s3Key, mime: 'image/jpeg', sha256: 'a'.repeat(64), sizeBytes: 100, isDuplicate: false,
      ai: { fields: { lenderName: 'Lender', lenderLoanNo: 'GL-77', loanDate: '2026-10-01', grossMg: 20_000, netMg: 19_000, itemCount: 2, closingPaise: '10000000', jewels: [] },
        confidences: { lenderName: 0.99, lenderLoanNo: 0.6, loanDate: 0.95, grossMg: 0.9, netMg: 0.9, itemCount: 0.99, closingPaise: 0.97 } },
    });
    const s = await readReceiptWithAi(t.db, ops.actor, { receiptId });
    expect('lowConfidence' in s && s.lowConfidence).toEqual(['lenderLoanNo']);
    expect((await t.db.select().from(documents).where(eq(documents.id, documentId)))[0]).toMatchObject({ type: 'LENDER_RECEIPT', customerId: c });
    await expect(submitTakeover(t.db, ops.actor, { takeoverId, version: 1 })).rejects.toThrow(ValidationError);
    await confirmReceipt(t.db, ops.actor, { receiptId, lenderLoanNo: 'GL-77', loanDate: '2026-10-01', grossMg: 20_000, netMg: 19_000, itemCount: 2, closingPaise: '10000000', rateBpsPerMonth: 150 });
    expect((await t.db.select().from(takeoverReceipts).where(eq(takeoverReceipts.id, receiptId)))[0]!.confirmedBy).toBe(ops.id);

    // Estimate (TEST settings: count 95 %, stones 5 %, purity 916, min cover 100 %): 20,000 mg × 95 % = 19,000 mg;
    // stones 5 % = 950 → net 18,050 mg; × ₹7,500/g = ₹1,35,375; payment = ₹1,00,000 + ₹500 charges + ₹0 buffer = ₹1,00,500;
    // cover = 1,35,375 ÷ 1,00,500 = 13470 bps (floor) ≥ 10000 → covers.
    const est = await estimateTakeover(t.db, ops.actor, takeoverId);
    expect(est.estimate).toMatchObject({ countedGrossMg: 19_000, countedNetMg: 18_050, paymentPaise: 10_050_000n, coverBps: 13_470, covers: true });
    expect(est.estimate!.valuation.metalValuePaise).toBe(13_537_500n);
    expect(est.moneyAtRiskPaise).toBe(10_050_000n);

    const r = await submitTakeover(t.db, ops.actor, { takeoverId, version: 1 });
    const [row] = await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId));
    expect(row).toMatchObject({ status: 'SUBMITTED', requestId: r.requestId });
    expect(row!.settingsSnapshot).toMatchObject({ estimate: STAGE5_TEST_SETTINGS['takeover.estimate'] });
    expect(row!.estimate).toMatchObject({ paymentPaise: '10050000', coverBps: 13_470 });
    const [req] = await t.db.select().from(requests).where(eq(requests.id, r.requestId));
    expect(req).toMatchObject({ type: 'TAKEOVER', amountPaise: 10_050_000n, status: 'PENDING' });
    // An MD's later edit of a money setting never changes the submitted case.
    await updateSetting(t.db, md.actor, 'takeover.estimate', { countPercentBps: 9000, stoneDeductionBps: 1000, purityBasis: 'PURITY_916', minCoverBps: 10000 });
    const after = await getTakeover(t.db, ops.actor, takeoverId);
    expect(after.settingsSnapshot!.estimate.countPercentBps).toBe(9500);
    const est2 = await estimateTakeover(t.db, ops.actor, takeoverId);
    expect(est2.estimate!.countedNetMg).toBe(18_050);
    await updateSetting(t.db, md.actor, 'takeover.estimate', STAGE5_TEST_SETTINGS['takeover.estimate']);
    // Lines are frozen once submitted.
    await expect(addLenderLoan(t.db, ops.actor, line(takeoverId, l))).rejects.toThrow(/sent for approval/);
    expect((await listTakeovers(t.db, ops.actor, { mine: true })).rows.some((x) => x.id === takeoverId)).toBe(true);
    expect((await searchTakeovers(t.db, ops.actor, row!.ref)).map((x) => x.id)).toEqual([takeoverId]);
    // The raiser cancels: the request is cancelled too and the customer may start again.
    await cancelTakeover(t.db, ops.actor, { takeoverId, version: 2, reason: 'Customer chose another lender' });
    expect((await t.db.select().from(requests).where(eq(requests.id, r.requestId)))[0]!.status).toBe('CANCELLED');
    await start(c);
  });

  it('a raise above the per-case maximum is refused at submit', async () => {
    const l = await lender();
    const { takeoverId } = await start(await customer());
    await addLenderLoan(t.db, ops.actor, line(takeoverId, l, { closingPaise: '600000000', grossMg: 900_000 }));
    await expect(submitTakeover(t.db, ops.actor, { takeoverId, version: 1 })).rejects.toThrow(/at most/);
  });
});

describe('enquiries', () => {
  it('needs a reason from the list (and a note when it asks for one)', async () => {
    const base = { customerId: null, branchId: ops.actor.branchId, lenderId: null, lenderName: 'Muthu Finance', amountPaise: '5000000', note: null };
    await expect(recordEnquiry(t.db, ops.actor, { ...base, dropReasonCode: 'NOT_A_REASON' })).rejects.toBeInstanceOf(ValidationError);
    await expect(recordEnquiry(t.db, ops.actor, { ...base, dropReasonCode: 'OTHER' })).rejects.toBeInstanceOf(ValidationError);
    const { enquiryId } = await recordEnquiry(t.db, ops.actor, { ...base, dropReasonCode: 'GOLD_VALUE_TOO_LOW' });
    expect((await t.db.select().from(takeoverEnquiries).where(eq(takeoverEnquiries.id, enquiryId)))[0]).toMatchObject({ amountPaise: 5_000_000n, lenderName: 'Muthu Finance' });
  });
});
