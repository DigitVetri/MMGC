import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { DEFAULT_GOLD_LOAN_CHAIN_VERSION } from '@mmgc/domain';
import { TEST_SCHEME_CONFIG_V2, createTestDb, forceTestLoanColumns, insertTestScheme, type TestDb } from './testing';
import {
  appraisals, branches, concerns, customers, documents, importBatches, kycSecrets, ledgerAccounts, ledgerEntries, ledgerTransactions, loanDocumentJobs, loanEvents,
  loans, payouts, requests, staff,
} from './schema';
import { isCheckViolation, isRaisedException, isUniqueViolation } from './errors';

// Stage 3a integration (migration 0018): opening anchor, cancelled waiting appraisals, the loan-documents outbox, and
// unique business references on the money rows (idempotency keys expire after 7 days).
let t: TestDb;
let branchId: string;
let concernId: string;
let ops: string;
let appraiser: string;
let acc1: string;
let customerId: string;
let cash: string;
let principal: string;
let batchId: string;
let scheme: { schemeId: string; schemeVersion: number };
let refNo = 0;

const mkStaff = async (mobile: string) =>
  (await t.db.insert(staff).values({ name: `S${mobile}`, mobile, pinHash: 'x', branchId, department: 'OPERATIONS' }).returning())[0]!.id;

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await t.db.insert(branches).values({ code: 'HO', name: 'Head Office' }).returning())[0]!.id;
  concernId = (await t.db.insert(concerns).values({ code: 'GRC', name: 'GRC' }).returning())[0]!.id;
  [ops, appraiser, acc1] = await Promise.all(['9000000301', '9000000302', '9000000303'].map(mkStaff)) as [string, string, string];
  customerId = (await t.db.insert(customers).values({ cid: 'CID0001', branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning())[0]!.id;
  cash = (await t.db.insert(ledgerAccounts).values({ code: 'CASH:HO', name: 'Cash', type: 'ASSET', kind: 'CASH', branchId }).returning())[0]!.id;
  principal = (await t.db.insert(ledgerAccounts).values({ code: 'LOAN_PRINCIPAL:GRC:GOLD', name: 'Gold loans', type: 'ASSET', kind: 'LOAN_PRINCIPAL', concernId, loanType: 'GOLD' }).returning())[0]!.id;
  batchId = (await t.db.insert(importBatches).values({
    fileName: 'a.xlsx', fileSha256: 'd'.repeat(64), s3Key: 'imports/a.xlsx', mime: 'application/octet-stream', sizeBytes: 1, status: 'COMMITTED',
    uploadedBy: ops, acceptedBy: ops, acceptedAt: new Date(), committedBy: ops, committedAt: new Date(),
  }).returning())[0]!.id;
  scheme = await insertTestScheme(t.db, concernId);
});
afterAll(async () => { await t.drop(); });

const importedLoan = (subHead: string, over: Partial<typeof loans.$inferInsert> = {}) =>
  t.db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead, principalPaise: 100n, source: 'IMPORT', importBatchId: batchId, ...over }).returning();
const nativeLoan = async (subHead: string, over: Partial<typeof loans.$inferInsert> = {}) =>
  (await t.db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead, principalPaise: 100n, source: 'NATIVE', ...scheme, ...over }).returning())[0]!;
const usedAppraisal = async () => {
  const [a] = await t.db.insert(appraisals).values({ customerId, branchId, appraiserStaffId: appraiser }).returning();
  await t.db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 10_000, metalValuePaise: 1n,
  }).where(eq(appraisals.id, a!.id));
  await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  return a!;
};
const request = async (over: Partial<typeof requests.$inferInsert> = {}) =>
  (await t.db.insert(requests).values({
    ref: `REQ9${String(++refNo).padStart(5, '0')}`, type: 'GOLD_LOAN', chainVersion: DEFAULT_GOLD_LOAN_CHAIN_VERSION, customerId, branchId,
    currentStep: 'PAYOUT_PREPARE', assigneeRole: 'ACCOUNTS', stepStartedAt: new Date(), amountPaise: 1_000_000n, raisedBy: ops, ...over,
  }).returning())[0]!;
const payout = (requestId: string, over: Partial<typeof payouts.$inferInsert> = {}) =>
  t.db.insert(payouts).values({
    requestId, purpose: 'LOAN_DISBURSAL', beneficiaryType: 'CUSTOMER', customerId, branchId, amountPaise: 1_000_000n, mode: 'CASH',
    sourceAccountId: cash, preparedBy: acc1, ...over,
  }).returning();

