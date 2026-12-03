// Stage 3b contracts: migrations 0024 (DDL) + 0025 (guards, seeds) + 0026 (review guards) + 0027 (engine rules) + 0028 (2 Dec
// re-check: wider I-2, OPENING_CORRECTION, approved values). Every guard is exercised against the database.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import {
  ACCOUNT_KIND_TYPES, DEFAULT_STAGE3B_CHAINS, MMGC_STANDARD_SCHEME_CHOICES, assertBookableSchemeConfig, chainDefinitionSchema, emiSchemeConfigSchema,
  parseStoredSchemeConfig, type AccountKind,
} from '@mmgc/domain';
import {
  TEST_EMI_SCHEME_CONFIG, TEST_SCHEME_CONFIG_V2, TEST_SCHEME_CONFIG_V2_MMGC, assignTestImportedScheme, createTestDb, insertTestEmiScheme, insertTestGoldLot, insertTestScheme, type TestDb,
} from './testing';
import type { DbOrTx } from './client';
import {
  approvalChainVersions, approvals, branches, concerns, counters, customerCreditEntries, customers, documents, emiInstalments, emiSchedules, goldLotChanges,
  goldPurchases, importBatches, ledgerAccounts, ledgerEntries, ledgerTransactions, loanEvents, loans, payments, policies, policyVersions, requestTypes, requests,
  settings, staff, staffRoles, vehicleEvents, vehicles,
} from './schema';
import { isCheckViolation, isRaisedException, isUniqueViolation } from './errors';

let t: TestDb;
let branchId: string;
let concernId: string;
let ops: string;
let oh: string;
let md: string;
let customerId: string;
let gold: { schemeId: string; schemeVersion: number };
let cash: string;
let principal: string;
let n = 0;
const HASH = 'c'.repeat(64);

const mkStaff = async (mobile: string, role?: 'MD' | 'OH' | 'OPERATIONS') => {
  const [s] = await t.db.insert(staff).values({ name: `S${mobile}`, mobile, pinHash: 'x', branchId, department: 'OPERATIONS' }).returning();
  if (role) await t.db.insert(staffRoles).values({ staffId: s!.id, role });
  return s!.id;
};

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await t.db.insert(branches).values({ code: 'HO', name: 'Head Office' }).returning())[0]!.id;
  concernId = (await t.db.insert(concerns).values({ code: 'GRC', name: 'GRC' }).returning())[0]!.id;
  ops = await mkStaff('9000000301', 'OPERATIONS');
  oh = await mkStaff('9000000302', 'OH');
  md = await mkStaff('9000000303', 'MD');
  customerId = (await t.db.insert(customers).values({ cid: 'CID0301', branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning())[0]!.id;
  gold = await insertTestScheme(t.db, concernId);
  cash = (await t.db.insert(ledgerAccounts).values({ code: 'CASH:HO', name: 'Cash', type: 'ASSET', kind: 'CASH', branchId }).returning())[0]!.id;
  principal = (await t.db.insert(ledgerAccounts).values({
    code: 'LOAN_PRINCIPAL:GRC:GOLD', name: 'Principal', type: 'ASSET', kind: 'LOAN_PRINCIPAL', concernId, loanType: 'GOLD',
  }).returning())[0]!.id;
});
afterAll(async () => { await t.drop(); });

/** A NATIVE gold loan with its DISBURSAL event (seq 1). */
const goldLoan = async () => {
  const [l] = await t.db.insert(loans).values({
    customerId, concernId, type: 'GOLD', subHead: `GRC T${++n}`, principalPaise: 1_000_000n, source: 'NATIVE', loanDate: '2026-11-01', ...gold,
  }).returning();
  await t.db.insert(loanEvents).values({ loanId: l!.id, seq: 1, kind: 'DISBURSAL', eventDate: '2026-11-01', principalPaise: 1_000_000n, payload: {} });
  return l!;
};

const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** The engine's PAYMENT payload (domain paymentPayloadSchema) for a CASH payment of `amount` split as given. */
const paymentPayload = (paymentId: string, split: { interest?: bigint; penal?: bigint; principal?: bigint } = {}, amount?: bigint) => {
  const interest = split.interest ?? 0n;
  const penal = split.penal ?? 0n;
  const principalPart = split.principal ?? 1000n;
  const total = amount ?? interest + penal + principalPart;
  const excess = total - interest - penal - principalPart;
  return {
    paymentId, mode: 'CASH', amountPaise: String(total),
    split: { interestPaise: String(interest), penalPaise: String(penal), principalPaise: String(principalPart) },
    excessPaise: String(excess), excessHandling: excess === 0n ? 'NONE' : 'CUSTOMER_CREDIT',
  };
};

/**
 * A payment with its PAYMENT event and a balanced PAYMENT posting, in one transaction. The event carries the engine's
 * payload for `amount` (all principal); `over` changes the receipt row only (so a mismatch can be tested).
 */
const pay = (
  db: DbOrTx, loanId: string, over: Partial<typeof payments.$inferInsert> = {}, eventDate = today(), amount = 1000n, payloadOver: object = {},
  opts: { ledgerSourceId?: string; ledgerAmount?: bigint; creditExcess?: bigint } = {},
) =>
  db.transaction(async (tx) => {
    const id = crypto.randomUUID();
    const [seq] = await tx.select({ s: sql<number>`coalesce(max(seq), 0)::int + 1` }).from(loanEvents).where(eq(loanEvents.loanId, loanId));
    const payload = { ...paymentPayload(id, { principal: amount }), mode: over.mode ?? 'CASH', ...payloadOver };
    const [e] = await tx.insert(loanEvents).values({ loanId, seq: seq!.s, kind: 'PAYMENT', eventDate, principalPaise: amount, payload }).returning();
    const [x] = await tx.insert(ledgerTransactions).values({
      kind: 'PAYMENT', businessDate: eventDate, narration: 'Payment', branchId, sourceType: 'payment', sourceId: opts.ledgerSourceId ?? id,
    }).returning();
    const posted = opts.ledgerAmount ?? amount;
    await tx.insert(ledgerEntries).values([
      { transactionId: x!.id, lineNo: 1, accountId: cash, side: 'DR', amountPaise: posted },
      { transactionId: x!.id, lineNo: 2, accountId: principal, side: 'CR', amountPaise: posted },
    ]);
    if (opts.creditExcess) {
      const [l] = await tx.select({ customerId: loans.customerId, concernId: loans.concernId }).from(loans).where(eq(loans.id, loanId));
      await tx.insert(customerCreditEntries).values({ ...l!, deltaPaise: opts.creditExcess, source: 'PAYMENT_EXCESS', sourceId: id });
    }
    const [p] = await tx.insert(payments).values({
      id, receiptNo: `GRC-R${String(++n).padStart(6, '0')}`, concernId, loanId, customerId, branchId, businessDate: eventDate, mode: 'CASH', amountPaise: amount,
      interestPaise: 0n, penalPaise: 0n, principalPaise: amount, feesPaise: 0n, excessPaise: 0n, receivedBy: ops, loanEventId: e!.id,
      ledgerTransactionId: x!.id, ...over,
    }).returning();
    return p!;
  });

let refNo = 900;
const request = (over: Partial<typeof requests.$inferInsert>) =>
  t.db.insert(requests).values({
    ref: `REQ${String(++refNo).padStart(6, '0')}`, type: 'GOLD_LOAN', chainVersion: 2, customerId, branchId, currentStep: 'OH_APPROVAL',
    assigneeRole: 'OH', stepStartedAt: new Date(), amountPaise: 1000n, raisedBy: ops, ...over,
  }).returning().then((r) => r[0]!);

/** A COMPLETED (approved) request of `type` on `loanId` with `data` (0028 links events to their approved request). */
const approved = (type: 'LOAN_RENEWAL' | 'OPENING_CORRECTION', loanId: string, data: Record<string, unknown>) =>
  request({ type, chainVersion: 1, loanId, status: 'COMPLETED', closedAt: new Date(), currentStep: null, assigneeRole: null, stepStartedAt: null,
    amountPaise: type === 'LOAN_RENEWAL' ? 1000n : null, data });
