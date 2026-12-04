// Stage 8 · D on a real database: expenses need the MD's approval bands (unset → refused); a vendor is verified by a
// second person; the same vendor + bill + amount never twice; each band is approved at its level (Accounts Head ≤ ₹5,000,
// OH ≤ ₹50,000, else MD), never by the submitter; paid from cash or bank (bank needs a UTR) and posted. Transfers,
// adjustments and journals: balanced, never on an account kept by its own records, a transfer only between money accounts;
// a second Accounts person posts it; above ₹25,000 the OH approves too. Bills and journals never change once submitted.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, expenses, sql, staff as staffT } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, expenseApprover, todayIST } from '@mmgc/domain';
import { ForbiddenError, TwoPersonViolation, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  addExpenseHead, addVendor, approveExpense, approveJournal, ensureAccount, payExpense, post, prepareJournal, rejectExpense, submitExpense, verifyVendor,
} from './index';

let t: TestDb;
let head: TestStaff; let acc2: TestStaff; let ops: TestStaff; let oh: TestStaff; let md: TestStaff;
let branchId: string; let cashId: string; let bankId: string; let rentId: string; let stationeryId: string; let payableId: string; let custPayableId: string;
const today = todayIST();
const R = (r: number) => (BigInt(r) * 100n).toString();
const bill = () => `expenses/${randomUUID()}.jpg`;
const doc = () => `journals/${randomUUID()}.pdf`;
const balance = async (id: string) => BigInt(((await t.db.execute(sql`SELECT coalesce(sum(CASE WHEN side = 'DR' THEN amount_paise ELSE -amount_paise END), 0)::text AS b FROM ledger_entries WHERE account_id = ${id}`)).rows[0] as { b: string }).b);

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [head, acc2, ops, oh, md] = await Promise.all([
    makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Head' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }),
    makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Operations One' }), makeStaff(t.db, { roles: ['OH'], name: 'OH One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }),
  ]);
  await t.db.update(staffT).set({ isDepartmentHead: true }).where(eq(staffT.id, head.id));
  cashId = (await ensureAccount(t.db, { code: 'CASH:D', name: 'Branch cash', type: 'ASSET', kind: 'CASH', branchId })).id;
  bankId = (await ensureAccount(t.db, { code: 'BANK:D', name: 'Current account', type: 'ASSET', kind: 'BANK', bankName: 'Sample Bank', bankAccountLast4: '4444' })).id;
  payableId = (await ensureAccount(t.db, { code: 'RENT_PAYABLE', name: 'Rent payable', type: 'LIABILITY', kind: 'OTHER' })).id;
  custPayableId = (await ensureAccount(t.db, { code: 'CUSTOMER_PAYABLE:D', name: 'Customer payable', type: 'LIABILITY', kind: 'CUSTOMER_PAYABLE' })).id;
  await ensureAccount(t.db, { code: 'OPENING:D', name: 'Opening', type: 'EQUITY', kind: 'OTHER' });
  await t.db.transaction((tx) => post(tx, md.actor, {
    kind: 'OPENING_BALANCE', businessDate: addDays(today, -1), branchId, source: { type: 'test', id: randomUUID() }, narration: 'Opening',
    entries: [{ accountCode: 'CASH:D', side: 'DR', amountPaise: 10_000_000n }, { accountCode: 'BANK:D', side: 'DR', amountPaise: 50_000_000n }, { accountCode: 'OPENING:D', side: 'CR', amountPaise: 60_000_000n }],
  }));
}, 120_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 8 · D — expenses', () => {
  it('the band rule: up to and including each limit', () => {
    const s = { accountsHeadUpToPaise: R(5000), ohUpToPaise: R(50000) };
    expect([expenseApprover(500_000n, s), expenseApprover(500_001n, s), expenseApprover(5_000_000n, s), expenseApprover(5_000_001n, s)]).toEqual(['ACCOUNTS_HEAD', 'OH', 'OH', 'MD']);
  });

  let vendorId = ''; let small = ''; let rent = '';
  it('heads by an MD; vendors verified by a second person; nothing is submitted until the MD sets the bands', async () => {
    await expect(addExpenseHead(t.db, head.actor, { name: 'Rent' })).rejects.toBeInstanceOf(ForbiddenError);
    rentId = (await addExpenseHead(t.db, md.actor, { name: 'Rent' })).accountId;
    stationeryId = (await addExpenseHead(t.db, md.actor, { name: 'Stationery & printing' })).accountId;
    vendorId = (await addVendor(t.db, acc2.actor, { name: 'Sri Stationers', gstin: '33ABCDE1234F1Z5' })).vendorId;
    await expect(addVendor(t.db, head.actor, { name: ' sri stationers ' })).rejects.toThrow(/already exists/);
    const draft = { vendorId, headAccountId: stationeryId, branchId, billNo: 'B-17', billDate: today, amountPaise: R(4500), description: 'Receipt books', billFileKey: bill() };
    await expect(submitExpense(t.db, ops.actor, draft)).rejects.toThrow(/An MD must set who approves expenses/);
    await updateSetting(t.db, md.actor, 'expenses.approvals', { accountsHeadUpToPaise: R(5000), ohUpToPaise: R(50000) });
    await expect(submitExpense(t.db, ops.actor, draft)).rejects.toThrow(/not verified yet/);
    await expect(verifyVendor(t.db, acc2.actor, { vendorId })).rejects.toBeInstanceOf(TwoPersonViolation);
    await verifyVendor(t.db, head.actor, { vendorId });
    const r = await submitExpense(t.db, ops.actor, draft);
    expect(r.approverLevel).toBe('ACCOUNTS_HEAD');
    small = r.expenseId;
    await expect(submitExpense(t.db, ops.actor, { ...draft, billNo: 'b-17 ', billFileKey: bill() })).rejects.toThrow(/already recorded/);
  });

  it('approved at its level, not by the submitter; paid from the branch cash and posted', async () => {
    await expect(approveExpense(t.db, acc2.actor, { expenseId: small })).rejects.toThrow(/approved by the Accounts Head/);
    await approveExpense(t.db, head.actor, { expenseId: small });
    await expect(payExpense(t.db, ops.actor, { expenseId: small, fromAccountId: cashId })).rejects.toBeInstanceOf(ForbiddenError);
    await payExpense(t.db, acc2.actor, { expenseId: small, fromAccountId: cashId });
    expect(await balance(stationeryId)).toBe(450_000n);
    expect(await balance(cashId)).toBe(9_550_000n); // ₹1,00,000 − ₹4,500
    await expect(t.db.update(expenses).set({ amountPaise: 1n }).where(eq(expenses.id, small))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/cannot become|never changes/) } });
  });

  it('₹30,000 → the OH; from the bank only with a UTR. ₹60,000 → an MD; the submitter can never decide it', async () => {
    rent = (await submitExpense(t.db, head.actor, { headAccountId: rentId, branchId, billDate: today, amountPaise: R(30000), description: 'December rent', billFileKey: bill() })).expenseId;
    await expect(approveExpense(t.db, head.actor, { expenseId: rent })).rejects.toBeInstanceOf(TwoPersonViolation);
    await expect(approveExpense(t.db, acc2.actor, { expenseId: rent })).rejects.toThrow(/approved by the OH/);
    await approveExpense(t.db, oh.actor, { expenseId: rent });
    await expect(payExpense(t.db, acc2.actor, { expenseId: rent, fromAccountId: bankId })).rejects.toThrow(/UTR/);
    await payExpense(t.db, acc2.actor, { expenseId: rent, fromAccountId: bankId, paymentRef: 'UTR12345' });
    expect(await balance(rentId)).toBe(3_000_000n);
    const big = (await submitExpense(t.db, ops.actor, { headAccountId: rentId, branchId, billDate: today, amountPaise: R(60000), description: 'Deposit', billFileKey: bill() })).expenseId;
    await expect(approveExpense(t.db, oh.actor, { expenseId: big })).rejects.toThrow(/approved by an MD/);
    await rejectExpense(t.db, md.actor, { expenseId: big, reason: 'Deposit is not an expense' });
  });
});

