// Stage 8 · E — TDS on vendor payments (worked examples, then on a real database: a vendor's section only once the CA's
// table exists; the payment posts amount − TDS to the bank and TDS to TDS payable; the register shows it), and repeated
// cash just under the limit (the window rule; a flag decided once by Compliance, its evidence never changed).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { complianceFlags, customers, eq, sql, staff as staffT } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { COMPLIANCE_FLAG_RULES_DEFAULT, addDays, findStructuring, justUnder, tdsForPayment, todayIST, type TdsSection } from '@mmgc/domain';
import { ForbiddenError, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  addExpenseHead, addVendor, approveExpense, decideComplianceFlag, ensureAccount, listComplianceFlags, payExpense, post, runComplianceFlags, submitExpense, tdsRegister, verifyVendor,
} from './index';

const S194C: TdsSection = { code: '194C', label: 'Contractors', rateBps: 100, noPanRateBps: 2000, singleBillAbovePaise: '3000000', yearlyAbovePaise: '10000000' };
const R = (r: number) => BigInt(r) * 100n;

describe('Stage 8 · E — the rules', () => {
  it('TDS: below both thresholds nothing; above the single bill or the year\'s total, the rate (no PAN: the higher rate); to the rupee', () => {
    expect(tdsForPayment(R(25000), S194C, { fyPaidBeforePaise: 0n, hasPan: true })).toBe(0n);
    expect(tdsForPayment(R(40000), S194C, { fyPaidBeforePaise: 0n, hasPan: true })).toBe(R(400)); // 1 % of 40,000
    expect(tdsForPayment(R(25000), S194C, { fyPaidBeforePaise: R(90000), hasPan: true })).toBe(R(250)); // the year passes ₹1,00,000
    expect(tdsForPayment(R(40000), S194C, { fyPaidBeforePaise: 0n, hasPan: false })).toBe(R(8000)); // 20 %
    // ₹12,345.67 at 1 % with no thresholds = ₹123.4567 → ₹123.
    expect(tdsForPayment(1_234_567n, { ...S194C, singleBillAbovePaise: null, yearlyAbovePaise: null }, { fyPaidBeforePaise: 0n, hasPan: true })).toBe(R(123));
  });

  it('cash just under the limit: within 10 % below it; two in 7 days is one window, a third later starts a new count', () => {
    const limit = R(20000);
    expect([justUnder(R(18000), limit, 10), justUnder(R(17999), limit, 10), justUnder(R(20000), limit, 10)]).toEqual([true, false, false]);
    const rows = [
      { date: '2026-11-01', amountPaise: R(19500) }, { date: '2026-11-02', amountPaise: R(5000) }, { date: '2026-11-05', amountPaise: R(19900) },
      { date: '2026-11-20', amountPaise: R(19000) }, { date: '2026-11-28', amountPaise: R(18500) },
    ];
    const w = findStructuring(rows, limit, COMPLIANCE_FLAG_RULES_DEFAULT.structuring);
    expect(w.map((x) => x.map((y) => y.date))).toEqual([['2026-11-01', '2026-11-05']]); // 20th and 28th are 8 days apart
  });
});

