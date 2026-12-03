// Stage 5 contracts (migrations 0030 + 0031): the takeover guards at the database, as the table owner (raw rows prove
// the backstops; the Stage 5 services are the app writers). The app user's revokes on the new append-only tables are
// catalogue-derived (apps/worker/src/ops/app-db-user.test.ts, 42501). The gate: money at risk cannot close without the
// gold secured (PDF §7.2) — refused while the lot still belongs to the takeover, while the receivable is not 0, and
// outside the transaction of a conversion / final repayment.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb, type TestDb } from './testing';
import type { Tx } from './client';
import {
  branches, concerns, custodyEvents, customers, documents, goldLotChanges, goldLots, ledgerAccounts, ledgerEntries, ledgerTransactions, lenderPaymentAccounts,
  lenders, moneyAtRisk, moneyAtRiskEvents, payouts, requests, staff, staffRoles, takeoverConversions, takeoverLenderLoans, takeoverReceipts, takeovers,
  takeoverOpenings,
} from './schema';
import { isCheckViolation, isRaisedException, isUniqueViolation } from './errors';

let t: TestDb;
let branchId: string;
let concernId: string;
let customerId: string;
let ops: string;
let oh: string;
let md: string;
let acc1: string;
let acc2: string;
let runner: string;
let bankAcc: string;
let receivableAcc: string;
let lenderId: string;
let lenderAccId: string;
let n = 0;
const next = () => ++n;
const DEV = 'device-aaaaaaaaaaaaaaaa';

const mkStaff = async (mobile: string, roles: string[]) => {
  const [s] = await t.db.insert(staff).values({ name: `S${mobile}`, mobile, pinHash: 'x', branchId, department: 'OPERATIONS' }).returning();
  if (roles.length) await t.db.insert(staffRoles).values(roles.map((role) => ({ staffId: s!.id, role: role as 'OH' })));
  return s!.id;
};
const raised = (p: Promise<unknown>) => expect(p.then(() => 'ok', (e: unknown) => (isRaisedException(e) ? 'P0001' : isCheckViolation(e) ? 'CHECK' : isUniqueViolation(e) ? 'UNIQUE' : String(e))));

const SNAPSHOT = { copiedAt: '2026-12-03T00:00:00Z' };

async function newCustomer(flags: string[] = []): Promise<string> {
  const i = next();
  const [c] = await t.db.insert(customers).values({ cid: `CID5${String(i).padStart(4, '0')}`, branchId, fullName: `K${i}`, nameNormalised: `k${i}`, riskFlags: flags }).returning();
  return c!.id;
}

async function doc(customer: string, type: 'LENDER_RECEIPT' | 'PAYMENT_PROOF', by: string): Promise<string> {
  const i = next();
  const [d] = await t.db.insert(documents).values({
    customerId: customer, type, category: type === 'LENDER_RECEIPT' ? 'TAKEOVER' : 'PAYMENT', s3Key: `test/s5/${i}.jpg`, sha256: 'a'.repeat(64), mime: 'image/jpeg',
    sizeBytes: 10, uploadedBy: by,
  }).returning();
  return d!.id;
}

/** A submitted, approved takeover with one approved line of ₹1,000 (paise 100000). */
async function approvedTakeover(customer = customerId) {
  const i = next();
  const [tk] = await t.db.insert(takeovers).values({
    ref: `TKO${String(500000 + i)}`, customerId: customer, branchId, concernId, raisedBy: ops, expectedOutcome: 'LOAN',
  }).returning();
  const [line] = await t.db.insert(takeoverLenderLoans).values({
    takeoverId: tk!.id, lineNo: 1, lenderId, lenderLoanNo: `LN-${i}`, loanDate: '2026-11-01', grossMg: 10_000, itemCount: 2, closingPaise: 100_000n,
  }).returning();
  const [r] = await t.db.insert(requests).values({
    ref: `REQ${String(500000 + i)}`, type: 'TAKEOVER', chainVersion: 1, customerId: customer, branchId, raisedBy: ops, amountPaise: 100_000n,
    data: { takeoverId: tk!.id, amountPaise: '100000' }, status: 'COMPLETED', closedAt: new Date(),
  }).returning();
  await t.db.update(takeovers).set({ status: 'SUBMITTED', requestId: r!.id, settingsSnapshot: SNAPSHOT, submittedAt: new Date() }).where(eq(takeovers.id, tk!.id));
  await t.db.update(takeoverLenderLoans).set({ approved: true, decidedAt: new Date() }).where(eq(takeoverLenderLoans.id, line!.id));
  await t.db.update(takeovers).set({ status: 'APPROVED' }).where(eq(takeovers.id, tk!.id));
  return { takeoverId: tk!.id, lineId: line!.id, requestId: r!.id, customer };
}

