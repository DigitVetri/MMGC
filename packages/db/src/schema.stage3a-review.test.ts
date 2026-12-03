import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { ACCOUNT_KINDS, ACCOUNT_KIND_TYPES, ACCOUNT_TYPES, DEFAULT_GOLD_LOAN_CHAIN_VERSION, isAllowedAccountType, schemeConfigV2For } from '@mmgc/domain';
import { TEST_SCHEME_CONFIG_V2, createTestDb, insertTestGoldLot, insertTestScheme, type TestDb } from './testing';
import {
  appraisalGoldRates, appraisals, approvals, branches, concerns, customers, documents, goldRates, jewels, kycSecrets, ledgerAccounts,
  ledgerEntries, ledgerTransactions, loans, payouts, requests, settings, staff,
} from './schema';
import { isCheckViolation, isRaisedException } from './errors';

// Stage 3a review fixes (migration 0017): the DB guards added after the contracts review.
let t: TestDb;
let branchId: string;
let concernId: string;
let ops: string;
let appraiser: string;
let appraiser2: string;
let oh: string;
let acc1: string;
let acc2: string;
let customerId: string;
let otherCustomer: string;
let cash: string;
let bank: string;
let principal: string;
let bankSecret: string;
let upiSecret: string;
let scheme: { schemeId: string; schemeVersion: number };
const HASH = 'c'.repeat(64);

const mkStaff = async (mobile: string) =>
  (await t.db.insert(staff).values({ name: `S${mobile}`, mobile, pinHash: 'x', branchId, department: 'OPERATIONS' }).returning())[0]!.id;

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await t.db.insert(branches).values({ code: 'HO', name: 'Head Office' }).returning())[0]!.id;
  concernId = (await t.db.insert(concerns).values({ code: 'GRC', name: 'GRC' }).returning())[0]!.id;
  [ops, appraiser, appraiser2, oh, acc1, acc2] = await Promise.all(['9000000201', '9000000202', '9000000203', '9000000204', '9000000205', '9000000206'].map(mkStaff)) as [string, string, string, string, string, string];
  customerId = (await t.db.insert(customers).values({ cid: 'CID0001', branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning())[0]!.id;
  otherCustomer = (await t.db.insert(customers).values({ cid: 'CID0002', branchId, fullName: 'Ravi', nameNormalised: 'ravi' }).returning())[0]!.id;
  cash = (await t.db.insert(ledgerAccounts).values({ code: 'CASH:HO', name: 'Cash', type: 'ASSET', kind: 'CASH', branchId }).returning())[0]!.id;
  bank = (await t.db.insert(ledgerAccounts).values({ code: 'BANK:MAIN', name: 'Bank', type: 'ASSET', kind: 'BANK' }).returning())[0]!.id;
  principal = (await t.db.insert(ledgerAccounts).values({ code: 'LOAN_PRINCIPAL:GRC:GOLD', name: 'Gold loans', type: 'ASSET', kind: 'LOAN_PRINCIPAL', concernId, loanType: 'GOLD' }).returning())[0]!.id;
  bankSecret = (await t.db.insert(kycSecrets).values({ customerId, kind: 'BANK_ACCOUNT', ciphertext: 'v2.x', last4: '1234', lookupHash: HASH }).returning())[0]!.id;
  upiSecret = (await t.db.insert(kycSecrets).values({ customerId, kind: 'UPI_ID', ciphertext: 'v2.u', last4: 'umar', upiHandle: 'okaxis', lookupHash: HASH }).returning())[0]!.id;
  scheme = await insertTestScheme(t.db, concernId);
});
afterAll(async () => { await t.drop(); });

type Tx = Parameters<Parameters<TestDb['db']['transaction']>[0]>[0];
const txn = (tx: Tx | TestDb['db'], over: Partial<typeof ledgerTransactions.$inferInsert> = {}) =>
  tx.insert(ledgerTransactions).values({ kind: 'DISBURSAL', businessDate: '2026-11-28', narration: 'Gold loan', branchId, ...over }).returning();
const lines = (transactionId: string, amount = 100n, dr = principal, cr = cash) => [
  { transactionId, lineNo: 1, accountId: dr, side: 'DR' as const, amountPaise: amount },
  { transactionId, lineNo: 2, accountId: cr, side: 'CR' as const, amountPaise: amount },
];