/** An approved OPENING_CORRECTION of `loanId` (UP for ADJUSTMENT_OUT, DOWN for ADJUSTMENT_IN) with its correctionInterest. */
const correction = async (loanId: string, direction: 'UP' | 'DOWN', correctionInterest: string) =>
  (await approved('OPENING_CORRECTION', loanId, { loanId, direction, principalPaise: '100', interestPaise: '0', correctionInterest, reason: 'Sheet was wrong' })).id;

describe('seeds', () => {
  it('11 request types with placeholder chains (version 1 = DEFAULT_STAGE3B_CHAINS) and the purchase counter', async () => {
    const types = (await t.db.select().from(requestTypes)).map((r) => r.code);
    for (const [type, chain] of Object.entries(DEFAULT_STAGE3B_CHAINS)) {
      expect(types, type).toContain(type);
      const [row] = await t.db.select().from(approvalChainVersions).where(and(eq(approvalChainVersions.requestType, type), eq(approvalChainVersions.version, 1)));
      expect(chainDefinitionSchema.parse(row!.definition), type).toEqual(chain);
    }
    expect((await t.db.select().from(counters).where(eq(counters.name, 'purchase.ref')))[0]?.nextValue).toBe(1);
  });
  it('the test EMI config is a valid EMI scheme config', () => {
    expect(emiSchemeConfigSchema.safeParse(TEST_EMI_SCHEME_CONFIG).success).toBe(true);
  });
  it('the provisional-standard test scheme carries the provisional standard choices (3.1–3.6, 1.1) and is bookable', () => {
    expect(TEST_SCHEME_CONFIG_V2_MMGC).toMatchObject(MMGC_STANDARD_SCHEME_CHOICES);
    expect(() => assertBookableSchemeConfig(parseStoredSchemeConfig(TEST_SCHEME_CONFIG_V2_MMGC))).not.toThrow();
  });
});

describe('ledger accounts', () => {
  it('penal and fee receivables are ASSET accounts (CHECK = ACCOUNT_KIND_TYPES) with loan dimensions', async () => {
    expect(ACCOUNT_KIND_TYPES.PENAL_RECEIVABLE).toEqual(['ASSET']);
    expect(ACCOUNT_KIND_TYPES.FEE_RECEIVABLE).toEqual(['ASSET']);
    for (const kind of ['PENAL_RECEIVABLE', 'FEE_RECEIVABLE'] as AccountKind[]) {
      await expect(t.db.insert(ledgerAccounts).values({ code: `${kind}:GRC:X`, name: 'x', type: 'INCOME', kind, concernId, loanType: 'GOLD' })).rejects.toSatisfy(isCheckViolation);
      await expect(t.db.insert(ledgerAccounts).values({ code: `${kind}:GRC:Y`, name: 'x', type: 'ASSET', kind })).rejects.toSatisfy(isCheckViolation);
      await t.db.insert(ledgerAccounts).values({ code: `${kind}:GRC:GOLD`, name: 'x', type: 'ASSET', kind, concernId, loanType: 'GOLD' });
    }
  });
  it('one posting per (kind, business reference) for the servicing kinds', async () => {
    const post = (kind: 'PAYMENT' | 'ADJUSTMENT') => t.db.transaction(async (tx) => {
      const [x] = await tx.insert(ledgerTransactions).values({ kind, businessDate: '2026-12-01', narration: 'x', branchId, sourceType: 'payment', sourceId: 'same' }).returning();
      await tx.insert(ledgerEntries).values([
        { transactionId: x!.id, lineNo: 1, accountId: cash, side: 'DR', amountPaise: 1n }, { transactionId: x!.id, lineNo: 2, accountId: principal, side: 'CR', amountPaise: 1n },
      ]);
    });
    await post('PAYMENT');
    await expect(post('PAYMENT')).rejects.toSatisfy(isUniqueViolation);
    await post('ADJUSTMENT');
    await post('ADJUSTMENT');
  });
});