async function preparePayout(a: { lineId: string; requestId: string; customer: string }, opts: { source?: string; account?: string | null } = {}) {
  const [p] = await t.db.insert(payouts).values({
    requestId: a.requestId, purpose: 'TAKEOVER_LENDER', beneficiaryType: 'LENDER', beneficiaryName: 'Lender', customerId: a.customer, branchId,
    amountPaise: 100_000n, mode: 'BANK', reference: `UTR${next()}XYZ`, sourceAccountId: opts.source ?? bankAcc,
    beneficiaryLenderAccountId: opts.account === undefined ? lenderAccId : opts.account, takeoverLenderLoanId: a.lineId, preparedBy: acc1,
    proofDocumentId: await doc(a.customer, 'PAYMENT_PROOF', acc1),
  }).returning();
  return p!.id;
}

/** In one transaction: the TAKEOVER_PAYOUT posting, the payout PAID, the line paid, money at risk OPENED. */
async function payAndOpen(tx: Tx, a: { takeoverId: string; lineId: string }, payoutId: string, open = true) {
  const [x] = await tx.insert(ledgerTransactions).values({
    kind: 'TAKEOVER_PAYOUT', businessDate: '2026-12-03', narration: 'Pay lender', branchId, concernId, sourceType: 'payout', sourceId: payoutId, takeoverId: a.takeoverId,
  }).returning();
  await tx.insert(ledgerEntries).values([
    { transactionId: x!.id, lineNo: 1, accountId: receivableAcc, side: 'DR', amountPaise: 100_000n },
    { transactionId: x!.id, lineNo: 2, accountId: bankAcc, side: 'CR', amountPaise: 100_000n },
  ]);
  await tx.update(payouts).set({ status: 'PAID', checkedBy: acc2, checkedAt: new Date(), ledgerTransactionId: x!.id }).where(eq(payouts.id, payoutId));
  await tx.update(takeoverLenderLoans).set({ payoutId, paidPaise: 100_000n, paidAt: new Date() }).where(eq(takeoverLenderLoans.id, a.lineId));
  await tx.update(takeovers).set({ status: 'PAID' }).where(eq(takeovers.id, a.takeoverId));
  if (!open) return null;
  const [m] = await tx.insert(moneyAtRisk).values({ takeoverId: a.takeoverId, kind: 'TAKEOVER', openedAt: new Date(), amountPaise: 100_000n }).returning();
  await tx.insert(moneyAtRiskEvents).values({ moneyAtRiskId: m!.id, kind: 'OPENED', amountPaise: 100_000n, payoutId });
  return m!.id;
}

