import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog, desc, eq } from '@mmgc/db';
import { NotFoundError } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { buildLoansWorkbook, exportCustomerLoans, groupLoansByType, paiseToRupeesNumber, type LoansExportLabels } from './loans-export';
import { listCustomerLoans } from './loans-read';
import { insertCustomer, insertLoan, makeStaffIn, seedBranchRow, seedConcernRow } from './test-fixtures';

const LOANS_EXPORT_TEST_LABELS: LoansExportLabels = {
  sheetName: 'Loans',
  title: (cid, name) => `Loans of ${name} (${cid})`,
  generatedOn: (d) => `Exported on ${d}`,
  columns: {
    number: '#', sno: 'S.No', type: 'Type', concern: 'Concern', subHead: 'Loan no.', status: 'Status', loanDate: 'Loan date', roi: 'ROI',
    principal: 'Principal', pendingPrincipal: 'Pending principal', pendingInterest: 'Pending interest', totalDue: 'Total due', asOf: 'As of',
    monthsDue: 'Months due', lastPaidDate: 'Last paid', lastPaidAmount: 'Last paid amount', vehicle: 'Vehicle', followBy: 'Follow by', support: 'Support',
  },
  types: { GOLD: 'Gold', UNSECURED: 'Unsecured', BIKE: 'Bike', CAR: 'Car' },
  statuses: { OPEN: 'Open', REVIEW: 'Review', CLOSED: 'Closed' },
  subtotal: (type) => `${type} subtotal`,
  grandTotal: 'Grand total',
  balanceUnreadable: 'Balance could not be read',
};

let t: TestDb;
let ops: TestStaff;
let opsB2: TestStaff;
let custId: string;

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  opsB2 = await makeStaffIn(t.db, ['OPERATIONS'], (await seedBranchRow(t.db, 'B2')).id);
  const grc = await seedConcernRow(t.db, 'GRC');
  custId = (await insertCustomer(t.db, { branchId: ops.actor.branchId, name: 'Kumar', cid: 'CID0187' })).id;
  await insertLoan(t.db, { customerId: custId, concernId: grc.id, type: 'GOLD', subHead: 'GRC 5970', principal: 10_000_000n, pendingPrincipal: 8_000_050n, pendingInterest: 120_000n, legacySno: '12' });
  await insertLoan(t.db, { customerId: custId, concernId: grc.id, type: 'GOLD', subHead: 'GRC 5971', principal: 5_000_000n, pendingPrincipal: 5_000_000n, pendingInterest: 0n });
  await insertLoan(t.db, { customerId: custId, concernId: grc.id, type: 'CAR', subHead: 'CAR-9', principal: 70_000_000n, pendingPrincipal: 1n, pendingInterest: 2n, vehicleNo: 'TN38AB1234' });
});
afterAll(async () => { await t.drop(); });

const sheetText = (bytes: Uint8Array) => {
  const files = unzipSync(bytes);
  return Object.entries(files).filter(([n]) => n.endsWith('.xml')).map(([, b]) => strFromU8(b)).join('\n');
};

describe('groupLoansByType (F4)', () => {
  it('groups in Gold/Unsecured/Bike/Car order, only types that have loans, with subtotals to the paisa', async () => {
    const groups = groupLoansByType(await listCustomerLoans(t.db, ops.actor, custId));
    expect(groups.map((g) => [g.type, g.loans.length])).toEqual([['GOLD', 2], ['CAR', 1]]);
    expect(groups[0]!.subtotal).toEqual({ principalPaise: 15_000_000n, pendingPrincipalPaise: 13_000_050n, pendingInterestPaise: 120_000n, totalPaise: 13_120_050n });
  });
});

describe('paiseToRupeesNumber', () => {
  it('converts exact decimal text, never via float arithmetic on paise', () => {
    expect(paiseToRupeesNumber(8_000_050n)).toBe(80000.5);
    expect(paiseToRupeesNumber(1n)).toBe(0.01);
    expect(paiseToRupeesNumber(-12_345n)).toBe(-123.45);
    expect(paiseToRupeesNumber(0n)).toBe(0);
  });
});

describe('buildLoansWorkbook', () => {
  it('writes amounts of ₹10 lakh crore (10^15 paise) or more as exact text, not a rounded number', async () => {
    const [loan] = await listCustomerLoans(t.db, ops.actor, custId);
    const huge = { ...loan!, principalPaise: 123_456_789_012_345_678n };
    const xml = sheetText(await buildLoansWorkbook({ cid: 'CID0187', customerName: 'Kumar', today: '2026-11-28', loans: [huge], labels: LOANS_EXPORT_TEST_LABELS }));
    expect(xml).toContain('1234567890123456.78');
    expect(xml).not.toMatch(/<v>1\.23456789012345\d*E\+?15<\/v>/);
  });
});

describe('buildLoansWorkbook with an unreadable balance', () => {
  it('writes "balance could not be read" in that row instead of zero amounts', async () => {
    const [loan] = await listCustomerLoans(t.db, ops.actor, custId);
    const bad = { ...loan!, subHead: 'GRC 9999', balanceUnreadable: true, balance: { ...loan!.balance, principalPaise: 0n, interestPaise: 0n, totalPaise: 0n } };
    const xml = sheetText(await buildLoansWorkbook({ cid: 'CID0187', customerName: 'Kumar', today: '2026-11-28', loans: [bad], labels: LOANS_EXPORT_TEST_LABELS }));
    expect(xml).toContain('Balance could not be read');
  });
});

describe('exportCustomerLoans', () => {
  it('builds an .xlsx with grouped rows, subtotals and a grand total, and audits the export', async () => {
    const r = await exportCustomerLoans(t.db, ops.actor, custId, LOANS_EXPORT_TEST_LABELS, { today: '2026-11-28' });
    expect(r.filename).toBe('loans-CID0187-2026-11-28.xlsx');
    expect([...r.bytes.slice(0, 2)]).toEqual([0x50, 0x4b]); // zip
    const xml = sheetText(r.bytes);
    for (const s of ['GRC 5970', 'GRC 5971', 'CAR-9', 'TN38AB1234', 'Gold subtotal', 'Car subtotal', 'Grand total', 'CID0187']) expect(xml).toContain(s);
    expect(xml).toContain('80000.5');
    expect(xml).toContain('131200.5'); // gold subtotal total due
    const [a] = await t.db.select().from(auditLog).where(eq(auditLog.action, 'customer.loansExported')).orderBy(desc(auditLog.seq)).limit(1);
    expect(a).toMatchObject({ actorStaffId: ops.id, entityId: custId, after: { loans: 3 } });
  });
  it('is branch-scoped and needs loans.view', async () => {
    await expect(exportCustomerLoans(t.db, opsB2.actor, custId, LOANS_EXPORT_TEST_LABELS)).rejects.toThrow(NotFoundError);
    const it = await makeStaff(t.db, { roles: ['IT_ADMIN'] });
    await expect(exportCustomerLoans(t.db, it.actor, custId, LOANS_EXPORT_TEST_LABELS)).rejects.toThrow(/permission/);
  });
});