describe('Stage 8 · D — transfers, adjustments, journals', () => {
  const base = () => ({ businessDate: today, branchId, reason: 'Cash deposited in bank', documentKey: doc() });
  it('refused until the MD sets the limit; balanced; never on a control account; a transfer only between money accounts', async () => {
    const lines = [{ accountId: bankId, side: 'DR' as const, amountPaise: R(20000) }, { accountId: cashId, side: 'CR' as const, amountPaise: R(20000) }];
    await expect(prepareJournal(t.db, acc2.actor, { kind: 'TRANSFER', ...base(), lines })).rejects.toThrow(/An MD must set above which amount/);
    await updateSetting(t.db, md.actor, 'accounts.adjustmentApprovals', { ohAbovePaise: R(25000) });
    await expect(prepareJournal(t.db, acc2.actor, { kind: 'TRANSFER', ...base(), lines: [lines[0]!, { ...lines[1]!, amountPaise: R(19999) }] })).rejects.toThrow(/must be equal/);
    await expect(prepareJournal(t.db, acc2.actor, { kind: 'JOURNAL', ...base(), lines: [lines[0]!, { accountId: custPayableId, side: 'CR', amountPaise: R(20000) }] })).rejects.toThrow(/kept by its own records/);
    await expect(prepareJournal(t.db, acc2.actor, { kind: 'TRANSFER', ...base(), lines: [{ accountId: rentId, side: 'DR', amountPaise: R(20000) }, lines[1]!] })).rejects.toThrow(/between cash, bank and IPM/);
    const { journalId, needsOh } = await prepareJournal(t.db, acc2.actor, { kind: 'TRANSFER', ...base(), lines });
    expect(needsOh).toBe(false);
    await expect(approveJournal(t.db, acc2.actor, { journalId })).rejects.toBeInstanceOf(TwoPersonViolation);
    expect(await approveJournal(t.db, head.actor, { journalId })).toEqual({ status: 'POSTED' });
    expect(await balance(cashId)).toBe(7_550_000n); // ₹95,500 − ₹20,000
  });

  it('above ₹25,000: checked by Accounts, then the OH posts it', async () => {
    const { journalId, needsOh } = await prepareJournal(t.db, acc2.actor, {
      kind: 'ADJUSTMENT', ...base(), reason: 'January rent accrued', lines: [{ accountId: rentId, side: 'DR', amountPaise: R(30000) }, { accountId: payableId, side: 'CR', amountPaise: R(30000) }],
    });
    expect(needsOh).toBe(true);
    await expect(approveJournal(t.db, oh.actor, { journalId })).rejects.toThrow(/Another Accounts person checks it first/);
    expect(await approveJournal(t.db, head.actor, { journalId })).toEqual({ status: 'CHECKED' });
    await expect(approveJournal(t.db, head.actor, { journalId })).rejects.toThrow(/the OH also approves/);
    expect(await approveJournal(t.db, oh.actor, { journalId })).toEqual({ status: 'POSTED' });
    expect(await balance(payableId)).toBe(-3_000_000n);
    await expect(t.db.execute(sql`UPDATE manual_journals SET reason = 'changed' WHERE id = ${journalId}`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/cannot become|never changes/) } });
  });
});