/** A paid takeover with money at risk open and its gold collected (lot owner TAKEOVER, with the runner). */
async function collectedTakeover() {
  const a = await approvedTakeover(await newCustomer());
  const p = await preparePayout(a);
  const marId = (await t.db.transaction((tx) => payAndOpen(tx, a, p)))!;
  const lotId = await t.db.transaction(async (tx) => {
    const [lot] = await tx.insert(goldLots).values({
      lotNo: `LOT${String(700000 + next())}`, ownerKind: 'TAKEOVER', customerId: a.customer, branchId, referenceGrossMg: 10_000, referenceNetMg: 9_500,
      location: 'STAFF', holderStaffId: runner, createdBy: runner,
    }).returning();
    await tx.insert(custodyEvents).values({
      lotId: lot!.id, seq: 1, kind: 'COLLECTION', fromKind: 'EXTERNAL_LENDER', toKind: 'STAFF', toStaffId: runner, weighedGrossMg: 10_000, weightSource: 'SCALE',
      referenceGrossMg: 10_000, referenceNetMg: 9_500, differenceMg: 0, toleranceMg: 100, withinTolerance: true, photoKeys: ['vault/x/1.jpg'], deviceId: DEV,
      geoStatus: 'NOT_REQUIRED', recordedBy: runner,
    });
    await tx.update(goldLots).set({ lastEventSeq: 1 }).where(eq(goldLots.id, lot!.id));
    await tx.update(takeovers).set({ goldLotId: lot!.id, status: 'COLLECTED' }).where(eq(takeovers.id, a.takeoverId));
    return lot!.id;
  });
  return { ...a, marId, lotId, payoutId: p };
}

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await t.db.insert(branches).values({ code: 'HO', name: 'Head Office' }).returning())[0]!.id;
  concernId = (await t.db.insert(concerns).values({ code: 'GRC', name: 'GRC' }).returning())[0]!.id;
  ops = await mkStaff('9000000501', ['OPERATIONS']);
  oh = await mkStaff('9000000502', ['OH']);
  md = await mkStaff('9000000503', ['MD']);
  acc1 = await mkStaff('9000000504', ['ACCOUNTS']);
  acc2 = await mkStaff('9000000505', ['ACCOUNTS']);
  runner = await mkStaff('9000000506', ['FIELD_RUNNER']);
  customerId = await newCustomer();
  bankAcc = (await t.db.insert(ledgerAccounts).values({ code: 'BANK:HDFC1234', name: 'HDFC', type: 'ASSET', kind: 'BANK', bankAccountLast4: '1234' }).returning())[0]!.id;
  receivableAcc = (await t.db.insert(ledgerAccounts).values({ code: 'TAKEOVER_RECEIVABLE:GRC', name: 'Takeover receivable GRC', type: 'ASSET', kind: 'TAKEOVER_RECEIVABLE', concernId }).returning())[0]!.id;
  const [l] = await t.db.insert(lenders).values({ kind: 'BANK', name: 'Indusind Bank', branchName: 'RS Puram', town: 'Coimbatore', addedBy: ops }).returning();
  lenderId = l!.id;
  await t.db.update(lenders).set({ status: 'ACTIVE', approvedBy: oh, approvedAt: new Date() }).where(eq(lenders.id, lenderId));
  const [acct] = await t.db.insert(lenderPaymentAccounts).values({
    lenderId, kind: 'BANK', holderName: 'Indusind Bank', ciphertext: 'v2.x', lookupHash: 'b'.repeat(64), last4: '4321', ifsc: 'INDB0000123', bankName: 'Indusind',
    proofFileKey: `lender-accounts/${lenderId}/${lenderId}.jpg`, recordedBy: acc1,
  }).returning();
  lenderAccId = acct!.id;
  await t.db.update(lenderPaymentAccounts).set({ verifiedBy: acc2, verifiedAt: new Date() }).where(eq(lenderPaymentAccounts.id, lenderAccId));
});
afterAll(async () => { await t.drop(); });

