import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { DEFAULT_GOLD_LOAN_CHAIN, DEFAULT_GOLD_LOAN_CHAIN_VERSION, chainDefinitionSchema, templateBodySchema } from '@mmgc/domain';
import { createTestDb, insertTestGoldLot, insertTestScheme, type TestDb } from './testing';
import type { DbOrTx } from './client';
import {
  appraisals, approvalChainVersions, approvals, branches, concerns, counters, customers, documentTemplateVersions, documents,
  generatedDocuments, goldLotChanges, goldLotFreezes, goldLots, goldRates, jewels, ledgerAccountBalances, ledgerAccounts, ledgerEntries, ledgerTransactions, loanGoldRates,
  kycSecrets, loans, payouts, requestHistory, requestTypes, requests, settings, staff,
} from './schema';
import { isCheckViolation, isRaisedException, isUniqueViolation } from './errors';

let t: TestDb;
let branchId: string;
let concernId: string;
let ops: string;
let appraiser: string;
let acc1: string;
let acc2: string;
let customerId: string;
let cashAccount: string;
let principalAccount: string;
let bankAccount: string;
let bankSecret: string;
let scheme: { schemeId: string; schemeVersion: number };
const HASH = 'b'.repeat(64);

const mkStaff = async (mobile: string) =>
  (await t.db.insert(staff).values({ name: `S${mobile}`, mobile, pinHash: 'x', branchId, department: 'OPERATIONS' }).returning())[0]!.id;

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await t.db.insert(branches).values({ code: 'HO', name: 'Head Office' }).returning())[0]!.id;
  concernId = (await t.db.insert(concerns).values({ code: 'GRC', name: 'GRC' }).returning())[0]!.id;
  ops = await mkStaff('9000000101');
  appraiser = await mkStaff('9000000102');
  acc1 = await mkStaff('9000000103');
  acc2 = await mkStaff('9000000104');
  customerId = (await t.db.insert(customers).values({ cid: 'CID0001', branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning())[0]!.id;
  cashAccount = (await t.db.insert(ledgerAccounts).values({ code: 'CASH:HO', name: 'Cash HO', type: 'ASSET', kind: 'CASH', branchId }).returning())[0]!.id;
  principalAccount = (await t.db.insert(ledgerAccounts).values({
    code: 'LOAN_PRINCIPAL:GRC:GOLD', name: 'Gold loans GRC', type: 'ASSET', kind: 'LOAN_PRINCIPAL', concernId, loanType: 'GOLD',
  }).returning())[0]!.id;
  bankAccount = (await t.db.insert(ledgerAccounts).values({ code: 'BANK:MAIN', name: 'Bank', type: 'ASSET', kind: 'BANK' }).returning())[0]!.id;
  bankSecret = (await t.db.insert(kycSecrets).values({ customerId, kind: 'BANK_ACCOUNT', ciphertext: 'v2.x', last4: '1234', lookupHash: HASH }).returning())[0]!.id;
  scheme = await insertTestScheme(t.db, concernId);
});
afterAll(async () => { await t.drop(); });

const appraisal = async (status: 'DRAFT' = 'DRAFT') =>
  (await t.db.insert(appraisals).values({ customerId, branchId, appraiserStaffId: appraiser, status }).returning())[0]!;

const jewel = (appraisalId: string, over: Partial<typeof jewels.$inferInsert> = {}) =>
  t.db.insert(jewels).values({
    appraisalId, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 10_250, stoneMg: 250, netMg: 10_000,
    testedPurityPpt: 916, purityPpt: 916, testMethod: 'TOUCHSTONE', createdBy: appraiser, ...over,
  }).returning();

const complete = (id: string) =>
  t.db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 10_000, metalValuePaise: 1n,
  }).where(eq(appraisals.id, id));