describe('ledger: lines only in the creating database transaction', () => {
  it('a later transaction cannot add lines to a committed posting', async () => {
    const id = await t.db.transaction(async (tx) => {
      const [x] = await txn(tx);
      await tx.insert(ledgerEntries).values(lines(x!.id));
      return x!.id;
    });
    await expect(t.db.transaction(async (tx) => {
      await tx.insert(ledgerEntries).values([
        { transactionId: id, lineNo: 3, accountId: principal, side: 'DR', amountPaise: 50n },
        { transactionId: id, lineNo: 4, accountId: cash, side: 'CR', amountPaise: 50n },
      ]);
    })).rejects.toSatisfy(isRaisedException);
  });
  it('several statements in one transaction, and lines added inside a savepoint, are fine', async () => {
    await t.db.transaction(async (tx) => {
      const [x] = await txn(tx);
      await tx.insert(ledgerEntries).values(lines(x!.id).slice(0, 1));
      await tx.execute(sql`SELECT 1`);
      await tx.transaction(async (sp) => { await sp.insert(ledgerEntries).values(lines(x!.id).slice(1)); });
    });
  });
  it('created_txid is trigger-owned (an app value is overwritten)', async () => {
    const [x] = await t.db.transaction(async (tx) => {
      const r = await txn(tx, { createdTxid: '1' });
      await tx.insert(ledgerEntries).values(lines(r[0]!.id));
      return r;
    });
    expect(x!.createdTxid).not.toBe('1');
  });
  it('a reversal posted inside a savepoint commits with its business transaction', async () => {
    const [orig] = await t.db.select().from(ledgerTransactions).limit(1);
    await t.db.transaction(async (tx) => {
      await tx.transaction(async (sp) => {
        const [r] = await txn(sp, { kind: 'REVERSAL', reversesId: orig!.id, reason: 'Wrong amount' });
        await sp.insert(ledgerEntries).values(lines(r!.id, 100n, cash, principal));
      });
    });
  });
  it('the new transaction kinds post (OPENING_BALANCE replaces OPENING)', async () => {
    const eq0 = (await t.db.insert(ledgerAccounts).values({ code: 'OPENING_EQUITY:GRC', name: 'Opening equity', type: 'EQUITY', kind: 'OTHER' }).returning())[0]!.id;
    await t.db.transaction(async (tx) => {
      const [x] = await txn(tx, { kind: 'OPENING_BALANCE' });
      await tx.insert(ledgerEntries).values(lines(x!.id, 500n, principal, eq0));
    });
    await expect(t.db.execute(sql`SELECT 'OPENING'::ledger_txn_kind`)).rejects.toThrow();
  });
});

describe('ledger account kinds and types (= domain ACCOUNT_KIND_TYPES)', () => {
  it('the DB CHECK allows exactly the domain pairs', async () => {
    let n = 0;
    for (const kind of ACCOUNT_KINDS) {
      for (const type of ACCOUNT_TYPES) {
        const code = `TEST:${n++}`;
        const dims = { concernId, loanType: 'GOLD' as const, branchId };
        const ins = t.db.insert(ledgerAccounts).values({ code, name: code, type, kind, ...dims });
        if (isAllowedAccountType(kind, type)) await ins;
        else await expect(ins).rejects.toSatisfy(isCheckViolation);
      }
    }
    expect(ACCOUNT_KIND_TYPES.IPM).toEqual(['ASSET', 'LIABILITY']);
  });
});

const appraisal = async (status: 'DRAFT' | 'USED' = 'DRAFT', by: string = appraiser, cust = customerId) => {
  const [a] = await t.db.insert(appraisals).values({ customerId: cust, branchId, appraiserStaffId: by }).returning();
  if (status === 'USED') {
    await t.db.update(appraisals).set({
      status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 10_000, metalValuePaise: 1n,
    }).where(eq(appraisals.id, a!.id));
    await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  }
  return a!;
};
let refNo = 0;
const request = async (over: Partial<typeof requests.$inferInsert> = {}) =>
  (await t.db.insert(requests).values({
    ref: `REQ${String(++refNo).padStart(6, '0')}`, type: 'GOLD_LOAN', chainVersion: DEFAULT_GOLD_LOAN_CHAIN_VERSION, customerId, branchId,
    currentStep: 'APPRAISER_CHECK', assigneeRole: 'APPRAISER', stepStartedAt: new Date(), amountPaise: 1_000_000n, raisedBy: ops, ...over,
  }).returning())[0]!;