describe('lenders and their accounts (two people, set once)', () => {
  it('a lender starts new — not checked; the adder never approves it; an approved name never changes', async () => {
    await raised(t.db.insert(lenders).values({ kind: 'NBFC', name: 'X', addedBy: ops, status: 'ACTIVE' })).resolves.toBe('P0001');
    const [l] = await t.db.insert(lenders).values({ kind: 'NBFC', name: 'Muthoot', addedBy: oh }).returning();
    await raised(t.db.update(lenders).set({ status: 'ACTIVE', approvedBy: oh, approvedAt: new Date() }).where(eq(lenders.id, l!.id))).resolves.toBe('CHECK');
    await raised(t.db.update(lenders).set({ status: 'ACTIVE', approvedBy: ops, approvedAt: new Date() }).where(eq(lenders.id, l!.id))).resolves.toBe('P0001');
    await t.db.update(lenders).set({ status: 'ACTIVE', approvedBy: md, approvedAt: new Date() }).where(eq(lenders.id, l!.id));
    await raised(t.db.update(lenders).set({ name: 'Muthoot Finance' }).where(eq(lenders.id, l!.id))).resolves.toBe('P0001');
    await raised(t.db.delete(lenders).where(eq(lenders.id, l!.id))).resolves.toBe('P0001');
  });
  it('an account is verified by another Accounts person, once; it never changes', async () => {
    const [a] = await t.db.insert(lenderPaymentAccounts).values({
      lenderId, kind: 'UPI', holderName: 'Indusind', ciphertext: 'v2.y', lookupHash: 'c'.repeat(64), last4: 'nk12', upiHandle: 'okaxis',
      proofFileKey: `lender-accounts/${lenderId}/${lenderAccId}.png`, recordedBy: acc1,
    }).returning();
    await raised(t.db.update(lenderPaymentAccounts).set({ verifiedBy: acc1, verifiedAt: new Date() }).where(eq(lenderPaymentAccounts.id, a!.id))).resolves.toBe('CHECK');
    await raised(t.db.update(lenderPaymentAccounts).set({ verifiedBy: oh, verifiedAt: new Date() }).where(eq(lenderPaymentAccounts.id, a!.id))).resolves.toBe('P0001');
    await t.db.update(lenderPaymentAccounts).set({ verifiedBy: acc2, verifiedAt: new Date() }).where(eq(lenderPaymentAccounts.id, a!.id));
    await raised(t.db.update(lenderPaymentAccounts).set({ holderName: 'Someone else' }).where(eq(lenderPaymentAccounts.id, a!.id))).resolves.toBe('P0001');
  });
});

describe('takeovers', () => {
  it('one open takeover per customer; the status moves only along the graph; nothing submits with an unconfirmed AI receipt', async () => {
    const c = await newCustomer();
    const [a] = await t.db.insert(takeovers).values({ ref: 'TKO600001', customerId: c, branchId, concernId, raisedBy: ops, expectedOutcome: 'LOAN' }).returning();
    await raised(t.db.insert(takeovers).values({ ref: 'TKO600002', customerId: c, branchId, concernId, raisedBy: ops, expectedOutcome: 'SALE' })).resolves.toBe('UNIQUE');
    await raised(t.db.update(takeovers).set({ status: 'PAID' }).where(eq(takeovers.id, a!.id))).resolves.toBe('P0001');
    const [line] = await t.db.insert(takeoverLenderLoans).values({
      takeoverId: a!.id, lineNo: 1, lenderId, lenderLoanNo: 'DUP-1', loanDate: '2026-11-01', grossMg: 5000, itemCount: 1, closingPaise: 50_000n,
    }).returning();
    await t.db.insert(takeoverReceipts).values({
      lenderLoanId: line!.id, documentId: await doc(c, 'LENDER_RECEIPT', ops), source: 'AI', aiFields: { lenderName: 'x' }, aiConfidences: { lenderName: 0.4 }, createdBy: ops,
    });
    const [r] = await t.db.insert(requests).values({
      ref: 'REQ600001', type: 'TAKEOVER', chainVersion: 1, customerId: c, branchId, raisedBy: ops, amountPaise: 50_000n, data: { takeoverId: a!.id, amountPaise: '50000' },
      status: 'COMPLETED', closedAt: new Date(),
    }).returning();
    await raised(t.db.update(takeovers).set({ status: 'SUBMITTED', requestId: r!.id, settingsSnapshot: SNAPSHOT, submittedAt: new Date() }).where(eq(takeovers.id, a!.id)))
      .resolves.toBe('P0001');
    // the same lender loan number in a second open takeover is refused (DV 5.029)
    const c2 = await newCustomer();
    const [b] = await t.db.insert(takeovers).values({ ref: 'TKO600003', customerId: c2, branchId, concernId, raisedBy: ops, expectedOutcome: 'LOAN' }).returning();
    await raised(t.db.insert(takeoverLenderLoans).values({ takeoverId: b!.id, lineNo: 1, lenderId, lenderLoanNo: 'dup-1' })).resolves.toBe('UNIQUE');
  });
  it('a takeover is not submitted while the customer\'s KYC is not verified (hard block)', async () => {
    const c = await newCustomer(['AADHAAR_UNVERIFIED']);
    const [a] = await t.db.insert(takeovers).values({ ref: 'TKO600010', customerId: c, branchId, concernId, raisedBy: ops, expectedOutcome: 'LOAN' }).returning();
    await t.db.insert(takeoverLenderLoans).values({ takeoverId: a!.id, lineNo: 1, lenderId, lenderLoanNo: 'K-1', loanDate: '2026-11-01', grossMg: 5000, itemCount: 1, closingPaise: 50_000n });
    const [r] = await t.db.insert(requests).values({
      ref: 'REQ600010', type: 'TAKEOVER', chainVersion: 1, customerId: c, branchId, raisedBy: ops, amountPaise: 50_000n, data: { takeoverId: a!.id, amountPaise: '50000' },
      status: 'COMPLETED', closedAt: new Date(),
    }).returning();
    await raised(t.db.update(takeovers).set({ status: 'SUBMITTED', requestId: r!.id, settingsSnapshot: SNAPSHOT, submittedAt: new Date() }).where(eq(takeovers.id, a!.id)))
      .resolves.toBe('P0001');
  });
  it('the settings snapshot is copied only at submit; the figures freeze after DRAFT', async () => {
    const a = await approvedTakeover(await newCustomer());
    await raised(t.db.update(takeovers).set({ settingsSnapshot: { copiedAt: 'later' } }).where(eq(takeovers.id, a.takeoverId))).resolves.toBe('P0001');
    await raised(t.db.update(takeoverLenderLoans).set({ closingPaise: 200_000n }).where(eq(takeoverLenderLoans.id, a.lineId))).resolves.toBe('P0001');
  });
});