// Stage 4: a lot is made with its INTAKE event (at the branch COUNTER, held by the appraiser) in one transaction.
const lot = async (n: number, alsoInTx?: Parameters<typeof insertTestGoldLot>[2]['alsoInTx']) =>
  insertTestGoldLot(t.db, { lotNo: `LOT${String(n).padStart(6, '0')}`, ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 10_250, referenceNetMg: 10_000 },
    { holderStaffId: appraiser, alsoInTx });

let refNo = 0;
const request = async (over: Partial<typeof requests.$inferInsert> = {}) =>
  (await t.db.insert(requests).values({
    ref: `REQ${String(++refNo).padStart(6, '0')}`, type: 'GOLD_LOAN', chainVersion: DEFAULT_GOLD_LOAN_CHAIN_VERSION, customerId, branchId,
    currentStep: 'APPRAISER_CHECK', assigneeRole: 'APPRAISER', stepStartedAt: new Date(), amountPaise: 1_000_000n, raisedBy: ops, ...over,
  }).returning())[0]!;

describe('seed rows', () => {
  it('seeds the gold-lot and request counters, the GOLD_LOAN type and its default chain (current = version 2)', async () => {
    const c = await t.db.select().from(counters);
    expect(c.map((r) => [r.name, r.nextValue]).sort()).toEqual([
      ['custody.audit', 1], ['custody.handover', 1], ['customer.cid', 1], ['gold.lot', 1],
      ['ipm.ref', 1], // Stage 7 · A (0046)
      ['margin_call.ref', 1], // Stage 6 · E1 (0041)
      ['pledge.ref', 1], // Stage 7 · B (0047)
      ['purchase.ref', 1], ['recovery.ref', 1], // Stage 6 · E2 (0042)
      ['request.ref', 1],
      ['takeover.ref', 1], // Stage 5 (0031)
    ]);
    // Stage 3b seeds its own request types after GOLD_LOAN (schema.stage3b.test.ts).
    expect((await t.db.select().from(requestTypes)).map((r) => r.code)).toContain('GOLD_LOAN');
    const chains = await t.db.select().from(approvalChainVersions).where(eq(approvalChainVersions.requestType, 'GOLD_LOAN')).orderBy(approvalChainVersions.version);
    expect(chains.map((r) => r.version)).toEqual([1, DEFAULT_GOLD_LOAN_CHAIN_VERSION]);
    expect(chainDefinitionSchema.parse(chains.at(-1)!.definition)).toEqual(DEFAULT_GOLD_LOAN_CHAIN);
  });
  it('seeds DRAFT English agreements whose bodies pass the template rules; v2 states the scheme terms', async () => {
    const rows = await t.db.select().from(documentTemplateVersions).orderBy(documentTemplateVersions.version);
    expect(rows.map((r) => [r.kind, r.language, r.version, r.isDraft])).toEqual([['LOAN_AGREEMENT', 'en', 1, true], ['LOAN_AGREEMENT', 'en', 2, true]]);
    for (const r of rows) {
      expect(templateBodySchema.safeParse(r.body).success).toBe(true);
      expect(r.body).toContain('DRAFT');
    }
    expect(rows[1]!.body).toContain('{{schemeTerms}}');
    expect(rows[1]!.body).toContain('{{tenureEndDate}}');
  });
});