let t: TestDb;
let head: TestStaff; let acc2: TestStaff; let oh: TestStaff; let md: TestStaff; let compliance: TestStaff;
let branchId: string; let bankId: string; let customerId: string;
const today = todayIST();

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [head, acc2, oh, md, compliance] = await Promise.all([
    makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Head' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }),
    makeStaff(t.db, { roles: ['OH'], name: 'OH One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }), makeStaff(t.db, { roles: ['COMPLIANCE'], name: 'Compliance One' }),
  ]);
  await t.db.update(staffT).set({ isDepartmentHead: true }).where(eq(staffT.id, head.id));
  bankId = (await ensureAccount(t.db, { code: 'BANK:E8', name: 'Current account', type: 'ASSET', kind: 'BANK', bankName: 'Sample Bank', bankAccountLast4: '5555' })).id;
  await ensureAccount(t.db, { code: 'OPENING:E8', name: 'Opening', type: 'EQUITY', kind: 'OTHER' });
  await t.db.transaction((tx) => post(tx, md.actor, {
    kind: 'OPENING_BALANCE', businessDate: addDays(today, -1), branchId, source: { type: 'test', id: randomUUID() }, narration: 'Opening',
    entries: [{ accountCode: 'BANK:E8', side: 'DR', amountPaise: R(500000) }, { accountCode: 'OPENING:E8', side: 'CR', amountPaise: R(500000) }],
  }));
  await updateSetting(t.db, md.actor, 'expenses.approvals', { accountsHeadUpToPaise: R(5000).toString(), ohUpToPaise: R(50000).toString() });
  customerId = (await t.db.insert(customers).values({ cid: 'CID88800001', branchId, fullName: 'Customer E', nameNormalised: 'customer e' }).returning())[0]!.id;
}, 120_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 8 · E — TDS on a real database', () => {
  it('a vendor\'s section needs the CA\'s table; the payment deducts TDS; the register shows it', async () => {
    await expect(addVendor(t.db, head.actor, { name: 'Kovai Electricals', pan: 'ABCPE1234F', tdsSection: '194C' })).rejects.toThrow(/CA must set the TDS/);
    await updateSetting(t.db, md.actor, 'tds.payments', { sections: [S194C] });
    await expect(addVendor(t.db, head.actor, { name: 'Kovai Electricals', pan: 'ABCPE1234F', tdsSection: '194J' })).rejects.toThrow(/194J is not in the TDS settings/);
    const { vendorId } = await addVendor(t.db, head.actor, { name: 'Kovai Electricals', pan: 'ABCPE1234F', tdsSection: '194c' });
    await verifyVendor(t.db, acc2.actor, { vendorId });
    const headId = (await addExpenseHead(t.db, md.actor, { name: 'Repairs' })).accountId;
    const { expenseId } = await submitExpense(t.db, acc2.actor, { vendorId, headAccountId: headId, branchId, billNo: 'KE-9', billDate: today, amountPaise: R(40000).toString(), description: 'Wiring', billFileKey: `expenses/${randomUUID()}.pdf` });
    await approveExpense(t.db, oh.actor, { expenseId });
    const r = await payExpense(t.db, head.actor, { expenseId, fromAccountId: bankId, paymentRef: 'UTR-E8-1' });
    expect(r).toMatchObject({ tdsPaise: R(400), paidPaise: R(39600) });
    const bal = async (code: string) => BigInt(((await t.db.execute(sql`SELECT coalesce(sum(CASE WHEN e.side = 'DR' THEN e.amount_paise ELSE -e.amount_paise END), 0)::text AS b FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE a.code = ${code}`)).rows[0] as { b: string }).b);
    expect(await bal('BANK:E8')).toBe(R(500000 - 39600));
    expect(await bal('TDS_PAYABLE_VENDORS')).toBe(-R(400));
    await expect(tdsRegister(t.db, compliance.actor)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await tdsRegister(t.db, md.actor)).toEqual([expect.objectContaining({ vendor: 'Kovai Electricals', section: '194C', tds: R(400).toString() })]);
  });
});

describe('Stage 8 · E — flags on a real database', () => {
  it('the job runs on an empty book; a flag is seen by Compliance and the MDs only and decided once with a reason', async () => {
    expect(await runComplianceFlags(t.db, today)).toEqual({ raised: 0 });
    const [f] = await t.db.insert(complianceFlags).values({ kind: 'STRUCTURING', customerId, dedupeKey: `t:${randomUUID()}`, evidence: [{ date: today, amountPaise: R(19500).toString() }] }).returning();
    await expect(listComplianceFlags(t.db, head.actor)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await listComplianceFlags(t.db, md.actor))[0]).toMatchObject({ status: 'OPEN', cid: 'CID88800001' });
    await expect(decideComplianceFlag(t.db, md.actor, { flagId: f!.id, decision: 'CLEARED', reason: 'ok' })).rejects.toBeInstanceOf(ForbiddenError);
    await decideComplianceFlag(t.db, compliance.actor, { flagId: f!.id, decision: 'CLEARED', reason: 'Two separate loans, salary cash' });
    await expect(decideComplianceFlag(t.db, compliance.actor, { flagId: f!.id, decision: 'CONFIRMED', reason: 'again' })).rejects.toThrow(/already decided/);
    await expect(t.db.delete(complianceFlags).where(eq(complianceFlags.id, f!.id))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never deleted/) } });
  });
});