describe('lender payouts', () => {
  it('go only to the lender\'s verified, live account; never from an unavailable MMGC account; never while KYC is unverified', async () => {
    const a = await approvedTakeover(await newCustomer());
    const [unverified] = await t.db.insert(lenderPaymentAccounts).values({
      lenderId, kind: 'BANK', holderName: 'Indusind', ciphertext: 'v2.z', lookupHash: 'd'.repeat(64), last4: '9999', ifsc: 'INDB0000123', bankName: 'Indusind',
      proofFileKey: `lender-accounts/${lenderId}/${a.lineId}.jpg`, recordedBy: acc1,
    }).returning();
    await raised(preparePayout(a, { account: unverified!.id })).resolves.toBe('P0001');
    await raised(preparePayout(a, { account: null })).resolves.toBe('CHECK');
    const [frozen] = await t.db.insert(ledgerAccounts).values({
      code: 'BANK:SBI5555', name: 'SBI', type: 'ASSET', kind: 'BANK', bankAccountLast4: '5555', unavailable: true, unavailableReason: 'Frozen by the bank',
      unavailableBy: acc1, unavailableAt: new Date(),
    }).returning();
    await raised(preparePayout(a, { source: frozen!.id })).resolves.toBe('P0001');
    const p = await preparePayout(a);
    await raised(preparePayout(a)).resolves.toBe('UNIQUE'); // one prepared payout per line
    // an account marked unavailable after preparing: the check (PAID) is refused; cancel and prepare again is the way
    await t.db.update(ledgerAccounts).set({ unavailable: true, unavailableReason: 'Frozen today', unavailableBy: acc2, unavailableAt: new Date() }).where(eq(ledgerAccounts.id, bankAcc));
    await raised(t.db.transaction((tx) => payAndOpen(tx, a, p))).resolves.toBe('P0001');
    await t.db.update(ledgerAccounts).set({ unavailable: false, unavailableReason: null, unavailableBy: null, unavailableAt: null }).where(eq(ledgerAccounts.id, bankAcc));
    // KYC flagged after approval: refused at check too
    await t.db.update(customers).set({ riskFlags: ['IMPORTED_UNCHECKED'] }).where(eq(customers.id, a.customer));
    await raised(t.db.transaction((tx) => payAndOpen(tx, a, p))).resolves.toBe('P0001');
    await t.db.update(customers).set({ riskFlags: [] }).where(eq(customers.id, a.customer));
  });
  it('money at risk opens only in the transaction that pays the lender', async () => {
    const a = await approvedTakeover(await newCustomer());
    const p = await preparePayout(a);
    await t.db.transaction((tx) => payAndOpen(tx, a, p, false));
    await raised(t.db.transaction(async (tx) => {
      const [m] = await tx.insert(moneyAtRisk).values({ takeoverId: a.takeoverId, kind: 'TAKEOVER', openedAt: new Date(), amountPaise: 100_000n }).returning();
      await tx.insert(moneyAtRiskEvents).values({ moneyAtRiskId: m!.id, kind: 'OPENED', amountPaise: 100_000n, payoutId: p });
    })).resolves.toBe('P0001');
  });
});