describe('jewels', () => {
  it('net = gross − stone, stone lighter than gross', async () => {
    const a = await appraisal();
    await expect(jewel(a.id, { netMg: 10_250 })).rejects.toSatisfy(isCheckViolation);
    await expect(jewel(a.id, { stoneMg: 10_250, netMg: 0 })).rejects.toSatisfy(isCheckViolation);
    await jewel(a.id);
  });
  it('a valuation purity that differs from the test needs a reason; HUID is 6 characters', async () => {
    const a = await appraisal();
    await expect(jewel(a.id, { purityPpt: 999 })).rejects.toSatisfy(isCheckViolation);
    await expect(jewel(a.id, { purityPpt: 999, purityOverrideReason: '  ' })).rejects.toSatisfy(isCheckViolation);
    await expect(jewel(a.id, { huid: 'abc123' })).rejects.toSatisfy(isCheckViolation);
    await jewel(a.id, { purityPpt: 750, purityOverrideReason: 'Valued at the lower band', huid: 'AB12CD', photoSha256: HASH });
  });
  it('change only while the appraisal is a draft', async () => {
    const a = await appraisal();
    const [j] = await jewel(a.id);
    await t.db.update(jewels).set({ stoneMg: 300, netMg: 9_950 }).where(eq(jewels.id, j!.id));
    await complete(a.id);
    await expect(t.db.update(jewels).set({ description: 'Ring' }).where(eq(jewels.id, j!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(jewels).where(eq(jewels.id, j!.id))).rejects.toSatisfy(isRaisedException);
    await expect(jewel(a.id, { lineNo: 2 })).rejects.toSatisfy(isRaisedException);
  });
  it('booking puts the jewels of a USED appraisal into a lot once; then they never change', async () => {
    const a = await appraisal();
    const [j] = await jewel(a.id);
    await complete(a.id);
    const l = await lot(1);
    await expect(t.db.update(jewels).set({ goldLotId: l.id }).where(eq(jewels.id, j!.id))).rejects.toSatisfy(isRaisedException); // not USED yet
    await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a.id));
    await expect(t.db.update(jewels).set({ goldLotId: l.id, description: 'x' }).where(eq(jewels.id, j!.id))).rejects.toSatisfy(isRaisedException);
    await t.db.update(jewels).set({ goldLotId: l.id }).where(eq(jewels.id, j!.id));
    await expect(t.db.update(jewels).set({ goldLotId: null }).where(eq(jewels.id, j!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(appraisals).set({ notes: 'x' }).where(eq(appraisals.id, a.id))).rejects.toSatisfy(isRaisedException);
  });
});

describe('appraisals and gold lots', () => {
  it('a completed appraisal carries its valuation; drafts have none', async () => {
    const a = await appraisal();
    await expect(t.db.update(appraisals).set({ status: 'COMPLETED' }).where(eq(appraisals.id, a.id))).rejects.toSatisfy(isCheckViolation);
    await expect(t.db.update(appraisals).set({ status: 'CANCELLED' }).where(eq(appraisals.id, a.id))).rejects.toSatisfy(isCheckViolation);
    await t.db.update(appraisals).set({ status: 'CANCELLED', cancelReason: 'Customer left' }).where(eq(appraisals.id, a.id));
  });
  it('lot number format, reference weights, frozen needs a reason, never deleted', async () => {
    await expect(t.db.insert(goldLots).values({ lotNo: 'PKT1', ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 1, referenceNetMg: 1 }))
      .rejects.toSatisfy(isCheckViolation);
    await expect(t.db.insert(goldLots).values({ lotNo: 'LOT900001', ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 1, referenceNetMg: 2 }))
      .rejects.toSatisfy(isCheckViolation);
    await expect(t.db.insert(goldLots).values({ lotNo: 'LOT900002', ownerKind: 'LOAN', branchId, referenceGrossMg: 2, referenceNetMg: 1 }))
      .rejects.toSatisfy(isCheckViolation);
    const l = await lot(900003);
    // Stage 4: frozen changes only with a freeze row in the same transaction (gold_lots_custody_guard, schema.stage4.test.ts);
    // the 3a CHECK (frozen ⇔ reason + time) still holds underneath it.
    await expect(t.db.transaction(async (tx) => {
      await tx.insert(goldLotFreezes).values({ lotId: l.id, cause: 'STAFF_FLAG', raisedBy: ops, note: 'Clasp looks different' });
      await tx.update(goldLots).set({ frozen: true }).where(eq(goldLots.id, l.id));
    })).rejects.toSatisfy(isCheckViolation);
    await t.db.transaction(async (tx) => {
      await tx.insert(goldLotFreezes).values({ lotId: l.id, cause: 'STAFF_FLAG', raisedBy: ops, note: 'Clasp looks different' });
      await tx.update(goldLots).set({ frozen: true, frozenReason: 'Clasp looks different', frozenAt: new Date(), frozenBy: ops }).where(eq(goldLots.id, l.id));
    });
    await expect(t.db.delete(goldLots).where(eq(goldLots.id, l.id))).rejects.toSatisfy(isRaisedException);
  });
  it('one open loan per gold lot; a lot can move to a renewal once the old loan is closed', async () => {
    const mk = (db: DbOrTx, lotId: string, n: number) =>
      db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead: `GRC R${n}`, principalPaise: 100n, source: 'NATIVE', goldLotId: lotId, ...scheme }).returning();
    let first = '';
    // Stage 4: the first loan is set with the lot's INTAKE in the same transaction (loans_gold_lot_guard).
    const l = await lot(900004, async (tx, x) => { first = (await mk(tx, x.id, 1))[0]!.id; });
    await expect(t.db.transaction(async (tx) => {
      await tx.insert(goldLotChanges).values({ lotId: l.id, kind: 'RENEWAL_REPOINT', loanFromId: first, loanToId: first, reason: 'x', recordedBy: ops });
    })).rejects.toSatisfy(isCheckViolation);
    await t.db.update(loans).set({ status: 'CLOSED' }).where(eq(loans.id, first));
    // A renewal re-points the gold to a new loan with a RENEWAL_REPOINT lot change in the same transaction (3b), for its
    // LOAN_RENEWAL request (Stage 3b guard gold_lot_changes_3b_before_insert).
    const renewalRequest = await request({
      // Approved (COMPLETED) — review I4 (0026).
      type: 'LOAN_RENEWAL', chainVersion: 1, status: 'COMPLETED', closedAt: new Date(), currentStep: null, assigneeRole: null, loanId: first, data: { loanId: first, lotId: l.id },
    });
    await t.db.transaction(async (tx) => {
      const [renewal] = await mk(tx, l.id, 3);
      await tx.insert(goldLotChanges).values({
        lotId: l.id, kind: 'RENEWAL_REPOINT', loanFromId: first, loanToId: renewal!.id, requestId: renewalRequest.id, reason: 'Renewal', recordedBy: ops,
      });
    });
  });
  it('loan gold-rate pins are append-only', async () => {
    const [r] = await t.db.insert(goldRates).values({ rateDate: '2026-11-28', purity: 916, ratePaisePerGram: 700_000n, proposedBy: ops }).returning();
    const [ln] = await t.db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead: 'GRC P1', principalPaise: 100n, source: 'NATIVE', ...scheme }).returning();
    await t.db.insert(loanGoldRates).values({ loanId: ln!.id, purity: 916, goldRateId: r!.id });
    await expect(t.db.delete(loanGoldRates).where(eq(loanGoldRates.loanId, ln!.id))).rejects.toSatisfy(isRaisedException);
  });
});