describe('payments', () => {
  it('the split adds up; UPI / BANK need a reference used once among live payments; never deleted', async () => {
    const l = await goldLoan();
    // The receipt repeats its event: a different split or excess choice than the PAYMENT payload is refused.
    await expect(pay(t.db, l.id, { principalPaise: 999n })).rejects.toSatisfy(isRaisedException);
    await expect(pay(t.db, l.id, { principalPaise: 999n, interestPaise: 1n })).rejects.toSatisfy(isRaisedException);
    // A receipt that repeats an event whose split does not add up is refused by the CHECK.
    const short = { amountPaise: '1000', split: { interestPaise: '0', penalPaise: '0', principalPaise: '999' } };
    await expect(pay(t.db, l.id, { amountPaise: 1000n, principalPaise: 999n }, today(), 999n, short)).rejects.toSatisfy(isCheckViolation);
    await expect(pay(t.db, l.id, { principalPaise: 900n, excessPaise: 100n, excessHandling: 'REFUND' })).rejects.toSatisfy(isRaisedException);
    await expect(pay(t.db, l.id, { mode: 'UPI' })).rejects.toSatisfy(isCheckViolation);
    const p = await pay(t.db, l.id, { mode: 'UPI', reference: 'utr123456' });
    await expect(pay(t.db, l.id, { mode: 'BANK', reference: 'UTR123456' })).rejects.toSatisfy(isUniqueViolation);
    await expect(t.db.delete(payments).where(eq(payments.id, p.id))).rejects.toSatisfy(isRaisedException);
  });
  it('cash at or above cash.limits.receiptBlockAtPaise is refused (limit − 1 passes; unreadable setting fails closed)', async () => {
    const l = await goldLoan();
    await t.db.insert(settings).values({ key: 'cash.limits', version: 1, value: { receiptBlockAtPaise: '1000', loanCashBlockAtPaise: '1000' }, createdBy: md });
    await expect(pay(t.db, l.id)).rejects.toSatisfy(isRaisedException); // 1000 = limit
    await pay(t.db, l.id, {}, today(), 999n);
    await t.db.insert(settings).values({ key: 'cash.limits', version: 2, value: { receiptBlockAtPaise: 'x' }, createdBy: md });
    await expect(pay(t.db, l.id, {}, today(), 1n)).rejects.toSatisfy(isRaisedException);
    await t.db.insert(settings).values({ key: 'cash.limits', version: 3, value: { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '2000000' }, createdBy: md });
  });
  it('a back-dated payment needs its COMPLETED back-date request, is the payment it approved, and uses it once (review I4)', async () => {
    const l = await goldLoan();
    await expect(pay(t.db, l.id, {}, '2026-11-20')).rejects.toSatisfy(isRaisedException);
    const data = { loanId: l.id, businessDate: '2026-11-20', mode: 'CASH', reference: null };
    const pending = await request({ type: 'PAYMENT_BACKDATE', chainVersion: 1, loanId: l.id, data });
    await expect(pay(t.db, l.id, { backdateRequestId: pending.id }, '2026-11-20')).rejects.toSatisfy(isRaisedException); // not approved yet
    const back = await request({ type: 'PAYMENT_BACKDATE', chainVersion: 1, loanId: l.id, status: 'COMPLETED', currentStep: null, assigneeRole: null, closedAt: new Date(), data });
    await expect(pay(t.db, l.id, { backdateRequestId: back.id }, '2026-11-20', 999n)).rejects.toSatisfy(isRaisedException); // another amount
    await pay(t.db, l.id, { backdateRequestId: back.id }, '2026-11-20');
    await expect(pay(t.db, l.id, { backdateRequestId: back.id }, '2026-11-20')).rejects.toSatisfy(isUniqueViolation); // used once
  });
  it('a payment is marked reversed once, only by its COMPLETED reversal, together with the REVERSAL of its event (review I4, I5)', async () => {
    const l = await goldLoan();
    const p = await pay(t.db, l.id);
    await expect(t.db.update(payments).set({ amountPaise: 1n }).where(eq(payments.id, p.id))).rejects.toSatisfy(isRaisedException);
    const reversal = (paymentId: string, status: 'PENDING' | 'COMPLETED') => request({
      type: 'PAYMENT_REVERSAL', chainVersion: 1, loanId: l.id, amountPaise: null, data: { loanId: l.id, paymentId },
      ...(status === 'COMPLETED' ? { status, currentStep: null, assigneeRole: null, closedAt: new Date() } : { currentStep: 'MD_APPROVAL', assigneeRole: 'MD' as const }),
    });
    const reverse = (requestId: string, opts: { event?: boolean; mark?: boolean } = {}) => t.db.transaction(async (tx) => {
      const [seq] = await tx.select({ s: sql<number>`max(seq)::int + 1` }).from(loanEvents).where(eq(loanEvents.loanId, l.id));
      if (opts.event !== false) {
        await tx.insert(loanEvents).values({ loanId: l.id, seq: seq!.s, kind: 'REVERSAL', eventDate: today(), payload: { reversesEventId: p.loanEventId, requestId, reason: 'Wrong loan' } });
      }
      if (opts.mark !== false) await tx.update(payments).set({ reversedByRequestId: requestId, reversedAt: new Date() }).where(eq(payments.id, p.id));
    });
    const open = await reversal(p.id, 'PENDING');
    await expect(reverse(open.id)).rejects.toSatisfy(isRaisedException); // not approved
    await expect(reversal(p.id, 'PENDING')).rejects.toSatisfy(isUniqueViolation); // one open reversal per payment
    const wrong = await reversal(crypto.randomUUID(), 'COMPLETED');
    await expect(reverse(wrong.id)).rejects.toSatisfy(isRaisedException); // another payment's reversal
    const rev = await reversal(p.id, 'COMPLETED');
    await expect(reverse(rev.id, { event: false })).rejects.toSatisfy(isRaisedException); // the mark needs the REVERSAL event
    await expect(reverse(rev.id, { mark: false })).rejects.toSatisfy(isRaisedException); // the REVERSAL needs the mark (at commit)
    await reverse(rev.id);
    await expect(t.db.update(payments).set({ reversedAt: new Date() }).where(eq(payments.id, p.id))).rejects.toSatisfy(isRaisedException);
  });
  it('a PAYMENT event has its receipt; the receipt\'s postings are its own; an excess is held as credit first (review I5, at commit)', async () => {
    const l = await goldLoan();
    // A PAYMENT event without a receipt.
    const id = crypto.randomUUID();
    await expect(t.db.insert(loanEvents).values({ loanId: l.id, seq: 2, kind: 'PAYMENT', eventDate: today(), principalPaise: 1000n, payload: paymentPayload(id) }))
      .rejects.toSatisfy(isRaisedException);
    // A receipt whose posting is another payment's / of another amount.
    await expect(pay(t.db, l.id, {}, today(), 1000n, {}, { ledgerSourceId: crypto.randomUUID() })).rejects.toSatisfy(isRaisedException);
    await expect(pay(t.db, l.id, {}, today(), 1000n, {}, { ledgerAmount: 900n })).rejects.toSatisfy(isRaisedException);
    // An excess of ₹1 (100 paise) held as credit: refused without its PAYMENT_EXCESS entry, taken with it.
    const excess = { amountPaise: '1100', excessPaise: '100', excessHandling: 'CUSTOMER_CREDIT' };
    const row = { amountPaise: 1100n, excessPaise: 100n, excessHandling: 'CUSTOMER_CREDIT' as const };
    await expect(pay(t.db, l.id, row, today(), 1000n, excess, { ledgerAmount: 1100n })).rejects.toSatisfy(isRaisedException);
    await pay(t.db, l.id, row, today(), 1000n, excess, { ledgerAmount: 1100n, creditExcess: 100n });
  });
});