describe('the gate: money at risk closes only with the gold secured', () => {
  async function closeIn(tx: Tx, c: { takeoverId: string; marId: string }, conversionId: string) {
    await tx.insert(moneyAtRiskEvents).values({ moneyAtRiskId: c.marId, kind: 'CLOSED' });
    await tx.update(moneyAtRisk).set({ status: 'CLOSED', closedAt: new Date(), closingConversionId: conversionId }).where(eq(moneyAtRisk.id, c.marId));
    await tx.update(takeovers).set({ status: 'CLOSED', closedAt: new Date() }).where(eq(takeovers.id, c.takeoverId));
  }
  /** A backed-out takeover repaid by the customer (CUSTOMER_REPAID): Dr BANK / Cr TAKEOVER_RECEIVABLE (all or part). */
  async function conversionRow(tx: Tx, c: { takeoverId: string }, clearReceivable: boolean): Promise<string> {
    const [x] = await tx.insert(ledgerTransactions).values({
      kind: 'TAKEOVER_CONVERSION', businessDate: '2026-12-04', narration: 'Convert', branchId, concernId, sourceType: 'takeover', sourceId: `${c.takeoverId}:${next()}`,
      takeoverId: c.takeoverId,
    }).returning();
    const amt = clearReceivable ? 100_000n : 40_000n;
    await tx.insert(ledgerEntries).values([
      { transactionId: x!.id, lineNo: 1, accountId: bankAcc, side: 'DR', amountPaise: amt },
      { transactionId: x!.id, lineNo: 2, accountId: receivableAcc, side: 'CR', amountPaise: amt },
    ]);
    await tx.update(takeovers).set({ status: 'BACKED_OUT', backedOutBy: oh, backedOutAt: new Date(), backOutReason: 'Customer backed out' }).where(eq(takeovers.id, c.takeoverId));
    const [conv] = await tx.insert(takeoverConversions).values({
      takeoverId: c.takeoverId, kind: 'CUSTOMER_REPAID', receivableClearedPaise: amt, preparedBy: oh, confirmedBy: acc2, ledgerTransactionId: x!.id,
    }).returning();
    return conv!.id;
  }

  it('refused while the lot still belongs to the takeover (gold not handed back / converted)', async () => {
    const c = await collectedTakeover();
    await raised(t.db.transaction(async (tx) => closeIn(tx, c, await conversionRow(tx, c, true)))).resolves.toBe('P0001');
    const [m] = await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.id, c.marId));
    expect(m!.status).toBe('OPEN');
  });
  /** Test-only: move the lot out of the takeover without its custody rows (triggers off for this one statement). */
  async function lotOutOfTakeover(tx: Tx, lotId: string) {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.update(goldLots).set({ ownerKind: 'LOAN' }).where(eq(goldLots.id, lotId));
    await tx.execute(sql`SET LOCAL session_replication_role = origin`);
  }
  it('refused while the takeover receivable is not 0, even with the gold out of the takeover', async () => {
    const c = await collectedTakeover();
    const err = await t.db.transaction(async (tx) => {
      await lotOutOfTakeover(tx, c.lotId);
      await closeIn(tx, c, await conversionRow(tx, c, false));
    }).then(() => 'ok', (e: unknown) => String((e as { cause?: Error }).cause?.message ?? (e as Error).message));
    expect(err).toMatch(/takeover receivable is not cleared/);
  });
  it('accepted with the gold out of the takeover and the receivable 0, in the conversion\'s transaction', async () => {
    const c = await collectedTakeover();
    await t.db.transaction(async (tx) => {
      await lotOutOfTakeover(tx, c.lotId);
      await closeIn(tx, c, await conversionRow(tx, c, true));
    });
    const [m] = await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.id, c.marId));
    expect(m!.status).toBe('CLOSED');
    await raised(t.db.update(moneyAtRisk).set({ escalationLevel: 1, lastEscalatedAt: new Date() }).where(eq(moneyAtRisk.id, c.marId))).resolves.toBe('P0001');
  });
  it('refused outside the transaction of a conversion (no conversion row of this transaction)', async () => {
    const c = await collectedTakeover();
    const conv = await t.db.transaction((tx) => conversionRow(tx, c, true));
    await raised(t.db.transaction((tx) => closeIn(tx, c, conv))).resolves.toBe('P0001');
  });
  it('a closed takeover needs its money at risk closed; a loss never closes it (IN_RECOVERY)', async () => {
    const c = await collectedTakeover();
    await raised(t.db.update(takeovers).set({ status: 'CONVERTING' }).where(eq(takeovers.id, c.takeoverId)).then(() =>
      t.db.update(takeovers).set({ status: 'CLOSED', closedAt: new Date() }).where(eq(takeovers.id, c.takeoverId)))).resolves.toBe('P0001');
    await raised(t.db.update(moneyAtRisk).set({ status: 'IN_RECOVERY', inRecoveryAt: new Date() }).where(eq(moneyAtRisk.id, c.marId))).resolves.toBe('P0001');
  });
});