describe('loans.opening_anchor (track A: the MD’s anchor for an imported loan’s interest)', () => {
  it('is null until assigned, and only AS_OF_DATE or ORIGINAL_LOAN_DATE', async () => {
    const [l] = await importedLoan('GRC I1');
    expect(l!.openingAnchor).toBeNull();
    // Stage 3b review I2: assigned only with the scheme, by its approved IMPORTED_SCHEME_ASSIGN request (0025 guard).
    await expect(t.db.update(loans).set({ openingAnchor: 'AS_OF_DATE' }).where(eq(loans.id, l!.id))).rejects.toSatisfy(isRaisedException);
    await forceTestLoanColumns(t.db, l!.id, { openingAnchor: 'ORIGINAL_LOAN_DATE' });
    await expect(forceTestLoanColumns(t.db, l!.id, { openingAnchor: 'TODAY' as never })).rejects.toSatisfy(isCheckViolation);
  });
  it('belongs to imported loans only (a native loan accrues from its disbursal)', async () => {
    await expect(nativeLoan('GRC N1', { openingAnchor: 'AS_OF_DATE' })).rejects.toSatisfy(isCheckViolation);
  });
});

describe('appraisals: a waiting appraisal can be cancelled with no appraiser (track B)', () => {
  it('CANCELLED keeps the appraiser null; any other status past DRAFT still needs one', async () => {
    const [w] = await t.db.insert(appraisals).values({ customerId, branchId, requestedBy: ops }).returning();
    await t.db.update(appraisals).set({ status: 'CANCELLED', cancelReason: 'Customer left' }).where(eq(appraisals.id, w!.id));
    const [row] = await t.db.select().from(appraisals).where(eq(appraisals.id, w!.id));
    expect(row).toMatchObject({ status: 'CANCELLED', appraiserStaffId: null });
    const [w2] = await t.db.insert(appraisals).values({ customerId, branchId, requestedBy: ops }).returning();
    await expect(t.db.update(appraisals).set({
      status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 1, metalValuePaise: 1n,
    }).where(eq(appraisals.id, w2!.id))).rejects.toSatisfy(isCheckViolation);
  });
});