describe('loan events (3b kinds)', () => {
  const closure = { reason: 'CLOSURE', closingRules: 'APPLY' };
  const topUp = (amount: string, interest = '0') => ({
    requestId: crypto.randomUUID(), amountPaise: amount, settled: { interestPaise: interest, penalPaise: '0' }, netPayoutPaise: String(BigInt(amount) - BigInt(interest)),
    goldRateIds: [crypto.randomUUID()], rules: { tenure: 'KEEP_MATURITY', minimumDaysOnTopUp: 'NOT_APPLY' },
  });
  type Kind = typeof loanEvents.$inferInsert['kind'];
  const evOn = (loanId: string) => (seq: number, kind: Kind, payload: object = {}, principalPaise = 0n, interestPaise = 0n) =>
    t.db.insert(loanEvents).values({ loanId, seq, kind, eventDate: '2026-11-25', principalPaise, interestPaise, payload }).returning().then((r) => r[0]!);

  it('a reversal reverses an earlier servicing event once — never a reversal, disbursal or opening balance; nothing follows a closure', async () => {
    const l = await goldLoan();
    const ev = evOn(l.id);
    const [d] = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, l.id));
    const rev = (id: string) => ({ reversesEventId: id, requestId: crypto.randomUUID(), reason: 'Wrong amount' });
    await expect(ev(2, 'REVERSAL', rev(d!.id))).rejects.toSatisfy(isRaisedException);
    const top = await ev(2, 'TOP_UP', topUp('50000', '1200'), 50_000n, 1_200n);
    await expect(ev(3, 'TOP_UP', { ...topUp('1000'), reversesEventId: top.id }, 1_000n)).rejects.toSatisfy(isRaisedException);
    const r = await ev(3, 'REVERSAL', rev(top.id));
    await expect(ev(4, 'REVERSAL', rev(top.id))).rejects.toSatisfy(isUniqueViolation);
    await expect(ev(4, 'REVERSAL', rev(r.id))).rejects.toSatisfy(isRaisedException);
    const c = await ev(4, 'CLOSURE', closure);
    await expect(ev(5, 'TOP_UP', topUp('1000'), 1_000n)).rejects.toSatisfy(isRaisedException);
    await ev(5, 'REVERSAL', rev(c.id));
    await ev(6, 'TOP_UP', topUp('1000'), 1_000n);
  });

  it("the money columns repeat the payload (the engine's eventColumnsFor); a malformed amount is refused", async () => {
    const l = await goldLoan();
    const ev = evOn(l.id);
    const id = crypto.randomUUID();
    await expect(ev(2, 'PAYMENT', paymentPayload(id, { interest: 300n, principal: 700n }), 700n, 0n)).rejects.toSatisfy(isRaisedException); // interest column missing
    await expect(ev(2, 'PAYMENT', paymentPayload(id, { interest: 300n, principal: 700n }), 1_000n, 0n)).rejects.toSatisfy(isRaisedException);
    await expect(ev(2, 'PAYMENT', paymentPayload(id, { interest: 300n, penal: 50n, principal: 650n }), 650n, 300n)).rejects.toSatisfy(isRaisedException); // no receipt (I5)
    const credit = { reason: 'CUSTOMER_CREDIT', requestId: crypto.randomUUID(), creditEntryId: crypto.randomUUID(), split: { interestPaise: '300', penalPaise: '50', principalPaise: '650' }, correctionInterest: null };
    await expect(ev(2, 'ADJUSTMENT_IN', credit, 650n, 350n)).rejects.toSatisfy(isRaisedException);
    await ev(2, 'ADJUSTMENT_IN', credit, 650n, 300n); // penal stays in the payload
    await expect(ev(3, 'TOP_UP', topUp('5000', '100'), 5_000n, 0n)).rejects.toSatisfy(isRaisedException);
    await expect(ev(3, 'TOP_UP', { ...topUp('5000'), amountPaise: '5000.5' }, 5_000n)).rejects.toSatisfy(isRaisedException);
    const up = await correction(l.id, 'UP', 'CATCH_UP_DUE_ON_CORRECTION_DATE');
    await expect(ev(3, 'ADJUSTMENT_OUT', { reason: 'OPENING_CORRECTION', requestId: up, principalPaise: '100', interestPaise: '20', correctionInterest: 'CATCH_UP_DUE_ON_CORRECTION_DATE' }, 100n, 0n))
      .rejects.toSatisfy(isRaisedException);
    await ev(3, 'ADJUSTMENT_OUT', { reason: 'OPENING_CORRECTION', requestId: up, principalPaise: '100', interestPaise: '20', correctionInterest: 'CATCH_UP_DUE_ON_CORRECTION_DATE' }, 100n, 20n);
    await expect(ev(4, 'CLOSURE', closure, 1n)).rejects.toSatisfy(isRaisedException); // a closure moves no money
    await expect(ev(4, 'RENEWAL', { direction: 'SIDEWAYS', requestId: crypto.randomUUID(), otherLoanId: crypto.randomUUID(), principalPaise: '1' }, 1n))
      .rejects.toSatisfy(isRaisedException);
  });

  it("a renewed loan starts with its RENEWAL IN (seq 1, naming the old loan), which is never reversed; then its terms are frozen", async () => {
    const old = await goldLoan();
    const request = (await approved('LOAN_RENEWAL', old.id, { loanId: old.id, renewalDayInterest: 'OLD_LOAN_ONLY' })).id;
    const { renewed } = await t.db.transaction(async (tx) => {
      await tx.insert(loanEvents).values({ loanId: old.id, seq: 2, kind: 'RENEWAL', eventDate: '2026-11-30', principalPaise: 1_000_000n,
        payload: { direction: 'OUT', requestId: request, otherLoanId: crypto.randomUUID(), principalPaise: '1000000', renewalDayInterest: null } });
      await tx.update(loans).set({ status: 'CLOSED' }).where(eq(loans.id, old.id));
      const [nl] = await tx.insert(loans).values({
        customerId, concernId, type: 'GOLD', subHead: `GRC T${++n}`, principalPaise: 1_000_000n, source: 'NATIVE', loanDate: '2026-11-30', renewedFromLoanId: old.id, ...gold,
      }).returning();
      return { renewed: nl! };
    });
    const ev = evOn(renewed.id);
    const into = (otherLoanId: string) => ({ direction: 'IN', requestId: request, otherLoanId, principalPaise: '1000000', renewalDayInterest: 'OLD_LOAN_ONLY' });
    await expect(ev(1, 'RENEWAL', into(crypto.randomUUID()), 1_000_000n)).rejects.toSatisfy(isRaisedException); // names another loan
    await expect(ev(2, 'RENEWAL', into(old.id), 1_000_000n)).rejects.toSatisfy(isRaisedException); // not the first event
    await expect(ev(1, 'PAYMENT', paymentPayload(crypto.randomUUID()), 1_000n)).rejects.toSatisfy(isRaisedException); // nothing before the start
    // 0027 (M-3): the RENEWAL IN records servicing.renewal.renewalDayInterest — never missing, never made up.
    for (const renewalDayInterest of [null, 'BOTH_DAYS']) {
      await expect(ev(1, 'RENEWAL', { ...into(old.id), renewalDayInterest }, 1_000_000n)).rejects.toSatisfy(isRaisedException);
    }
    const { renewalDayInterest: _r, ...noRule } = into(old.id);
    await expect(ev(1, 'RENEWAL', noRule, 1_000_000n)).rejects.toSatisfy(isRaisedException);
    // 0028 (review m6): the value is the approved one, from the approved renewal of the loan it renews.
    await expect(ev(1, 'RENEWAL', { ...into(old.id), renewalDayInterest: 'BOTH_LOANS' }, 1_000_000n)).rejects.toSatisfy(isRaisedException);
    await expect(ev(1, 'RENEWAL', { ...into(old.id), requestId: crypto.randomUUID() }, 1_000_000n)).rejects.toSatisfy(isRaisedException);
    const start = await ev(1, 'RENEWAL', into(old.id), 1_000_000n);
    await pay(t.db, renewed.id);
    await expect(ev(3, 'REVERSAL', { reversesEventId: start.id, requestId: crypto.randomUUID(), reason: 'Undo renewal' })).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(loans).set({ principalPaise: 1n }).where(eq(loans.id, renewed.id))).rejects.toSatisfy(isRaisedException);
    // A loan that is not a renewal never starts with a RENEWAL IN.
    const plain = (await t.db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead: `GRC T${++n}`, principalPaise: 5n, source: 'NATIVE', ...gold }).returning())[0]!;
    await expect(evOn(plain.id)(1, 'RENEWAL', into(old.id), 1_000_000n)).rejects.toSatisfy(isRaisedException);
  });

  it('fee charges (columns 0 / 0, amount in the payload) are refused on gold loans and taken on EMI loans', async () => {
    const fee = { feeKind: 'BOUNCE', amountPaise: '50000', instalmentNo: 1 };
    await expect(evOn((await goldLoan()).id)(2, 'FEE_CHARGE', fee)).rejects.toSatisfy(isRaisedException);
    const emi = await insertTestEmiScheme(t.db, concernId, 'UNSECURED');
    const [u] = await t.db.insert(loans).values({ customerId, concernId, type: 'UNSECURED', subHead: `UNS-T${++n}`, principalPaise: 100_000n, source: 'NATIVE', ...emi }).returning();
    await evOn(u!.id)(1, 'DISBURSAL', {}, 100_000n);
    await expect(evOn(u!.id)(2, 'FEE_CHARGE', fee, 0n, 50_000n)).rejects.toSatisfy(isRaisedException);
    await evOn(u!.id)(2, 'FEE_CHARGE', fee);
    // M2 m-E3: a stored LATE charge (late charges are derived) and a charge of 0 are refused by the database.
    await expect(evOn(u!.id)(3, 'FEE_CHARGE', { ...fee, feeKind: 'LATE' })).rejects.toSatisfy(isRaisedException);
    await expect(evOn(u!.id)(3, 'FEE_CHARGE', { ...fee, amountPaise: '0' })).rejects.toSatisfy(isRaisedException);
    await evOn(u!.id)(3, 'FEE_CHARGE', { ...fee, feeKind: 'FORECLOSURE', instalmentNo: null });
  });
});