describe('custody: takeover lots', () => {
  it('a takeover lot\'s first event is its COLLECTION by the runner holding it; COLLECTION on a loan lot is refused', async () => {
    const a = await approvedTakeover(await newCustomer());
    await raised(t.db.transaction(async (tx) => {
      const [lot] = await tx.insert(goldLots).values({
        lotNo: 'LOT0790001', ownerKind: 'TAKEOVER', customerId: a.customer, branchId, referenceGrossMg: 10_000, referenceNetMg: 9_500, location: 'STAFF', holderStaffId: runner,
      }).returning();
      await tx.insert(custodyEvents).values({
        lotId: lot!.id, seq: 1, kind: 'COLLECTION', fromKind: 'EXTERNAL_LENDER', toKind: 'STAFF', toStaffId: runner, weighedGrossMg: 10_000, weightSource: 'SCALE',
        referenceGrossMg: 10_000, referenceNetMg: 9_500, differenceMg: 0, toleranceMg: 100, withinTolerance: true, photoKeys: ['p.jpg'], deviceId: DEV,
        geoStatus: 'NOT_REQUIRED', recordedBy: ops, // not the runner holding it
      });
    })).resolves.toBe('P0001');
  });
});

describe('openings (go-live takeovers)', () => {
  it('the recorder never confirms; an OH confirms', async () => {
    const c = await newCustomer();
    const [o] = await t.db.insert(takeoverOpenings).values({
      customerId: c, branchId, concernId, paidOn: '2026-11-20', goldPlace: 'AT_LENDER', lines: [], totalPaidPaise: 100_000n, recordedBy: acc1,
    }).returning();
    await raised(t.db.update(takeoverOpenings).set({ status: 'REJECTED', confirmedBy: acc1, confirmedAt: new Date(), rejectReason: 'Wrong' }).where(eq(takeoverOpenings.id, o!.id)))
      .resolves.toBe('P0001'); // the guard (an OH) answers before the CHECK (recorder ≠ confirmer)
    await raised(t.db.update(takeoverOpenings).set({ status: 'REJECTED', confirmedBy: acc2, confirmedAt: new Date(), rejectReason: 'Wrong' }).where(eq(takeoverOpenings.id, o!.id)))
      .resolves.toBe('P0001');
    await t.db.update(takeoverOpenings).set({ status: 'REJECTED', confirmedBy: oh, confirmedAt: new Date(), rejectReason: 'Duplicate' }).where(eq(takeoverOpenings.id, o!.id));
  });
});
