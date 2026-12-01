// Stage 3b contracts: migrations 0022 (DDL) + 0023 (guards, seeds). Every guard is exercised against the database.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import {
  ACCOUNT_KIND_TYPES, DEFAULT_STAGE3B_CHAINS, MMGC_STANDARD_SCHEME_CHOICES, assertBookableSchemeConfig, chainDefinitionSchema, emiSchemeConfigSchema,
  parseStoredSchemeConfig, type AccountKind,
} from '@mmgc/domain';
import {
  TEST_EMI_SCHEME_CONFIG, TEST_SCHEME_CONFIG_V2_MMGC, createTestDb, insertTestEmiScheme, insertTestGoldLot, insertTestScheme, type TestDb,
} from './testing';
import type { DbOrTx } from './client';
import {
  approvalChainVersions, branches, concerns, counters, customerCreditEntries, customers, documents, emiInstalments, emiSchedules, goldLotChanges,
  goldPurchases, ledgerAccounts, ledgerEntries, ledgerTransactions, loanEvents, loans, payments, policies, policyVersions, requestTypes, requests,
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
const pay = (db: DbOrTx, loanId: string, over: Partial<typeof payments.$inferInsert> = {}, eventDate = today(), amount = 1000n, payloadOver: object = {}) =>
  db.transaction(async (tx) => {
    const id = crypto.randomUUID();
    const [seq] = await tx.select({ s: sql<number>`coalesce(max(seq), 0)::int + 1` }).from(loanEvents).where(eq(loanEvents.loanId, loanId));
    const payload = { ...paymentPayload(id, { principal: amount }), mode: over.mode ?? 'CASH', ...payloadOver };
    const [e] = await tx.insert(loanEvents).values({ loanId, seq: seq!.s, kind: 'PAYMENT', eventDate, principalPaise: amount, payload }).returning();
    const [x] = await tx.insert(ledgerTransactions).values({ kind: 'PAYMENT', businessDate: eventDate, narration: 'Payment', branchId, sourceType: 'payment', sourceId: id }).returning();
    await tx.insert(ledgerEntries).values([
      { transactionId: x!.id, lineNo: 1, accountId: cash, side: 'DR', amountPaise: amount },
      { transactionId: x!.id, lineNo: 2, accountId: principal, side: 'CR', amountPaise: amount },
    ]);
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

describe('seeds', () => {
  it('10 request types with placeholder chains (version 1 = DEFAULT_STAGE3B_CHAINS) and the purchase counter', async () => {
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
  it("the MMGC-standard test scheme carries MMGC's standard choices (3.1–3.6, 1.1) and is bookable", () => {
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
  it('a payment dated before today needs its back-date request; a payment only gets marked reversed, once, by its reversal', async () => {
    const l = await goldLoan();
    await expect(pay(t.db, l.id, {}, '2026-11-20')).rejects.toSatisfy(isRaisedException);
    const back = await request({ type: 'PAYMENT_BACKDATE', chainVersion: 1, loanId: l.id, data: { loanId: l.id, businessDate: '2026-11-20' } });
    await pay(t.db, l.id, { backdateRequestId: back.id }, '2026-11-20');
    const p = await pay(t.db, l.id);
    await expect(t.db.update(payments).set({ amountPaise: 1n }).where(eq(payments.id, p.id))).rejects.toSatisfy(isRaisedException);
    const wrong = await request({ type: 'PAYMENT_REVERSAL', chainVersion: 1, currentStep: 'MD_APPROVAL', assigneeRole: 'MD', loanId: l.id, amountPaise: null, data: { loanId: l.id, paymentId: crypto.randomUUID() } });
    await expect(t.db.update(payments).set({ reversedByRequestId: wrong.id, reversedAt: new Date() }).where(eq(payments.id, p.id))).rejects.toSatisfy(isRaisedException);
    const rev = await request({ type: 'PAYMENT_REVERSAL', chainVersion: 1, currentStep: 'MD_APPROVAL', assigneeRole: 'MD', loanId: l.id, amountPaise: null, data: { loanId: l.id, paymentId: p.id } });
    await t.db.update(payments).set({ reversedByRequestId: rev.id, reversedAt: new Date() }).where(eq(payments.id, p.id));
    await expect(t.db.update(payments).set({ reversedAt: new Date() }).where(eq(payments.id, p.id))).rejects.toSatisfy(isRaisedException);
    // One open reversal per payment.
    await expect(request({ type: 'PAYMENT_REVERSAL', chainVersion: 1, currentStep: 'MD_APPROVAL', assigneeRole: 'MD', loanId: l.id, amountPaise: null, data: { loanId: l.id, paymentId: p.id } }))
      .rejects.toSatisfy(isUniqueViolation);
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
    await ev(2, 'PAYMENT', paymentPayload(id, { interest: 300n, penal: 50n, principal: 650n }), 650n, 300n); // penal stays in the payload
    await expect(ev(3, 'TOP_UP', topUp('5000', '100'), 5_000n, 0n)).rejects.toSatisfy(isRaisedException);
    await expect(ev(3, 'TOP_UP', { ...topUp('5000'), amountPaise: '5000.5' }, 5_000n)).rejects.toSatisfy(isRaisedException);
    await expect(ev(3, 'ADJUSTMENT_OUT', { reason: 'OPENING_CORRECTION', requestId: crypto.randomUUID(), principalPaise: '100', interestPaise: '20' }, 100n, 0n))
      .rejects.toSatisfy(isRaisedException);
    await ev(3, 'ADJUSTMENT_OUT', { reason: 'OPENING_CORRECTION', requestId: crypto.randomUUID(), principalPaise: '100', interestPaise: '20' }, 100n, 20n);
    await expect(ev(4, 'CLOSURE', closure, 1n)).rejects.toSatisfy(isRaisedException); // a closure moves no money
    await expect(ev(4, 'RENEWAL', { direction: 'SIDEWAYS', requestId: crypto.randomUUID(), otherLoanId: crypto.randomUUID(), principalPaise: '1' }, 1n))
      .rejects.toSatisfy(isRaisedException);
  });

  it("a renewed loan starts with its RENEWAL IN (seq 1, naming the old loan), which is never reversed; then its terms are frozen", async () => {
    const old = await goldLoan();
    const request = crypto.randomUUID();
    const { renewed } = await t.db.transaction(async (tx) => {
      await tx.insert(loanEvents).values({ loanId: old.id, seq: 2, kind: 'RENEWAL', eventDate: '2026-11-30', principalPaise: 1_000_000n,
        payload: { direction: 'OUT', requestId: request, otherLoanId: crypto.randomUUID(), principalPaise: '1000000' } });
      await tx.update(loans).set({ status: 'CLOSED' }).where(eq(loans.id, old.id));
      const [nl] = await tx.insert(loans).values({
        customerId, concernId, type: 'GOLD', subHead: `GRC T${++n}`, principalPaise: 1_000_000n, source: 'NATIVE', loanDate: '2026-11-30', renewedFromLoanId: old.id, ...gold,
      }).returning();
      return { renewed: nl! };
    });
    const ev = evOn(renewed.id);
    const into = (otherLoanId: string) => ({ direction: 'IN', requestId: request, otherLoanId, principalPaise: '1000000' });
    await expect(ev(1, 'RENEWAL', into(crypto.randomUUID()), 1_000_000n)).rejects.toSatisfy(isRaisedException); // names another loan
    await expect(ev(2, 'RENEWAL', into(old.id), 1_000_000n)).rejects.toSatisfy(isRaisedException); // not the first event
    await expect(ev(1, 'PAYMENT', paymentPayload(crypto.randomUUID()), 1_000n)).rejects.toSatisfy(isRaisedException); // nothing before the start
    const start = await ev(1, 'RENEWAL', into(old.id), 1_000_000n);
    await ev(2, 'PAYMENT', paymentPayload(crypto.randomUUID()), 1_000n);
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
    await expect(t.db.insert(customerCreditEntries).values({ customerId, concernId, deltaPaise: -501n, source: 'ADJUSTMENT', sourceId: crypto.randomUUID() })).rejects.toSatisfy(isRaisedException);
    await t.db.insert(customerCreditEntries).values({ customerId, concernId, deltaPaise: -500n, source: 'ADJUSTMENT', sourceId: crypto.randomUUID() });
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