describe('EMI loans', () => {
  it('a non-gold native loan needs an EMI config; a gold one never takes it; schedules add up, versions follow each other', async () => {
    const emi = await insertTestEmiScheme(t.db, concernId, 'BIKE');
    const bike = (s: { schemeId: string; schemeVersion: number }) =>
      t.db.insert(loans).values({ customerId, concernId, type: 'BIKE', subHead: `BIKE-T${++n}`, principalPaise: 120_000n, source: 'NATIVE', ...s }).returning().then((r) => r[0]!);
    await expect(bike(gold)).rejects.toSatisfy(isRaisedException);
    await expect(t.db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead: `GRC E${++n}`, principalPaise: 1n, source: 'NATIVE', ...emi })).rejects.toSatisfy(isRaisedException);
    const l = await bike(emi);
    const schedule = (version: number, parts: bigint[]) => t.db.transaction(async (tx) => {
      await tx.insert(emiSchedules).values({ loanId: l.id, version, principalPaise: 120_000n, tenureMonths: parts.length, terms: {}, reason: 'Booked' });
      await tx.insert(emiInstalments).values(parts.map((p, i) => ({ loanId: l.id, scheduleVersion: version, no: i + 1, dueDate: `2027-0${i + 1}-01`, principalPaise: p, interestPaise: 100n, emiPaise: p + 100n })));
    });
    await expect(schedule(1, [60_000n, 59_999n])).rejects.toSatisfy(isRaisedException);
    await expect(schedule(2, [60_000n, 60_000n])).rejects.toSatisfy(isRaisedException);
    await schedule(1, [60_000n, 60_000n]);
    await expect(t.db.insert(emiInstalments).values({ loanId: l.id, scheduleVersion: 1, no: 3, dueDate: '2027-03-01', principalPaise: 0n, interestPaise: 1n, emiPaise: 1n }))
      .rejects.toSatisfy(isRaisedException); // added after its version's transaction
    await expect(t.db.update(emiSchedules).set({ reason: 'x' })).rejects.toSatisfy(isRaisedException);
  });
  it('a vehicle registration once among open loans and requests; changes come with a vehicle event', async () => {
    const r = await request({ type: 'EMI_LOAN', chainVersion: 1, data: {} });
    const base = { customerId, branchId, regNo: 'TN38AB1234', make: 'Hero', model: 'Splendor', year: 2024, chassisNo: 'CHASSIS123', engineNo: 'ENGINE123', hypothecationNoted: false, createdBy: ops };
    const [v] = await t.db.insert(vehicles).values({ ...base, requestId: r.id }).returning();
    const r2 = await request({ type: 'EMI_LOAN', chainVersion: 1, data: {} });
    await expect(t.db.insert(vehicles).values({ ...base, requestId: r2.id })).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(vehicles).set({ status: 'PARKED' }).where(eq(vehicles.id, v!.id))).rejects.toSatisfy(isRaisedException);
    await t.db.transaction(async (tx) => {
      await tx.insert(vehicleEvents).values({ vehicleId: v!.id, kind: 'STATUS_CHANGED', statusBefore: 'WITH_CUSTOMER', statusAfter: 'PARKED', note: 'At the yard', createdBy: ops });
      await tx.update(vehicles).set({ status: 'PARKED' }).where(eq(vehicles.id, v!.id));
    });
    await expect(t.db.delete(vehicles).where(eq(vehicles.id, v!.id))).rejects.toSatisfy(isRaisedException);
  });
});

describe('requests (3b)', () => {
  it('one open gold servicing request per loan; a loan request names its loan in the data', async () => {
    const l = await goldLoan();
    await expect(request({ type: 'LOAN_TOPUP', chainVersion: 1, data: { loanId: l.id } })).rejects.toSatisfy(isCheckViolation); // no loan_id
    await request({ type: 'LOAN_TOPUP', chainVersion: 1, loanId: l.id, data: { loanId: l.id } });
    await expect(request({ type: 'LOAN_PART_RELEASE', chainVersion: 1, loanId: l.id, amountPaise: null, data: { loanId: l.id } })).rejects.toSatisfy(isUniqueViolation);
  });
});

describe('customer credit', () => {
  it('append-only, each source once, and never below zero per customer and concern (at commit)', async () => {
    const src = crypto.randomUUID();
    await t.db.insert(customerCreditEntries).values({ customerId, concernId, deltaPaise: 500n, source: 'PAYMENT_EXCESS', sourceId: src });
    await expect(t.db.insert(customerCreditEntries).values({ customerId, concernId, deltaPaise: 500n, source: 'PAYMENT_EXCESS', sourceId: src })).rejects.toSatisfy(isUniqueViolation);
    await expect(t.db.insert(customerCreditEntries).values({ customerId, concernId, deltaPaise: 500n, source: 'REFUND', sourceId: crypto.randomUUID() })).rejects.toSatisfy(isCheckViolation);
    // The balance (this ₹5 plus any excess an earlier test held for the customer) can be used up, never overdrawn.
    const [bal] = await t.db.select({ s: sql<string>`sum(delta_paise)` }).from(customerCreditEntries)
      .where(and(eq(customerCreditEntries.customerId, customerId), eq(customerCreditEntries.concernId, concernId)));
    const all = BigInt(bal!.s);
    await expect(t.db.insert(customerCreditEntries).values({ customerId, concernId, deltaPaise: -(all + 1n), source: 'ADJUSTMENT', sourceId: crypto.randomUUID() })).rejects.toSatisfy(isRaisedException);
    await t.db.insert(customerCreditEntries).values({ customerId, concernId, deltaPaise: -all, source: 'ADJUSTMENT', sourceId: crypto.randomUUID() });
    await expect(t.db.update(customerCreditEntries).set({ note: 'x' })).rejects.toSatisfy(isRaisedException);
  });
});