const setStatus = (id: string, status: 'RETURNED' | 'PENDING' | 'REJECTED') =>
  t.db.update(requests).set(status === 'PENDING' ? { status, currentStep: 'APPRAISER_CHECK', closedAt: null }
    : { status, currentStep: null, closedAt: status === 'REJECTED' ? new Date() : null }).where(eq(requests.id, id));
const decide = (requestId: string, stepCode: string, stepKind: 'CHECK' | 'APPROVE' | 'PAYOUT_PREPARE' | 'PAYOUT_CHECK', decidedBy: string) =>
  t.db.insert(approvals).values({ requestId, round: 1, stepCode, stepKind, decision: 'APPROVED', decidedBy, raiserStaffId: ops });

describe('appraisals: freeing a USED appraisal', () => {
  it('a request needs a USED appraisal of the same customer while PENDING', async () => {
    const draft = await appraisal();
    await expect(request({ appraisalId: draft.id })).rejects.toSatisfy(isRaisedException);
    const other = await appraisal('USED', appraiser, otherCustomer);
    await expect(request({ appraisalId: other.id })).rejects.toSatisfy(isRaisedException);
  });
  it('USED → COMPLETED only while every request on it is returned / rejected / cancelled, and only the status changes', async () => {
    const a = await appraisal('USED');
    const r = await request({ appraisalId: a.id });
    await expect(t.db.update(appraisals).set({ status: 'COMPLETED' }).where(eq(appraisals.id, a.id))).rejects.toSatisfy(isRaisedException);
    await setStatus(r.id, 'RETURNED');
    await expect(t.db.update(appraisals).set({ status: 'COMPLETED', notes: 'x' }).where(eq(appraisals.id, a.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(appraisals).set({ status: 'DRAFT', completedAt: null }).where(eq(appraisals.id, a.id))).rejects.toSatisfy(isRaisedException);
    await t.db.update(appraisals).set({ status: 'COMPLETED' }).where(eq(appraisals.id, a.id));
    // The returned request cannot go back to PENDING until the appraisal is USED again (resubmit re-checks).
    await expect(setStatus(r.id, 'PENDING')).rejects.toSatisfy(isRaisedException);
    await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a.id));
    await setStatus(r.id, 'PENDING');
  });
  it('a resubmission may carry a new appraisal (re-checked)', async () => {
    const a = await appraisal('USED');
    const r = await request({ appraisalId: a.id });
    await setStatus(r.id, 'RETURNED');
    const fresh = await appraisal();
    await expect(t.db.update(requests).set({ status: 'PENDING', currentStep: 'APPRAISER_CHECK', appraisalId: fresh.id }).where(eq(requests.id, r.id)))
      .rejects.toSatisfy(isRaisedException);
    const used = await appraisal('USED');
    await t.db.update(requests).set({ status: 'PENDING', currentStep: 'APPRAISER_CHECK', appraisalId: used.id }).where(eq(requests.id, r.id));
  });
  it('USED → CANCELLED (with a reason) after a rejection; never once a loan references it', async () => {
    const a = await appraisal('USED');
    const r = await request({ appraisalId: a.id });
    await setStatus(r.id, 'REJECTED');
    await t.db.update(appraisals).set({ status: 'CANCELLED', cancelReason: 'Customer declined' }).where(eq(appraisals.id, a.id));
    const b = await appraisal('USED');
    await t.db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead: 'GRC A1', principalPaise: 100n, source: 'NATIVE', appraisalId: b.id, ...scheme });
    await expect(t.db.update(appraisals).set({ status: 'COMPLETED' }).where(eq(appraisals.id, b.id))).rejects.toSatisfy(isRaisedException);
  });
  it('the appraiser of record is fixed once the draft is done; a waiting draft has none yet', async () => {
    const [w] = await t.db.insert(appraisals).values({ customerId, branchId, requestedBy: ops }).returning();
    await t.db.update(appraisals).set({ appraiserStaffId: appraiser }).where(eq(appraisals.id, w!.id));
    await expect(t.db.update(appraisals).set({ status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {},
      totalNetMg: 1, metalValuePaise: 1n, appraiserStaffId: null }).where(eq(appraisals.id, w!.id))).rejects.toSatisfy(isCheckViolation);
    await expect(t.db.update(appraisals).set({ requestedBy: acc1 }).where(eq(appraisals.id, w!.id))).rejects.toSatisfy(isRaisedException);
  });
  it('its gold-rate rows never change once USED', async () => {
    const [rate] = await t.db.insert(goldRates).values({ rateDate: '2026-11-28', purity: 916, ratePaisePerGram: 700_000n, proposedBy: ops }).returning();
    const a = await appraisal();
    await t.db.insert(appraisalGoldRates).values({ appraisalId: a.id, purity: 916, goldRateId: rate!.id });
    await t.db.update(appraisals).set({
      status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 1, metalValuePaise: 1n,
    }).where(eq(appraisals.id, a.id));
    await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a.id));
    await expect(t.db.delete(appraisalGoldRates).where(eq(appraisalGoldRates.appraisalId, a.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.insert(appraisalGoldRates).values({ appraisalId: a.id, purity: 999, goldRateId: rate!.id })).rejects.toSatisfy(isRaisedException);
    await expect(t.db.execute(sql`TRUNCATE appraisal_gold_rates`)).rejects.toSatisfy(isRaisedException);
  });
});

