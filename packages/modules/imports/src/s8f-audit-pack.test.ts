// Stage 8 · F: the audit pack — MD / Accounts Head / Compliance only (an ordinary Accounts person is refused); one workbook
// with every register for the period; the download is in the audit trail.
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog, eq, staff as staffT } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { todayIST } from '@mmgc/domain';
import { ensureAccount, post } from '@mmgc/ledger';
import { ForbiddenError } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { buildAuditPack } from './index';

let t: TestDb;
let md: TestStaff; let acc: TestStaff; let head: TestStaff; let ops: TestStaff;
const today = todayIST();

beforeAll(async () => {
  t = await createTestDb();
  const branchId = (await seedBranch(t.db)).id;
  [md, acc, head, ops] = await Promise.all([
    makeStaff(t.db, { roles: ['MD'], name: 'MD One' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Two' }),
    makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts Head' }), makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops One' }),
  ]);
  await t.db.update(staffT).set({ isDepartmentHead: true }).where(eq(staffT.id, head.id));
  await ensureAccount(t.db, { code: 'CASH:F', name: 'Branch cash', type: 'ASSET', kind: 'CASH', branchId });
  await ensureAccount(t.db, { code: 'OPENING:F', name: 'Opening', type: 'EQUITY', kind: 'OTHER' });
  await t.db.transaction((tx) => post(tx, md.actor, {
    kind: 'OPENING_BALANCE', businessDate: today, branchId, source: { type: 'test', id: randomUUID() }, narration: 'Opening cash',
    entries: [{ accountCode: 'CASH:F', side: 'DR', amountPaise: 1_234_500n }, { accountCode: 'OPENING:F', side: 'CR', amountPaise: 1_234_500n }],
  }));
}, 120_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 8 · F — audit pack', () => {
  it('who may download; every register in one workbook; the download recorded', async () => {
    await expect(buildAuditPack(t.db, ops.actor, { from: today, to: today })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(buildAuditPack(t.db, acc.actor, { from: today, to: today })).rejects.toThrow(/Accounts Head/);
    await expect(buildAuditPack(t.db, md.actor, { from: today, to: '2020-01-01' })).rejects.toThrow(/period/);
    const { bytes, fileName } = await buildAuditPack(t.db, head.actor, { from: today, to: today });
    expect(fileName).toBe(`mmgc-audit-pack-${today}-to-${today}.xlsx`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as never);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['About', 'Ledger', 'Receipts', 'Payouts', 'Expenses', 'Journals', 'Daily closes', 'Complaints', 'Audit trail']);
    const ledger = wb.getWorksheet('Ledger')!;
    expect(ledger.rowCount).toBe(3); // header + DR + CR
    expect(String(ledger.getRow(2).getCell(7).value)).toMatch(/12,345\.00/);
    const logged = await t.db.select().from(auditLog).where(eq(auditLog.action, 'auditPack.downloaded'));
    expect(logged).toHaveLength(1);
  });
});