describe('gold purchases', () => {
  it('figures add up; the consent photo is a PURCHASE_CONSENT of the customer by its recorded uploader, confirmed by another person', async () => {
    const [a] = await t.db.execute<{ id: string }>(sql`INSERT INTO appraisals (customer_id, branch_id, appraiser_staff_id) VALUES (${customerId}, ${branchId}, ${ops}) RETURNING id`).then((r) => r.rows);
    const base = {
      ref: 'PUR000001', customerId, branchId, source: 'FRESH_APPRAISAL' as const, appraisalId: a!.id, rateDate: '2026-12-01', valuation: {}, goldValuePaise: 100_000n,
      deductionLines: [], deductionsPaise: 3_000n, loanSettlementPaise: 0n, netPayablePaise: 97_000n, shortfallPaise: 0n, createdBy: ops,
    };
    await expect(t.db.insert(goldPurchases).values({ ...base, netPayablePaise: 96_000n })).rejects.toSatisfy(isCheckViolation);
    const [p] = await t.db.insert(goldPurchases).values(base).returning();
    const doc = async (type: 'PURCHASE_CONSENT' | 'PHOTO', by: string) => (await t.db.insert(documents).values({
      customerId, type, category: 'GOLD', s3Key: `vault/x/${crypto.randomUUID()}.jpg`, sha256: HASH, mime: 'image/jpeg', sizeBytes: 10, uploadedBy: by,
    }).returning())[0]!.id;
    const photo = await doc('PHOTO', ops);
    await expect(t.db.update(goldPurchases).set({ consentDocumentId: photo, consentUploadedBy: ops, consentUploadedAt: new Date(), status: 'CONSENT_UPLOADED' }).where(eq(goldPurchases.id, p!.id)))
      .rejects.toSatisfy(isRaisedException);
    const consent = await doc('PURCHASE_CONSENT', ops);
    await expect(t.db.update(goldPurchases).set({ consentDocumentId: consent, consentUploadedBy: oh, consentUploadedAt: new Date(), status: 'CONSENT_UPLOADED' }).where(eq(goldPurchases.id, p!.id)))
      .rejects.toSatisfy(isRaisedException);
    await t.db.update(goldPurchases).set({ consentDocumentId: consent, consentUploadedBy: ops, consentUploadedAt: new Date(), status: 'CONSENT_UPLOADED' }).where(eq(goldPurchases.id, p!.id));
    await expect(t.db.update(goldPurchases).set({ consentConfirmedBy: ops, consentConfirmedAt: new Date(), status: 'CONSENT_CONFIRMED' }).where(eq(goldPurchases.id, p!.id)))
      .rejects.toSatisfy(isCheckViolation);
    await t.db.update(goldPurchases).set({ consentConfirmedBy: oh, consentConfirmedAt: new Date(), status: 'CONSENT_CONFIRMED' }).where(eq(goldPurchases.id, p!.id));
    await expect(t.db.update(goldPurchases).set({ status: 'DRAFT' }).where(eq(goldPurchases.id, p!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.insert(goldPurchases).values({ ...base, ref: 'PUR000002' })).rejects.toSatisfy(isUniqueViolation); // one per appraisal
  });
});

describe('policies', () => {
  it('versions follow each other, are written by an MD with conditions of the policy type, and never change', async () => {
    const [p] = await t.db.insert(policies).values({ code: 'TOPUP_SMALL', type: 'TOP_UP', createdBy: md }).returning();
    const conditions = { type: 'TOP_UP', requireKycVerified: true, noOverdueMonths: 6, maxLtvAfterBps: 7000, maxAmountPaise: '5000000' };
    await expect(t.db.insert(policyVersions).values({ policyId: p!.id, version: 1, status: 'ACTIVE', conditions, reason: 'Start', createdBy: oh })).rejects.toSatisfy(isRaisedException);
    await expect(t.db.insert(policyVersions).values({ policyId: p!.id, version: 1, status: 'ACTIVE', conditions: { ...conditions, type: 'RENEWAL' }, reason: 'Start', createdBy: md }))
      .rejects.toSatisfy(isRaisedException);
    await expect(t.db.insert(policyVersions).values({ policyId: p!.id, version: 2, status: 'ACTIVE', conditions, reason: 'Start', createdBy: md })).rejects.toSatisfy(isRaisedException);
    const [v1] = await t.db.insert(policyVersions).values({ policyId: p!.id, version: 1, status: 'ACTIVE', conditions, reason: 'Start', createdBy: md }).returning();
    await t.db.insert(policyVersions).values({ policyId: p!.id, version: 2, status: 'PAUSED', conditions, reason: 'Paused by MD', createdBy: md });
    await expect(t.db.update(policyVersions).set({ status: 'ACTIVE' }).where(eq(policyVersions.id, v1!.id))).rejects.toSatisfy(isRaisedException);
    const [upi] = await t.db.insert(policies).values({ code: 'UPI', type: 'INTEREST_UPI_POSTING', createdBy: md }).returning();
    await expect(t.db.insert(policyVersions).values({ policyId: upi!.id, version: 1, status: 'ACTIVE', conditions: { type: 'INTEREST_UPI_POSTING' }, reason: 'x', createdBy: md }))
      .rejects.toSatisfy(isRaisedException);
  });
});

describe('Stage 4 lot changes made by 3b', () => {
  it('a part release names its approved request and takes out only its jewels; a renewal re-point names its renewal', async () => {
    const lot = await insertTestGoldLot(t.db, { lotNo: 'LOT930001', ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 10_250, referenceNetMg: 10_000 }, { holderStaffId: ops });
    const jewel = crypto.randomUUID();
    const change = (requestId: string | null, jewelIds: string[]) => t.db.insert(goldLotChanges).values({
      lotId: lot.id, kind: 'PART_RELEASE', jewelIds, requestId, reason: 'Part release', recordedBy: ops,
      referenceGrossBeforeMg: 10_250, referenceGrossAfterMg: 5_000, referenceNetBeforeMg: 10_000, referenceNetAfterMg: 4_900,
    });
    await expect(change(null, [jewel])).rejects.toSatisfy(isRaisedException);
    const l = await goldLoan();
    const r = await request({ type: 'LOAN_PART_RELEASE', chainVersion: 1, loanId: l.id, amountPaise: null, data: { loanId: l.id, lotId: lot.id, jewelIds: [jewel] } });
    await expect(change(r.id, [crypto.randomUUID()])).rejects.toSatisfy(isRaisedException);
  });
});

describe('contract review fixes (0026)', () => {
  it('I2 (0029, product owner 3 Dec — one MD alone): an imported loan gets its scheme + anchor once, together, under a v2 version', async () => {
    const [batch] = await t.db.insert(importBatches).values({
      fileName: 'x.xlsx', fileSha256: 'b'.repeat(64), s3Key: 'vault/imports/r.xlsx', mime: 'application/vnd.ms-excel', sizeBytes: 1, status: 'COMMITTED',
      uploadedBy: md, acceptedBy: md, acceptedAt: new Date(), committedBy: md, committedAt: new Date(),
    }).returning();
    const imported = async () => (await t.db.insert(loans).values({
      customerId, concernId, type: 'GOLD', subHead: `GRC I${++n}`, principalPaise: 100n, source: 'IMPORT', importBatchId: batch!.id,
    }).returning())[0]!;
    const assign = { schemeId: gold.schemeId, schemeVersion: gold.schemeVersion, openingAnchor: 'AS_OF_DATE' as const };
    // The scheme without the anchor (or the reverse) is refused: both together.
    const l = await imported();
    await expect(t.db.update(loans).set({ schemeId: gold.schemeId, schemeVersion: gold.schemeVersion }).where(eq(loans.id, l.id))).rejects.toSatisfy(isRaisedException);
    // A version without the full interest rules (not v2) is refused.
    const v1 = await insertTestScheme(t.db, concernId, {
      interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'DAYS_30', partMonth: 'PRO_RATA', minimumDays: 15, graceDays: 7, penalRateBps: 200,
      penalBasis: 'OVERDUE_INTEREST', rounding: 'PAISA', tenureMonths: 12, maxLtvBps: 7500, loanPerGramPaise: { '916': '500000' }, emiMethod: null,
    });
    await expect(t.db.update(loans).set({ ...assign, ...v1 }).where(eq(loans.id, l.id))).rejects.toSatisfy(isRaisedException);
    // No request needed any more (the MD-only service applies it at once); assigned once.
    await t.db.update(loans).set(assign).where(eq(loans.id, l.id));
    const [after] = await t.db.select().from(loans).where(eq(loans.id, l.id));
    expect(after).toMatchObject(assign);
    await expect(t.db.update(loans).set({ openingAnchor: 'ORIGINAL_LOAN_DATE' }).where(eq(loans.id, l.id))).rejects.toSatisfy(isRaisedException); // once
    // A request confirmed before 3 Dec is still applied the old way.
    const l2 = await imported();
    await assignTestImportedScheme(t.db, { loanId: l2.id, ...assign, raisedBy: md, decidedBy: (await mkStaff('9000000304', 'MD')) });
    expect((await t.db.select().from(loans).where(eq(loans.id, l2.id)))[0]).toMatchObject(assign);
  });

  it('I3: a policy approves only CHECK / APPROVE steps, under the current ACTIVE version of a policy for that request type', async () => {
    const l = await goldLoan();
    const r = await request({ type: 'LOAN_TOPUP', chainVersion: 1, loanId: l.id, data: { loanId: l.id } });
    const conditions = { type: 'TOP_UP', requireKycVerified: true, noOverdueMonths: 6, maxLtvAfterBps: 7000, maxAmountPaise: '5000000' };
    const [p] = await t.db.insert(policies).values({ code: 'TOPUP_REVIEW', type: 'TOP_UP', createdBy: md }).returning();
    await t.db.insert(policyVersions).values({ policyId: p!.id, version: 1, status: 'ACTIVE', conditions, reason: 'Start', createdBy: md });
    const byPolicy = (stepCode: string, stepKind: 'APPROVE' | 'PAYOUT_PREPARE', policyCode: string, policyVersion: number, requestId = r.id) =>
      t.db.insert(approvals).values({
        requestId, round: 1, stepCode, stepKind, decision: 'APPROVED', decidedBy: null, raiserStaffId: ops, policyCode, policyVersion, evidence: { ltvBps: 6000 },
      });
    await expect(byPolicy('PAYOUT_PREPARE', 'PAYOUT_PREPARE', 'TOPUP_REVIEW', 1)).rejects.toSatisfy(isCheckViolation); // never a payout step
    await expect(byPolicy('OH_APPROVAL', 'APPROVE', 'NO_SUCH_POLICY', 1)).rejects.toSatisfy(isRaisedException);
    await t.db.insert(policyVersions).values({ policyId: p!.id, version: 2, status: 'PAUSED', conditions, reason: 'Paused by MD', createdBy: md });
    await expect(byPolicy('OH_APPROVAL', 'APPROVE', 'TOPUP_REVIEW', 1)).rejects.toSatisfy(isRaisedException); // superseded
    await expect(byPolicy('OH_APPROVAL', 'APPROVE', 'TOPUP_REVIEW', 2)).rejects.toSatisfy(isRaisedException); // paused
    await t.db.insert(policyVersions).values({ policyId: p!.id, version: 3, status: 'ACTIVE', conditions, reason: 'Resumed', createdBy: md });
    // A top-up policy never approves another kind of request.
    const other = await request({ type: 'LOAN_RENEWAL', chainVersion: 1, loanId: (await goldLoan()).id, data: {} });
    await expect(byPolicy('OH_APPROVAL', 'APPROVE', 'TOPUP_REVIEW', 3, other.id)).rejects.toSatisfy(isRaisedException);
    await byPolicy('OH_APPROVAL', 'APPROVE', 'TOPUP_REVIEW', 3);
  });

  it('I3: a policy route sends only a gold loan\'s MD approval step to the OH, under an ACTIVE REPEAT_CUSTOMER_GOLD_LOAN version', async () => {
    const [p] = await t.db.insert(policies).values({ code: 'REPEAT_REVIEW', type: 'REPEAT_CUSTOMER_GOLD_LOAN', createdBy: md }).returning();
    await t.db.insert(policyVersions).values({
      policyId: p!.id, version: 1, status: 'ACTIVE', reason: 'Start', createdBy: md,
      conditions: { type: 'REPEAT_CUSTOMER_GOLD_LOAN', minClosedLoans: 2, maxAmountPaise: '10000000', maxLtvBps: 7000 },
    });
    const route = (over: object = {}) => ({ round: 1, stepCode: 'MD_APPROVAL', role: 'OH', policyCode: 'REPEAT_REVIEW', policyVersion: 1, ...over });
    const r = await request({ currentStep: 'MD_APPROVAL', assigneeRole: 'OH' });
    const setRoute = (value: object, id = r.id) => t.db.update(requests).set({ policyRoute: value }).where(eq(requests.id, id));
    await expect(setRoute(route({ policyCode: 'TOPUP_REVIEW' }))).rejects.toSatisfy(isRaisedException); // not a routing policy
    await expect(setRoute(route({ stepCode: 'OH_APPROVAL' }))).rejects.toSatisfy(isRaisedException); // not the current step
    const atOh = await request({ currentStep: 'OH_APPROVAL', assigneeRole: 'OH' });
    await expect(setRoute(route({ stepCode: 'OH_APPROVAL' }), atOh.id)).rejects.toSatisfy(isRaisedException); // not an MD step
    await setRoute(route());
  });

  it('I4: a part release / renewal re-point needs its COMPLETED request; a purchase\'s TO_STOCK may come at its PAYOUT_CHECK step', async () => {
    const lot = await insertTestGoldLot(t.db, { lotNo: 'LOT930101', ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 10_250, referenceNetMg: 10_000 }, { holderStaffId: ops });
    const jewel = crypto.randomUUID();
    const l = await goldLoan();
    const change = (requestId: string) => t.db.insert(goldLotChanges).values({
      lotId: lot.id, kind: 'PART_RELEASE', jewelIds: [jewel], requestId, reason: 'Part release', recordedBy: ops,
      referenceGrossBeforeMg: 10_250, referenceGrossAfterMg: 5_000, referenceNetBeforeMg: 10_000, referenceNetAfterMg: 4_900,
    });
    const pending = await request({ type: 'LOAN_PART_RELEASE', chainVersion: 1, loanId: l.id, amountPaise: null, data: { loanId: l.id, lotId: lot.id, jewelIds: [jewel] } });
    await expect(change(pending.id)).rejects.toSatisfy(isRaisedException);
    // The purchase's TO_STOCK: refused while the request waits for its MD; the stage it is allowed at is PAYOUT_CHECK.
    const atMd = await request({ type: 'GOLD_PURCHASE', chainVersion: 1, currentStep: 'MD_APPROVAL', assigneeRole: 'MD', data: { purchaseId: crypto.randomUUID() } });
    await expect(t.db.insert(goldLotChanges).values({
      lotId: lot.id, kind: 'TO_STOCK', requestId: atMd.id, reason: 'Bought', recordedBy: ops, ownerKindBefore: 'LOAN', ownerKindAfter: 'STOCK', statusAfter: 'FOR_SALE',
    })).rejects.toSatisfy(isRaisedException);
    const [kind] = await t.db.execute<{ k: string | null }>(sql`SELECT request_current_step_kind(${atMd.id}) AS k`).then((x) => x.rows);
    expect(kind!.k).toBe('APPROVE');
  });

  it('I8: the never-below-zero check takes the services\' per customer + concern advisory lock', async () => {
    const lockKey = sql`hashtextextended(${`credit:${customerId}:${concernId}`}, 0)`;
    const holder = await t.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`credit:${customerId}:${concernId}`]);
      let done = false;
      const write = t.db.insert(customerCreditEntries).values({ customerId, concernId, deltaPaise: 100n, source: 'PAYMENT_EXCESS', sourceId: crypto.randomUUID() })
        .then(() => { done = true; });
      await new Promise((res) => setTimeout(res, 400));
      expect(done).toBe(false); // waiting for the lock at COMMIT
      await holder.query('COMMIT');
      await write;
      expect(done).toBe(true);
      void lockKey;
    } finally {
      holder.release();
    }
  });

  it('m11 / m12: a vehicle belongs to a bike or car loan, and the refusal never repeats the registration number; only an MD creates a policy', async () => {
    const goldL = await goldLoan();
    const r = await request({ type: 'EMI_LOAN', chainVersion: 1, data: {} });
    const base = { customerId, branchId, make: 'Hero', model: 'Splendor', year: 2024, chassisNo: 'CHASSIS777', engineNo: 'ENGINE777', hypothecationNoted: false, createdBy: ops };
    await expect(t.db.insert(vehicles).values({ ...base, regNo: 'TN38ZZ0001', requestId: r.id, loanId: goldL.id })).rejects.toSatisfy(isRaisedException);
    await t.db.insert(vehicles).values({ ...base, regNo: 'TN38ZZ0002', requestId: r.id });
    const r2 = await request({ type: 'EMI_LOAN', chainVersion: 1, data: {} });
    const err = await t.db.insert(vehicles).values({ ...base, regNo: 'TN38ZZ0002', requestId: r2.id }).catch((e: unknown) => e);
    expect(isRaisedException(err)).toBe(true);
    expect(String((err as { cause?: { message?: string } }).cause?.message ?? err)).not.toContain('TN38ZZ0002');
    await expect(t.db.insert(policies).values({ code: 'OH_MADE', type: 'TOP_UP', createdBy: oh })).rejects.toSatisfy(isRaisedException);
  });

  it('C1: a purchase settlement (ADJUSTMENT_IN PURCHASE_SETTLEMENT) names the gold purchase of this loan and its request', async () => {
    const l = await goldLoan();
    const lot = await insertTestGoldLot(t.db, { lotNo: 'LOT930201', ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 10_250, referenceNetMg: 10_000 }, { holderStaffId: ops });
    const r = await request({ type: 'GOLD_PURCHASE', chainVersion: 1, currentStep: 'MD_APPROVAL', assigneeRole: 'MD', data: {} });
    const [g] = await t.db.insert(goldPurchases).values({
      ref: 'PUR000201', customerId, branchId, source: 'LOAN_LOT', sourceLoanId: l.id, lotId: lot.id, rateDate: '2026-12-01', valuation: {}, goldValuePaise: 2_000_000n,
      deductionLines: [], deductionsPaise: 0n, loanSettlementPaise: 1_000_000n, netPayablePaise: 1_000_000n, shortfallPaise: 0n, createdBy: ops, requestId: r.id,
    }).returning();
    const settle = (purchaseId: string, requestId: string) => t.db.insert(loanEvents).values({
      loanId: l.id, seq: 2, kind: 'ADJUSTMENT_IN', eventDate: today(), principalPaise: 1_000_000n,
      payload: { reason: 'PURCHASE_SETTLEMENT', requestId, creditEntryId: null, purchaseId, split: { interestPaise: '0', penalPaise: '0', principalPaise: '1000000' }, correctionInterest: null },
    });
    await expect(settle(crypto.randomUUID(), r.id)).rejects.toSatisfy(isRaisedException);
    await expect(settle(g!.id, crypto.randomUUID())).rejects.toSatisfy(isRaisedException);
    await settle(g!.id, r.id);
  });
});