describe('requests', () => {
  it('the pinned chain version never changes; a pending step has its start time', async () => {
    const r = await request();
    await expect(t.db.update(requests).set({ chainVersion: 1 }).where(eq(requests.id, r.id))).rejects.toSatisfy(isRaisedException);
    await expect(request({ stepStartedAt: null })).rejects.toSatisfy(isCheckViolation);
  });
});

describe('approvals: differentFrom at the DB', () => {
  it('the appraiser of record cannot do the check step, nor approve (an OH who appraised)', async () => {
    const a = await appraisal('USED', oh);
    const r = await request({ appraisalId: a.id });
    await expect(decide(r.id, 'APPRAISER_CHECK', 'CHECK', oh)).rejects.toSatisfy(isRaisedException);
    await decide(r.id, 'APPRAISER_CHECK', 'CHECK', appraiser2);
    await expect(decide(r.id, 'OH_APPROVAL', 'APPROVE', oh)).rejects.toSatisfy(isRaisedException);
    // The person who did the check cannot approve either (differentFrom APPRAISER_CHECK).
    await expect(decide(r.id, 'OH_APPROVAL', 'APPROVE', appraiser2)).rejects.toSatisfy(isRaisedException);
    await decide(r.id, 'OH_APPROVAL', 'APPROVE', acc2);
    const [row] = await t.db.select().from(approvals).where(eq(approvals.requestId, r.id)).limit(1);
    expect(row!.appraiserStaffId).toBe(oh);
  });
  it('the appraiser column cannot be faked; the CHECK repeats the rule on the row', async () => {
    const a = await appraisal('USED', appraiser);
    const r = await request({ appraisalId: a.id });
    await expect(t.db.insert(approvals).values({ requestId: r.id, round: 1, stepCode: 'APPRAISER_CHECK', stepKind: 'CHECK', decision: 'APPROVED',
      decidedBy: appraiser, raiserStaffId: ops, appraiserStaffId: acc1 })).rejects.toSatisfy(isRaisedException);
  });
  it('the step must be in the pinned chain, with its kind', async () => {
    const r = await request();
    await expect(decide(r.id, 'NOT_A_STEP', 'CHECK', appraiser)).rejects.toSatisfy(isRaisedException);
    await expect(decide(r.id, 'APPRAISER_CHECK', 'APPROVE', appraiser)).rejects.toSatisfy(isRaisedException);
  });
  it('process M5: whoever checked or approved the request never prepares or checks its payout, also in a later round (after a cancelled payout)', async () => {
    const r = await request();
    await decide(r.id, 'APPRAISER_CHECK', 'CHECK', appraiser2);
    await decide(r.id, 'OH_APPROVAL', 'APPROVE', acc2);
    const isRule = (e: unknown) => isRaisedException(e) && /checked or approved this request/.test(String((e as { cause?: Error }).cause?.message));
    await expect(decide(r.id, 'PAYOUT_PREPARE', 'PAYOUT_PREPARE', acc2)).rejects.toSatisfy(isRule);
    await expect(decide(r.id, 'PAYOUT_PREPARE', 'PAYOUT_PREPARE', appraiser2)).rejects.toSatisfy(isRule);
    await decide(r.id, 'PAYOUT_PREPARE', 'PAYOUT_PREPARE', acc1);
    // Round 2 (a cancelled payout): the approvers of round 1 are still the latest check / approval round.
    const round2 = (stepCode: 'PAYOUT_PREPARE' | 'PAYOUT_CHECK', decidedBy: string) =>
      t.db.insert(approvals).values({ requestId: r.id, round: 2, stepCode, stepKind: stepCode, decision: 'APPROVED', decidedBy, raiserStaffId: ops });
    await expect(round2('PAYOUT_CHECK', acc2)).rejects.toSatisfy(isRule);
    await round2('PAYOUT_PREPARE', acc1);
  });
  it('payout steps are approvals rows too: the checker differs from the preparer', async () => {
    const r = await request();
    await decide(r.id, 'PAYOUT_PREPARE', 'PAYOUT_PREPARE', acc1);
    await expect(decide(r.id, 'PAYOUT_CHECK', 'PAYOUT_CHECK', acc1)).rejects.toSatisfy(isRaisedException);
    await expect(decide(r.id, 'PAYOUT_CHECK', 'PAYOUT_CHECK', ops)).rejects.toSatisfy(isCheckViolation); // the raiser
    await decide(r.id, 'PAYOUT_CHECK', 'PAYOUT_CHECK', acc2);
  });
});