describe('loan_document_jobs (D-7: the loan documents are generated from an outbox row written with the booking)', () => {
  it('one row per loan; attempts never negative; rows are never deleted', async () => {
    const l = await nativeLoan('GRC J1');
    await t.db.insert(loanDocumentJobs).values({ loanId: l.id });
    await expect(t.db.insert(loanDocumentJobs).values({ loanId: l.id })).rejects.toSatisfy(isUniqueViolation);
    await expect(t.db.update(loanDocumentJobs).set({ attempts: -1 }).where(eq(loanDocumentJobs.loanId, l.id))).rejects.toSatisfy(isCheckViolation);
    await t.db.update(loanDocumentJobs).set({ attempts: 1, lastFailedAt: new Date(), lastFailureRef: 'AB12CD34' }).where(eq(loanDocumentJobs.loanId, l.id));
    await t.db.update(loanDocumentJobs).set({ doneAt: new Date() }).where(eq(loanDocumentJobs.loanId, l.id));
    await expect(t.db.delete(loanDocumentJobs).where(eq(loanDocumentJobs.loanId, l.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.execute(sql`TRUNCATE loan_document_jobs`)).rejects.toSatisfy(isRaisedException);
  });
});

describe('money rows carry a unique business reference', () => {
  it('payouts: one per request round (filled from the request, cannot be faked), even after a cancel; the next round may prepare again', async () => {
    const r = await request();
    const [p] = await payout(r.id, { requestRound: 7 });
    expect(p!.requestRound).toBe(1);
    await t.db.update(payouts).set({ status: 'CANCELLED', cancelledBy: acc1, cancelledAt: new Date(), cancelReason: 'Wrong mode' }).where(eq(payouts.id, p!.id));
    await expect(payout(r.id)).rejects.toSatisfy(isUniqueViolation);
    await t.db.update(requests).set({ round: 2 }).where(eq(requests.id, r.id));
    const [p2] = await payout(r.id);
    expect(p2!.requestRound).toBe(2);
  });
  it('loans: one loan per appraisal', async () => {
    const a = await usedAppraisal();
    await nativeLoan('GRC A1', { appraisalId: a.id });
    await expect(nativeLoan('GRC A2', { appraisalId: a.id })).rejects.toSatisfy(isUniqueViolation);
  });
  it('ledger: one disbursal posting per payout', async () => {
    const r = await request();
    const [p] = await payout(r.id);
    const post = () => t.db.transaction(async (tx) => {
      const [x] = await tx.insert(ledgerTransactions).values({
        kind: 'DISBURSAL', businessDate: '2026-11-28', narration: 'Gold loan', branchId, sourceType: 'payout', sourceId: p!.id,
      }).returning();
      await tx.insert(ledgerEntries).values([
        { transactionId: x!.id, lineNo: 1, accountId: principal, side: 'DR' as const, amountPaise: 100n },
        { transactionId: x!.id, lineNo: 2, accountId: cash, side: 'CR' as const, amountPaise: 100n },
      ]);
    });
    await post();
    await expect(post()).rejects.toSatisfy(isUniqueViolation);
  });
});

describe('Stage 3a final fixes (migration 0019)', () => {
  const proof = async (requestId: string, uploadedBy: string) =>
    (await t.db.insert(documents).values({
      customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${customerId}/payout-proofs/${requestId}/${crypto.randomUUID()}.png`,
      sha256: 'b'.repeat(64), mime: 'image/png', sizeBytes: 1, uploadedBy,
    }).returning())[0]!.id;
  let bank: string;
  let upiSecret: string;
  beforeAll(async () => {
    bank = (await t.db.insert(ledgerAccounts).values({ code: 'BANK:F', name: 'Bank', type: 'ASSET', kind: 'BANK' }).returning())[0]!.id;
    upiSecret = (await t.db.insert(kycSecrets).values({ customerId, kind: 'UPI_ID', ciphertext: 'v2.u', last4: 'umar', upiHandle: 'okaxis', lookupHash: 'a'.repeat(64) })
      .returning())[0]!.id;
  });
  const upi = (requestId: string, over: Partial<typeof payouts.$inferInsert> = {}) =>
    payout(requestId, { mode: 'UPI', sourceAccountId: bank, beneficiaryUpiSecretId: upiSecret, reference: `UPI${Math.floor(Math.random() * 1e9)}`, ...over });

  it('I-1: a payout’s proof is one its preparer uploaded, never its checker (insert, attach and PAID)', async () => {
    const acc2 = await mkStaff('9000000391');
    const r = await request();
    await expect(upi(r.id, { proofDocumentId: await proof(r.id, acc2) })).rejects.toSatisfy(isRaisedException);
    const [p] = await upi(r.id, { proofDocumentId: await proof(r.id, acc1) });
    await expect(t.db.update(payouts).set({ proofDocumentId: await proof(r.id, acc2) }).where(eq(payouts.id, p!.id))).rejects.toSatisfy(isRaisedException);
  });
  it('M-3: one UTR / UPI reference per live payout (case-insensitive); a cancelled payout frees it; cash is not checked', async () => {
    const [a] = await upi((await request()).id, { reference: 'UTR42ABC' });
    await expect(upi((await request()).id, { reference: 'utr42abc' })).rejects.toSatisfy(isUniqueViolation);
    await t.db.update(payouts).set({ status: 'CANCELLED', cancelledBy: acc1, cancelledAt: new Date(), cancelReason: 'Wrong' }).where(eq(payouts.id, a!.id));
    await upi((await request()).id, { reference: 'UTR42ABC' });
    await payout((await request()).id, { reference: 'RCPT1' });
    await payout((await request()).id, { reference: 'RCPT1' });
  });
  it('M-4: a cash payout comes from the cash account of its own branch', async () => {
    const other = (await t.db.insert(branches).values({ code: 'B2F', name: 'Branch 2' }).returning())[0]!.id;
    const otherCash = (await t.db.insert(ledgerAccounts).values({ code: 'CASH:B2F', name: 'Cash B2', type: 'ASSET', kind: 'CASH', branchId: other }).returning())[0]!.id;
    await expect(payout((await request()).id, { sourceAccountId: otherCash })).rejects.toSatisfy(isRaisedException);
    const [p] = await payout((await request()).id);
    await expect(t.db.update(payouts).set({ branchId: other }).where(eq(payouts.id, p!.id))).rejects.toSatisfy(isRaisedException);
  });
  it('M-2: a native loan is refused under an "early v2" scheme row (a rule the reader would have to assume)', async () => {
    const { dayCount: _d, ...early } = TEST_SCHEME_CONFIG_V2 as Record<string, unknown>;
    const s = await insertTestScheme(t.db, concernId, early);
    await expect(nativeLoan('GRC E1', s)).rejects.toSatisfy(isRaisedException);
    await importedLoan('GRC E2', s);
  });
  it('M-2: once its DISBURSAL exists, a native loan’s scheme, principal, date and agreement version never change', async () => {
    const l = await nativeLoan('GRC F1', { loanDate: '2026-11-28' });
    await t.db.update(loans).set({ principalPaise: 200n }).where(eq(loans.id, l.id)); // not booked yet
    await t.db.insert(loanEvents).values({ loanId: l.id, seq: 1, kind: 'DISBURSAL', eventDate: '2026-11-28', principalPaise: 200n, createdBy: acc1, payload: {} });
    const other = await insertTestScheme(t.db, concernId); // a bookable scheme: only the freeze can refuse it
    for (const change of [{ principalPaise: 300n }, { loanDate: '2026-11-29' }, other, { appraisalId: (await usedAppraisal()).id }]) {
      await expect(t.db.update(loans).set(change).where(eq(loans.id, l.id)))
        .rejects.toSatisfy((e: unknown) => isRaisedException(e) && /booked loan/.test(String((e as { cause?: Error }).cause?.message)));
    }
    await t.db.update(loans).set({ status: 'CLOSED' }).where(eq(loans.id, l.id)); // other columns still change (3b/4 lifecycle)
  });
  it('m5: one current generated document per loan and kind', async () => {
    const l = await nativeLoan('GRC G1');
    const doc = () => t.db.insert(documents).values({
      customerId, loanId: l.id, type: 'LOAN_AGREEMENT', category: 'LOAN_AGREEMENT', s3Key: `vault/customers/${customerId}/generated/${crypto.randomUUID()}.pdf`,
      sha256: 'c'.repeat(64), mime: 'application/pdf', sizeBytes: 1, uploadedBy: acc1,
    });
    await doc();
    await expect(doc()).rejects.toSatisfy(isUniqueViolation);
  });
});