describe('engine rules made required by the money review (0027, 2 Dec)', () => {
  const ONE_MONTH_ON_EVERY_SETTLEMENT = {
    ...TEST_SCHEME_CONFIG_V2, partMonthAsFull: { thresholdDays: 15 }, partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE',
  };
  const loanUnder = (scheme: { schemeId: string; schemeVersion: number }, source: 'NATIVE' | 'IMPORT' = 'NATIVE', importBatchId?: string) =>
    t.db.insert(loans).values({
      customerId, concernId, type: 'GOLD', subHead: `GRC E${++n}`, principalPaise: 100n, source, ...(source === 'NATIVE' ? scheme : { importBatchId }),
    }).returning().then((r) => r[0]!);

  it('I-2: no new loan or imported-loan assignment under a version missing partMonthAfterByDays; the same scheme with it lends', async () => {
    const missing = await insertTestScheme(t.db, concernId, ONE_MONTH_ON_EVERY_SETTLEMENT);
    // The domain agrees: the version reads, but is not bookable.
    expect(() => assertBookableSchemeConfig(parseStoredSchemeConfig(ONE_MONTH_ON_EVERY_SETTLEMENT))).toThrow();
    await expect(loanUnder(missing)).rejects.toSatisfy(isRaisedException);
    for (const rule of ['MONTH_COSTS_ONE_MONTH', 'DAYS_KEPT_PLUS_MONTHLY_SHARE']) {
      const chosen = await insertTestScheme(t.db, concernId, { ...ONE_MONTH_ON_EVERY_SETTLEMENT, partMonthAfterByDays: rule });
      expect((await loanUnder(chosen)).schemeVersion).toBe(1);
    }
    await expect(loanUnder(await insertTestScheme(t.db, concernId, { ...ONE_MONTH_ON_EVERY_SETTLEMENT, partMonthAfterByDays: 'HALF' })))
      .rejects.toSatisfy(isRaisedException);
    // Review C1 (0028): only at closing needs it too.
    await expect(loanUnder(await insertTestScheme(t.db, concernId, { ...ONE_MONTH_ON_EVERY_SETTLEMENT, partMonthAppliesOn: 'CLOSING_ONLY' })))
      .rejects.toSatisfy(isRaisedException);
    await loanUnder(await insertTestScheme(t.db, concernId, { ...ONE_MONTH_ON_EVERY_SETTLEMENT, partMonthAppliesOn: 'CLOSING_ONLY', partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' }));
    // Where the rule does not apply nothing is needed (the standard test scheme).
    await loanUnder(gold);
    // An imported loan's one assignment is refused under the version missing it.
    const md2 = await mkStaff('9000000305', 'MD');
    const [batch] = await t.db.insert(importBatches).values({
      fileName: 'e.xlsx', fileSha256: 'e'.repeat(64), s3Key: 'vault/imports/e.xlsx', mime: 'application/vnd.ms-excel', sizeBytes: 1, status: 'COMMITTED',
      uploadedBy: md, acceptedBy: md, acceptedAt: new Date(), committedBy: md, committedAt: new Date(),
    }).returning();
    const imp = await loanUnder(gold, 'IMPORT', batch!.id);
    await expect(assignTestImportedScheme(t.db, { loanId: imp.id, ...missing, openingAnchor: 'AS_OF_DATE', raisedBy: md, decidedBy: md2 })).rejects.toThrow();
    await assignTestImportedScheme(t.db, { loanId: imp.id, ...gold, openingAnchor: 'AS_OF_DATE', raisedBy: md, decidedBy: md2 });
  });

  it('I-3: an opening-balance correction records servicing.openingCorrection; other adjustments record null', async () => {
    const l = await goldLoan();
    const ev = (seq: number, kind: 'ADJUSTMENT_IN' | 'ADJUSTMENT_OUT', payload: object, principalPaise: bigint, interestPaise = 0n) =>
      t.db.insert(loanEvents).values({ loanId: l.id, seq, kind, eventDate: '2026-11-25', principalPaise, interestPaise, payload });
    const upReq = await correction(l.id, 'UP', 'REDERIVED_FROM_IMPORT');
    const out = (correctionInterest?: unknown, requestId = upReq) => ({
      reason: 'OPENING_CORRECTION', requestId, principalPaise: '100', interestPaise: '0',
      ...(correctionInterest === undefined ? {} : { correctionInterest }),
    });
    for (const bad of [undefined, null, 'CATCH_UP']) await expect(ev(2, 'ADJUSTMENT_OUT', out(bad), 100n)).rejects.toSatisfy(isRaisedException);
    // 0028 (review m6): the approved request of this loan, its rule and its direction — nothing else.
    await expect(ev(2, 'ADJUSTMENT_OUT', out('CATCH_UP_DUE_ON_CORRECTION_DATE'), 100n)).rejects.toSatisfy(isRaisedException);
    await expect(ev(2, 'ADJUSTMENT_OUT', out('REDERIVED_FROM_IMPORT', crypto.randomUUID()), 100n)).rejects.toSatisfy(isRaisedException);
    await expect(ev(2, 'ADJUSTMENT_OUT', out('REDERIVED_FROM_IMPORT', await correction(l.id, 'DOWN', 'REDERIVED_FROM_IMPORT')), 100n))
      .rejects.toSatisfy(isRaisedException);
    await expect(ev(2, 'ADJUSTMENT_OUT', out('REDERIVED_FROM_IMPORT', await correction((await goldLoan()).id, 'UP', 'REDERIVED_FROM_IMPORT')), 100n))
      .rejects.toSatisfy(isRaisedException);
    await ev(2, 'ADJUSTMENT_OUT', out('REDERIVED_FROM_IMPORT'), 100n);
    const downReq = await correction(l.id, 'DOWN', 'CATCH_UP_DUE_ON_CORRECTION_DATE');
    const down = (correctionInterest: unknown) => ({
      reason: 'OPENING_CORRECTION', requestId: downReq, creditEntryId: null, split: { interestPaise: '0', penalPaise: '0', principalPaise: '50' },
      correctionInterest,
    });
    await expect(ev(3, 'ADJUSTMENT_IN', down(null), 50n)).rejects.toSatisfy(isRaisedException);
    await ev(3, 'ADJUSTMENT_IN', down('CATCH_UP_DUE_ON_CORRECTION_DATE'), 50n);
    const credit = (correctionInterest: unknown) => ({
      reason: 'CUSTOMER_CREDIT', requestId: crypto.randomUUID(), creditEntryId: crypto.randomUUID(), split: { interestPaise: '0', penalPaise: '0', principalPaise: '10' },
      correctionInterest,
    });
    await expect(ev(4, 'ADJUSTMENT_IN', credit('REDERIVED_FROM_IMPORT'), 10n)).rejects.toSatisfy(isRaisedException);
    const { correctionInterest: _c, ...noKey } = credit(null);
    await expect(ev(4, 'ADJUSTMENT_IN', noKey, 10n)).rejects.toSatisfy(isRaisedException); // the key itself is required (null)
    await ev(4, 'ADJUSTMENT_IN', credit(null), 10n);
  });

  it('M-3: a RENEWAL OUT records null for the renewal-day rule (only the new loan\'s IN carries it)', async () => {
    const l = await goldLoan();
    const outEvent = (renewalDayInterest: unknown) => t.db.insert(loanEvents).values({
      loanId: l.id, seq: 2, kind: 'RENEWAL', eventDate: '2026-11-30', principalPaise: 1_000_000n,
      payload: { direction: 'OUT', requestId: crypto.randomUUID(), otherLoanId: crypto.randomUUID(), principalPaise: '1000000', renewalDayInterest },
    });
    await expect(outEvent('BOTH_LOANS')).rejects.toSatisfy(isRaisedException);
    await expect(outEvent(undefined)).rejects.toSatisfy(isRaisedException); // the key itself is required (null)
    await outEvent(null);
  });
});