describe('requests, history and approvals', () => {
  it('pending ⇔ current step; closed ⇔ closed_at; ref format', async () => {
    await expect(request({ currentStep: null })).rejects.toSatisfy(isCheckViolation);
    await expect(request({ status: 'COMPLETED', currentStep: null })).rejects.toSatisfy(isCheckViolation);
    await expect(request({ ref: 'R1' })).rejects.toSatisfy(isCheckViolation);
    await expect(request({ assigneeRole: null })).rejects.toSatisfy(isCheckViolation);
    await expect(request({ chainVersion: 99 })).rejects.toThrow(); // FK to the chain version
  });
  it('one open request per appraisal', async () => {
    const a = await appraisal();
    await complete(a.id);
    await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a.id));
    await request({ appraisalId: a.id });
    await expect(request({ appraisalId: a.id })).rejects.toSatisfy(isUniqueViolation);
  });
  it('the raiser can never decide a step, even if the app sends someone else as raiser', async () => {
    const r = await request();
    await expect(t.db.insert(approvals).values({ requestId: r.id, round: 1, stepCode: 'APPRAISER_CHECK', stepKind: 'CHECK', decision: 'APPROVED', decidedBy: ops, raiserStaffId: appraiser }))
      .rejects.toSatisfy(isCheckViolation);
    const [ok] = await t.db.insert(approvals).values({ requestId: r.id, round: 1, stepCode: 'APPRAISER_CHECK', stepKind: 'CHECK', decision: 'APPROVED', decidedBy: appraiser, raiserStaffId: appraiser }).returning();
    expect(ok!.raiserStaffId).toBe(ops);
    await expect(t.db.insert(approvals).values({ requestId: r.id, round: 1, stepCode: 'APPRAISER_CHECK', stepKind: 'CHECK', decision: 'APPROVED', decidedBy: acc1, raiserStaffId: ops }))
      .rejects.toSatisfy(isUniqueViolation);
    await expect(t.db.update(approvals).set({ reason: 'x' }).where(eq(approvals.id, ok!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(approvals).where(eq(approvals.id, ok!.id))).rejects.toSatisfy(isRaisedException);
  });
  it('a return or rejection needs a reason; a policy approval names its policy and evidence', async () => {
    const r = await request();
    const base = { requestId: r.id, round: 1, stepKind: 'APPROVE' as const, raiserStaffId: ops };
    await expect(t.db.insert(approvals).values({ ...base, stepCode: 'OH_APPROVAL', decision: 'RETURNED', decidedBy: acc1 })).rejects.toSatisfy(isCheckViolation);
    await expect(t.db.insert(approvals).values({ ...base, stepCode: 'OH_APPROVAL', decision: 'APPROVED', decidedBy: null })).rejects.toSatisfy(isCheckViolation);
    await expect(t.db.insert(approvals).values({ ...base, stepCode: 'OH_APPROVAL', decision: 'APPROVED', decidedBy: null, policyCode: 'REPEAT_SMALL', evidence: { ltvBps: 6000 } }))
      .rejects.toSatisfy(isCheckViolation);
    // Stage 3b review I3 (0026): the named version must be the current ACTIVE version of a policy for this request type
    // (a gold loan is never approved by policy — REPEAT_CUSTOMER_GOLD_LOAN only routes); schema.stage3b.test.ts has the path.
    await expect(t.db.insert(approvals).values({ ...base, stepCode: 'OH_APPROVAL', decision: 'APPROVED', decidedBy: null, policyCode: 'REPEAT_SMALL', policyVersion: 1, evidence: { ltvBps: 6000 } }))
      .rejects.toSatisfy(isRaisedException);
  });
  it('history is append-only and needs reasons for returns', async () => {
    const r = await request();
    await expect(t.db.insert(requestHistory).values({ requestId: r.id, seq: 1, action: 'RETURNED', round: 1 })).rejects.toSatisfy(isCheckViolation);
    const [h] = await t.db.insert(requestHistory).values({ requestId: r.id, seq: 1, action: 'SUBMITTED', round: 1, actorStaffId: ops, toStatus: 'PENDING' }).returning();
    await expect(t.db.update(requestHistory).set({ reason: 'x' }).where(eq(requestHistory.id, h!.id))).rejects.toSatisfy(isRaisedException);
  });
  it('the raiser and type never change, a closed request is never reopened, requests are never deleted', async () => {
    const r = await request();
    await expect(t.db.update(requests).set({ raisedBy: acc1 }).where(eq(requests.id, r.id))).rejects.toSatisfy(isRaisedException);
    await t.db.update(requests).set({ status: 'REJECTED', currentStep: null, closedAt: new Date() }).where(eq(requests.id, r.id));
    await expect(t.db.update(requests).set({ status: 'PENDING', currentStep: 'X', closedAt: null }).where(eq(requests.id, r.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(requests).where(eq(requests.id, r.id))).rejects.toSatisfy(isRaisedException);
  });
  it('chain versions are append-only', async () => {
    await expect(t.db.update(approvalChainVersions).set({ note: 'x' })).rejects.toSatisfy(isRaisedException);
  });
});

const payout = async (over: Partial<typeof payouts.$inferInsert> = {}) => {
  const r = await request({ status: 'COMPLETED', currentStep: null, closedAt: new Date() });
  return t.db.insert(payouts).values({
    requestId: r.id, purpose: 'LOAN_DISBURSAL', beneficiaryType: 'CUSTOMER', customerId, branchId, amountPaise: 1_500_000n, mode: 'CASH',
    sourceAccountId: cashAccount, preparedBy: acc1, ...over,
  }).returning();
};
const bank = (over: Partial<typeof payouts.$inferInsert> = {}) =>
  ({ mode: 'BANK' as const, reference: 'UTR1', sourceAccountId: bankAccount, beneficiaryKycSecretId: bankSecret, ...over });

describe('payouts', () => {
  it('the checker must differ from the preparer (DB CHECK)', async () => {
    const [p] = await payout();
    await expect(t.db.update(payouts).set({ checkedBy: acc1, checkedAt: new Date() }).where(eq(payouts.id, p!.id))).rejects.toSatisfy(isCheckViolation);
    await t.db.update(payouts).set({ checkedBy: acc2, checkedAt: new Date() }).where(eq(payouts.id, p!.id));
  });
  it('BANK and UPI need a reference; PAID needs the checker, loan and ledger transaction', async () => {
    await expect(payout({ mode: 'UPI', sourceAccountId: bankAccount })).rejects.toSatisfy(isCheckViolation);
    const [p] = await payout(bank({ reference: 'UTR123', amountPaise: 50_000_000n }));
    await expect(t.db.update(payouts).set({ status: 'PAID', checkedBy: acc2, checkedAt: new Date() }).where(eq(payouts.id, p!.id))).rejects.toSatisfy(isCheckViolation);
  });
  it('cash at or above the default limit (₹20,000) is refused at the DB', async () => {
    await payout({ amountPaise: 1_999_999n });
    await expect(payout({ amountPaise: 2_000_000n })).rejects.toSatisfy(isRaisedException);
    await payout(bank({ amountPaise: 2_000_000n, reference: 'UTR9' }));
  });
  it('a cancelled payout never changes; a PAID one neither; a live payout per request', async () => {
    const [p] = await payout();
    const again = { requestId: p!.requestId, purpose: 'LOAN_DISBURSAL' as const, beneficiaryType: 'CUSTOMER' as const, customerId, branchId, amountPaise: 100n, mode: 'CASH' as const, sourceAccountId: cashAccount, preparedBy: acc1 };
    await expect(t.db.insert(payouts).values(again)).rejects.toSatisfy(isUniqueViolation);
    await expect(t.db.update(payouts).set({ amountPaise: 200n }).where(eq(payouts.id, p!.id))).rejects.toSatisfy(isRaisedException);
    await t.db.update(payouts).set({ status: 'CANCELLED', cancelledBy: acc2, cancelledAt: new Date(), cancelReason: 'Wrong mode' }).where(eq(payouts.id, p!.id));
    await expect(t.db.update(payouts).set({ reference: 'x' }).where(eq(payouts.id, p!.id))).rejects.toSatisfy(isRaisedException);
    // D-1 (integration): one payout per request round — a cancelled payout sends the request to a new round first.
    await expect(t.db.insert(payouts).values(again)).rejects.toSatisfy(isUniqueViolation);
    await t.db.update(requests).set({ round: 2 }).where(eq(requests.id, p!.requestId));
    await t.db.insert(payouts).values(again);
    await expect(t.db.delete(payouts).where(eq(payouts.id, p!.id))).rejects.toSatisfy(isRaisedException);
  });
  // Last in this block: it saves cash.limits settings.
  it('uses the latest saved cash limit, and fails closed when it cannot be read', async () => {
    await t.db.insert(settings).values({ key: 'cash.limits', version: 1, value: { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '1000000' } });
    await expect(payout({ amountPaise: 1_500_000n })).rejects.toSatisfy(isRaisedException);
    await payout({ amountPaise: 999_999n });
    await t.db.insert(settings).values({ key: 'cash.limits', version: 2, value: { receiptBlockAtPaise: '20000000' } });
    await expect(payout({ amountPaise: 100n })).rejects.toSatisfy(isRaisedException);
    await t.db.insert(settings).values({ key: 'cash.limits', version: 3, value: { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '2000000' } });
    await payout({ amountPaise: 100n });
  });
});

describe('ledger', () => {
  const txn = (tx: Parameters<Parameters<typeof t.db.transaction>[0]>[0], over: Partial<typeof ledgerTransactions.$inferInsert> = {}) =>
    tx.insert(ledgerTransactions).values({ kind: 'DISBURSAL', businessDate: '2026-11-28', narration: 'Gold loan GRC 1', branchId, ...over }).returning();
  const line = (transactionId: string, lineNo: number, accountId: string, side: 'DR' | 'CR', amountPaise: bigint) =>
    ({ transactionId, lineNo, accountId, side, amountPaise });

  it('a balanced transaction commits and shows in the derived balances', async () => {
    const id = await t.db.transaction(async (tx) => {
      const [x] = await txn(tx);
      await tx.insert(ledgerEntries).values([line(x!.id, 1, principalAccount, 'DR', 5_000_000n), line(x!.id, 2, cashAccount, 'CR', 5_000_000n)]);
      return x!.id;
    });
    expect((await t.db.select().from(ledgerEntries).where(eq(ledgerEntries.transactionId, id))).length).toBe(2);
    const [bal] = await t.db.select().from(ledgerAccountBalances).where(eq(ledgerAccountBalances.accountId, cashAccount));
    expect(bal!.creditPaise).toBeGreaterThanOrEqual(5_000_000n);
  });
  it('an unbalanced, single-line or empty transaction is refused at commit', async () => {
    await expect(t.db.transaction(async (tx) => {
      const [x] = await txn(tx);
      await tx.insert(ledgerEntries).values([line(x!.id, 1, principalAccount, 'DR', 100n), line(x!.id, 2, cashAccount, 'CR', 99n)]);
    })).rejects.toSatisfy(isRaisedException);
    await expect(t.db.transaction(async (tx) => {
      const [x] = await txn(tx);
      await tx.insert(ledgerEntries).values([line(x!.id, 1, principalAccount, 'DR', 100n)]);
    })).rejects.toSatisfy(isRaisedException);
    await expect(t.db.transaction(async (tx) => { await txn(tx); })).rejects.toSatisfy(isRaisedException);
  });
  it('amounts are positive; entries and transactions are append-only', async () => {
    await expect(t.db.transaction(async (tx) => {
      const [x] = await txn(tx);
      await tx.insert(ledgerEntries).values([line(x!.id, 1, principalAccount, 'DR', 0n), line(x!.id, 2, cashAccount, 'CR', 0n)]);
    })).rejects.toSatisfy(isCheckViolation);
    await expect(t.db.update(ledgerEntries).set({ memo: 'x' })).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(ledgerTransactions)).rejects.toSatisfy(isRaisedException);
    await expect(t.db.execute(sql`TRUNCATE ledger_entries CASCADE`)).rejects.toSatisfy(isRaisedException);
  });
  it('a reversal names its original and a reason; one reversal per original', async () => {
    const [orig] = await t.db.select().from(ledgerTransactions).limit(1);
    const reverse = () => t.db.transaction(async (tx) => {
      const [x] = await txn(tx, { kind: 'REVERSAL', reversesId: orig!.id, reason: 'Wrong amount' });
      await tx.insert(ledgerEntries).values([line(x!.id, 1, cashAccount, 'DR', 5_000_000n), line(x!.id, 2, principalAccount, 'CR', 5_000_000n)]);
    });
    await expect(t.db.transaction(async (tx) => { await txn(tx, { kind: 'REVERSAL' }); })).rejects.toSatisfy(isCheckViolation);
    await reverse();
    await expect(reverse()).rejects.toSatisfy(isUniqueViolation);
  });
  it('account kind matches its type; code/type/kind never change; accounts are never deleted', async () => {
    await expect(t.db.insert(ledgerAccounts).values({ code: 'INTEREST_INCOME:GRC:GOLD', name: 'x', type: 'ASSET', kind: 'INTEREST_INCOME', concernId, loanType: 'GOLD' }))
      .rejects.toSatisfy(isCheckViolation);
    await expect(t.db.insert(ledgerAccounts).values({ code: 'CASH:B9', name: 'x', type: 'ASSET', kind: 'CASH' })).rejects.toSatisfy(isCheckViolation);
    await expect(t.db.insert(ledgerAccounts).values({ code: 'cash ho', name: 'x', type: 'ASSET', kind: 'OTHER' })).rejects.toSatisfy(isCheckViolation);
    await t.db.update(ledgerAccounts).set({ name: 'Cash — Head Office' }).where(eq(ledgerAccounts.id, cashAccount));
    await expect(t.db.update(ledgerAccounts).set({ code: 'CASH:X' }).where(eq(ledgerAccounts.id, cashAccount))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(ledgerAccounts).where(eq(ledgerAccounts.id, cashAccount))).rejects.toSatisfy(isRaisedException);
  });
});

describe('templates and generated documents', () => {
  it('template versions are append-only and unique per kind, language and version', async () => {
    await expect(t.db.insert(documentTemplateVersions).values({ kind: 'LOAN_AGREEMENT', language: 'en', version: 1, body: 'x', isDraft: true }))
      .rejects.toSatisfy(isUniqueViolation);
    await expect(t.db.update(documentTemplateVersions).set({ isDraft: false })).rejects.toSatisfy(isRaisedException);
  });
  it('a generated agreement names its template version; generated links are append-only', async () => {
    const [ln] = await t.db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead: 'GRC D1', principalPaise: 100n, source: 'NATIVE', ...scheme }).returning();
    const doc = (n: number) => t.db.insert(documents).values({
      customerId, loanId: ln!.id, type: 'LOAN_AGREEMENT', category: 'LOAN_AGREEMENT', s3Key: `vault/x/${n}.pdf`, sha256: HASH, mime: 'application/pdf', sizeBytes: 10, uploadedBy: ops,
    }).returning();
    const [d1] = await doc(1);
    // Several agreements per customer are fine (one per loan); a second current one for the same loan is not (security m5).
    await expect(doc(2)).rejects.toSatisfy(isUniqueViolation);
    await expect(t.db.insert(generatedDocuments).values({ documentId: d1!.id, kind: 'LOAN_AGREEMENT', isDraft: true, dataSha256: HASH })).rejects.toSatisfy(isCheckViolation);
    const [tpl] = await t.db.select().from(documentTemplateVersions).where(and(eq(documentTemplateVersions.kind, 'LOAN_AGREEMENT'), eq(documentTemplateVersions.version, 1)));
    const [g] = await t.db.insert(generatedDocuments).values({ documentId: d1!.id, kind: 'LOAN_AGREEMENT', templateVersionId: tpl!.id, isDraft: true, dataSha256: HASH }).returning();
    await expect(t.db.delete(generatedDocuments).where(eq(generatedDocuments.id, g!.id))).rejects.toSatisfy(isRaisedException);
  });
  it('customer-level identity documents are still one current per type', async () => {
    const d = () => t.db.insert(documents).values({
      customerId, type: 'PAN', category: 'IDENTITY', s3Key: `vault/pan/${Math.random()}`, sha256: HASH, mime: 'image/png', sizeBytes: 1, uploadedBy: ops,
    });
    await d();
    await expect(d()).rejects.toSatisfy(isUniqueViolation);
  });
});