const payout = async (over: Partial<typeof payouts.$inferInsert> = {}) => {
  const r = await request({ status: 'COMPLETED', currentStep: null, closedAt: new Date() });
  return (await t.db.insert(payouts).values({
    requestId: r.id, purpose: 'LOAN_DISBURSAL', beneficiaryType: 'CUSTOMER', customerId, branchId, amountPaise: 1_500_000n, mode: 'CASH',
    sourceAccountId: cash, preparedBy: acc1, ...over,
  }).returning())[0]!;
};
const posted = () => t.db.transaction(async (tx) => {
  const [x] = await txn(tx);
  await tx.insert(ledgerEntries).values(lines(x!.id));
  return x!.id;
});
const nativeLoan = async (n: string) =>
  (await t.db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead: `GRC P${n}`, principalPaise: 100n, source: 'NATIVE', ...scheme }).returning())[0]!;
const proof = async () => (await t.db.insert(documents).values({
  customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/p/${Math.random()}.pdf`, sha256: HASH, mime: 'application/pdf', sizeBytes: 1, uploadedBy: acc1,
}).returning())[0]!.id;
const paid = async (p: typeof payouts.$inferSelect, over: Partial<typeof payouts.$inferInsert> = {}) =>
  t.db.update(payouts).set({ status: 'PAID', checkedBy: acc2, checkedAt: new Date(), ledgerTransactionId: await posted(), ...over }).where(eq(payouts.id, p.id));

describe('payouts', () => {
  it('the successful PAID path: a bank disbursal with proof, checker, loan and ledger transaction', async () => {
    const p = await payout({ mode: 'BANK', reference: 'UTR77', sourceAccountId: bank, beneficiaryKycSecretId: bankSecret });
    const loan = await nativeLoan('1');
    await expect(paid(p, { loanId: loan.id })).rejects.toSatisfy(isCheckViolation); // no proof yet
    await expect(paid(p, { proofDocumentId: await proof() })).rejects.toSatisfy(isCheckViolation); // a loan payout needs its loan
    await paid(p, { loanId: loan.id, proofDocumentId: await proof() });
    const [row] = await t.db.select().from(payouts).where(eq(payouts.id, p.id));
    expect(row!.status).toBe('PAID');
  });
  it('the cash limit is checked again when the payout is marked PAID', async () => {
    const p = await payout({ amountPaise: 1_500_000n });
    await t.db.insert(settings).values({ key: 'cash.limits', version: 1, value: { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '1000000' } });
    await expect(paid(p, { loanId: (await nativeLoan('2')).id })).rejects.toSatisfy(isRaisedException);
    await t.db.insert(settings).values({ key: 'cash.limits', version: 2, value: { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '2000000' } });
    await paid(p, { loanId: (await nativeLoan('3')).id });
  });
  it('cash comes from a CASH account, bank and UPI from a BANK account', async () => {
    await expect(payout({ sourceAccountId: bank })).rejects.toSatisfy(isRaisedException);
    await expect(payout({ mode: 'UPI', reference: 'U1', beneficiaryUpiSecretId: upiSecret, sourceAccountId: cash })).rejects.toSatisfy(isRaisedException);
    await payout({ mode: 'UPI', reference: 'U1', beneficiaryUpiSecretId: upiSecret, sourceAccountId: bank });
  });
  it('BANK names the customer\'s current vault account; UPI names the customer\'s current saved UPI id (decision Q5)', async () => {
    await expect(payout({ mode: 'BANK', reference: 'R', sourceAccountId: bank })).rejects.toSatisfy(isCheckViolation);
    await expect(payout({ mode: 'BANK', reference: 'R', sourceAccountId: bank, beneficiaryKycSecretId: bankSecret, customerId: otherCustomer }))
      .rejects.toSatisfy(isRaisedException);
    await expect(payout({ mode: 'UPI', reference: 'R', sourceAccountId: bank })).rejects.toSatisfy(isCheckViolation);
    // A UPI id of another customer, a bank account in its place, or a replaced UPI id: refused by payouts_accounts_check.
    await expect(payout({ mode: 'UPI', reference: 'R2', sourceAccountId: bank, beneficiaryUpiSecretId: upiSecret, customerId: otherCustomer }))
      .rejects.toSatisfy(isRaisedException);
    await expect(payout({ mode: 'UPI', reference: 'R3', sourceAccountId: bank, beneficiaryUpiSecretId: bankSecret })).rejects.toSatisfy(isRaisedException);
    const [old] = await t.db.insert(kycSecrets).values({ customerId, kind: 'UPI_ID', ciphertext: 'v2.o', last4: 'mold', upiHandle: 'ybl', lookupHash: 'f'.repeat(64), supersededAt: new Date() }).returning();
    await expect(payout({ mode: 'UPI', reference: 'R4', sourceAccountId: bank, beneficiaryUpiSecretId: old!.id })).rejects.toSatisfy(isRaisedException);
    await expect(payout({ beneficiaryUpiSecretId: upiSecret })).rejects.toSatisfy(isCheckViolation); // only for UPI mode
    // The vault row: a UPI id carries its handle (and only a UPI id does).
    await expect(t.db.insert(kycSecrets).values({ customerId, kind: 'UPI_ID', ciphertext: 'v2.n', last4: 'abcd', lookupHash: HASH })).rejects.toSatisfy(isCheckViolation);
    await expect(t.db.insert(kycSecrets).values({ customerId, kind: 'BANK_ACCOUNT', ciphertext: 'v2.n', last4: '1111', upiHandle: 'okaxis', lookupHash: HASH }))
      .rejects.toSatisfy(isCheckViolation);
  });
  it('purpose and beneficiary: top-ups name their loan; others name their beneficiary; loan purposes need the customer', async () => {
    await expect(payout({ purpose: 'TOPUP' })).rejects.toSatisfy(isCheckViolation);
    await payout({ purpose: 'TOPUP', loanId: (await nativeLoan('4')).id });
    // Stage 5: a TAKEOVER_LENDER payout names its lender line (payouts_lender_line); a non-customer beneficiary still names
    // itself (OTHER here — schema.stage5.test.ts covers lender payouts).
    await expect(payout({ purpose: 'TAKEOVER_LENDER', beneficiaryType: 'LENDER', beneficiaryName: 'Other Finance Ltd' })).rejects.toSatisfy(isCheckViolation);
    await expect(payout({ purpose: 'OTHER', beneficiaryType: 'OTHER', customerId: null })).rejects.toSatisfy(isCheckViolation);
    await payout({ purpose: 'OTHER', beneficiaryType: 'OTHER', beneficiaryName: 'Other Finance Ltd' });
    await expect(payout({ beneficiaryType: 'OTHER', beneficiaryName: 'X', customerId: null })).rejects.toSatisfy(isCheckViolation);
    const p = await payout({ purpose: 'REFUND', amountPaise: 500n });
    await t.db.update(payouts).set({ status: 'PAID', checkedBy: acc2, checkedAt: new Date(), ledgerTransactionId: await posted() }).where(eq(payouts.id, p.id));
    const q = await payout();
    await expect(t.db.update(payouts).set({ purpose: 'REFUND' }).where(eq(payouts.id, q.id))).rejects.toSatisfy(isRaisedException);
  });
});

describe('loans: NATIVE needs a bookable (stored v2) scheme version', () => {
  it('refuses no scheme, an upgraded v1 version and a v2 row carrying an assumed list', async () => {
    const base = { customerId, concernId, type: 'GOLD' as const, principalPaise: 100n, source: 'NATIVE' as const };
    await expect(t.db.insert(loans).values({ ...base, subHead: 'GRC N1' })).rejects.toSatisfy(isRaisedException);
    const v1 = await insertTestScheme(t.db, concernId, { interestMethod: 'MONTHLY', rateBps: 300 });
    await expect(t.db.insert(loans).values({ ...base, subHead: 'GRC N2', ...v1 })).rejects.toSatisfy(isRaisedException);
    const assumed = await insertTestScheme(t.db, concernId, { ...TEST_SCHEME_CONFIG_V2, assumed: ['penalFrom'] });
    await expect(t.db.insert(loans).values({ ...base, subHead: 'GRC N3', ...assumed })).rejects.toSatisfy(isRaisedException);
    const [ok] = await t.db.insert(loans).values({ ...base, subHead: 'GRC N4', ...scheme }).returning();
    await expect(t.db.update(loans).set({ schemeId: v1.schemeId, schemeVersion: 1 }).where(eq(loans.id, ok!.id))).rejects.toSatisfy(isRaisedException);
  });
  it('the test scheme config passes the domain v2 rules', () => {
    expect(schemeConfigV2For('GOLD').safeParse(TEST_SCHEME_CONFIG_V2).success).toBe(true);
  });
});

describe('jewels: released once', () => {
  it('a jewel in a lot is released only with its request and PART_RELEASE lot change, nothing else changes', async () => {
    const a = await appraisal();
    const [j] = await t.db.insert(jewels).values({
      appraisalId: a.id, lineNo: 1, description: 'Ring', category: 'RING', grossMg: 5000, stoneMg: 0, netMg: 5000, testedPurityPpt: 916, purityPpt: 916,
      testMethod: 'XRF', createdBy: appraiser,
    }).returning();
    const r = await request();
    await expect(t.db.update(jewels).set({ releasedAt: new Date(), releasedByRequestId: r.id }).where(eq(jewels.id, j!.id))).rejects.toSatisfy(isRaisedException);
    await t.db.update(appraisals).set({
      status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 1, metalValuePaise: 1n,
    }).where(eq(appraisals.id, a.id));
    await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a.id));
    const l = await insertTestGoldLot(t.db, { lotNo: 'LOT700001', ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 5000, referenceNetMg: 5000 }, { holderStaffId: appraiser });
    await t.db.update(jewels).set({ goldLotId: l!.id }).where(eq(jewels.id, j!.id));
    // m-C3: the release guard (BEFORE trigger) refuses a release without its request before the CHECK is reached.
    await expect(t.db.update(jewels).set({ releasedAt: new Date() }).where(eq(jewels.id, j!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(jewels).set({ releasedAt: new Date(), releasedByRequestId: r.id, description: 'x' }).where(eq(jewels.id, j!.id)))
      .rejects.toSatisfy(isRaisedException);
    // Final review m-C3: the request alone is not enough — only its PART_RELEASE lot change in the same transaction
    // releases a jewel (the lending part-release tests release one for real).
    await expect(t.db.update(jewels).set({ releasedAt: new Date(), releasedByRequestId: r.id }).where(eq(jewels.id, j!.id))).rejects.toSatisfy(isRaisedException);
  });
});
