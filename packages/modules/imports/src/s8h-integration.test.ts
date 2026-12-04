// Stage 8 · H — the tracks together on one database: a vendor bill (D) with TDS (E) cannot be paid on a day the branch has
// closed (C) until an MD reopens it; the payment then reaches Tally (G) as one voucher with the TDS ledger, and the audit
// pack (F) shows the bill with its TDS and the reopened day.
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dayCloses, eq, sql, staff as staffT } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import {
  addExpenseHead, addVendor, approveExpense, buildTallyExport, ensureAccount, payExpense, post, setTallyMapping, submitExpense, verifyVendor,
} from '@mmgc/ledger';
import { updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { buildAuditPack } from './index';

const R = (r: number) => BigInt(r) * 100n;
let t: TestDb;
let head: TestStaff; let acc2: TestStaff; let oh: TestStaff; let md: TestStaff;
let branchId: string; let bankId: string;
const today = todayIST();

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [head, acc2, oh, md] = await Promise.all([
    makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Head' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }),
    makeStaff(t.db, { roles: ['OH'], name: 'OH One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }),
  ]);
  await t.db.update(staffT).set({ isDepartmentHead: true }).where(eq(staffT.id, head.id));
  bankId = (await ensureAccount(t.db, { code: 'BANK:H8', name: 'Current account', type: 'ASSET', kind: 'BANK', bankName: 'Sample Bank', bankAccountLast4: '8888' })).id;
  await ensureAccount(t.db, { code: 'OPENING:H8', name: 'Opening', type: 'EQUITY', kind: 'OTHER' });
  await t.db.transaction((tx) => post(tx, md.actor, {
    kind: 'OPENING_BALANCE', businessDate: addDays(today, -1), branchId, source: { type: 'test', id: randomUUID() }, narration: 'Opening',
    entries: [{ accountCode: 'BANK:H8', side: 'DR', amountPaise: R(500000) }, { accountCode: 'OPENING:H8', side: 'CR', amountPaise: R(500000) }],
  }));
  await updateSetting(t.db, md.actor, 'expenses.approvals', { accountsHeadUpToPaise: R(5000).toString(), ohUpToPaise: R(50000).toString() });
  await updateSetting(t.db, md.actor, 'tds.payments', { sections: [{ code: '194C', label: 'Contractors', rateBps: 100, noPanRateBps: 2000, singleBillAbovePaise: '3000000', yearlyAbovePaise: '10000000' }] });
  await updateSetting(t.db, md.actor, 'tally.export', { companyName: 'MMGC Gold Loans' });
}, 120_000);
afterAll(async () => { await t?.drop(); });

const why = (e: unknown) => String((e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message);

describe('Stage 8 · H — bill → closed day → reopen → TDS → Tally → audit pack', () => {
  it('works across the tracks', async () => {
    const { vendorId } = await addVendor(t.db, head.actor, { name: 'Kovai Electricals', pan: 'ABCPE1234F', tdsSection: '194C' });
    await verifyVendor(t.db, acc2.actor, { vendorId });
    const headId = (await addExpenseHead(t.db, md.actor, { name: 'Repairs' })).accountId;
    const { expenseId } = await submitExpense(t.db, acc2.actor, { vendorId, headAccountId: headId, branchId, billNo: 'KE-H1', billDate: today, amountPaise: R(40000).toString(), description: 'Wiring', billFileKey: `expenses/${randomUUID()}.pdf` });
    await approveExpense(t.db, oh.actor, { expenseId });

    // C: the branch's day is signed by Accounts and the OH → no posting dated today.
    const [close] = await t.db.insert(dayCloses).values({ branchId, businessDate: today, status: 'LOCKED', checks: [], accountsSignedBy: head.id, accountsSignedAt: new Date(), ohSignedBy: oh.id, ohSignedAt: new Date() } as never).returning();
    const refused = await payExpense(t.db, head.actor, { expenseId, fromAccountId: bankId, paymentRef: 'UTR-H8-1' }).then(() => null, (e: unknown) => e);
    expect(why(refused)).toMatch(/closed for this branch/);

    // An MD reopens it (C's service is tested in s8c; here the row as it leaves that service).
    await t.db.update(dayCloses).set({ status: 'REOPENED', reopenedBy: md.id, reopenedAt: new Date(), reopenReason: 'Repairs bill paid late' } as never).where(eq(dayCloses.id, close!.id));
    expect(await payExpense(t.db, head.actor, { expenseId, fromAccountId: bankId, paymentRef: 'UTR-H8-1' })).toMatchObject({ tdsPaise: R(400), paidPaise: R(39600) });

    // G: map every account with postings, export today → one voucher, three lines including TDS payable.
    const used = (await t.db.execute(sql`SELECT DISTINCT a.id, a.name FROM ledger_accounts a JOIN ledger_entries e ON e.account_id = a.id`)).rows as { id: string; name: string }[];
    for (const a of used) await setTallyMapping(t.db, head.actor, { accountId: a.id, tallyLedger: `T ${a.name}` });
    const x = await buildTallyExport(t.db, head.actor, { from: today, to: today });
    expect(x.vouchers).toBe(1);
    expect(x.xml.match(/<ALLLEDGERENTRIES.LIST>/g)).toHaveLength(3);
    expect(x.xml).toMatch(/<AMOUNT>-40000\.00<\/AMOUNT>/);
    expect(x.xml).toMatch(/<AMOUNT>400\.00<\/AMOUNT>/);

    // F: the audit pack shows the bill with its TDS and the reopened day.
    const { bytes } = await buildAuditPack(t.db, md.actor, { from: today, to: today });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as never);
    const exp = wb.getWorksheet('Expenses')!;
    expect(exp.rowCount).toBe(2);
    expect(String(exp.getRow(2).getCell(7).value)).toMatch(/400\.00/);
    expect(String(wb.getWorksheet('Daily closes')!.getRow(2).getCell(3).value)).toBe('REOPENED');
  });
});
