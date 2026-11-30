import { describe, expect, it } from 'vitest';
import { runChecks, type CheckContext, type CheckOutput, type MappingOptions } from './checks';
import { scanWorkbook } from './detect';
import type { FileKind } from './reader';
import { suggestByRules } from './synonyms';
import { buildCsv, buildXlsx, fakeAadhaar, type SheetSpec, type SheetValue } from './testing/sheets';
import { MASTER_HEADERS, cleanCustomers, expectedPaise, masterRows, type FakeCustomer } from './testing/synthetic';
import type { ColumnMapping } from './types';

const TODAY = '2026-11-28';

function ctx(over: Partial<CheckContext> = {}): CheckContext {
  let n = 0;
  return {
    batchId: 'b1',
    today: TODAY,
    concerns: [{ code: 'AP', name: 'AP' }, { code: 'GRC', name: 'GRC' }, { code: 'MAX', name: 'MAX' }],
    branches: [{ code: 'HO', name: 'Head Office' }, { code: 'B2', name: 'Tiruppur' }],
    staff: [{ id: 's-dheepak', name: 'DHEEPAK' }, { id: 's-raja', name: 'Raja Kumar' }],
    aliases: [],
    existingCids: new Set(),
    existingLoanKeys: new Set(),
    existingAadhaarHashes: new Map(),
    existingPanHashes: new Map(),
    existingPhoneHashes: new Map(),
    hashAadhaar: (v) => `hash-of-${v.length}-${v.slice(0, 2) === '99' ? 'x' : [...v].reverse().join('')}`,
    hashPan: (v) => `pan-${v}`,
    hashPhone: (v) => `phone-${v}`,
    maxPhones: 5,
    encryptCell: () => `v2.sealed${++n}`,
    ...over,
  };
}

const OPTIONS: MappingOptions = { asOfDate: '2026-11-27', defaultBranchCode: 'HO', defaultConcernCode: null, defaultLoanType: null };

function rulesMapping(bytes: Uint8Array, kind: FileKind, only?: string[]): ColumnMapping {
  const scan = scanWorkbook(bytes, kind);
  const mapping: ColumnMapping = {};
  for (const l of scan.layouts) {
    if (only && !only.includes(l.sheet)) continue;
    mapping[l.sheet] = Object.fromEntries(suggestByRules(l.sheet, l.headers).map((s) => [s.header, s.field]));
  }
  return mapping;
}

async function check(
  sheets: SheetSpec[], o: { options?: Partial<MappingOptions>; ctx?: Partial<CheckContext>; only?: string[]; edit?: (m: ColumnMapping) => void } = {},
): Promise<CheckOutput> {
  const bytes = await buildXlsx(sheets);
  const scan = scanWorkbook(bytes, 'xlsx');
  const columns = rulesMapping(bytes, 'xlsx', o.only);
  o.edit?.(columns);
  return runChecks({ bytes, kind: 'xlsx', scan, mapping: { columns, options: { ...OPTIONS, ...o.options } }, ctx: ctx(o.ctx) });
}

const codesAt = (out: CheckOutput, row: number) => out.issues.filter((i) => i.rowNumber === row).map((i) => i.code);
const rowOf = (rows: SheetValue[][], subHead: string) => rows.findIndex((r) => r[7] === subHead) + 1;

describe('runChecks: clean sheet', () => {
  it('no blockers or warnings, totals by type, per-customer subtotals match to the paisa, Aadhaar sealed', async () => {
    const customers = cleanCustomers(6);
    const rows = masterRows(customers, { grandTotal: true });
    const out = await check([{ name: 'MASTER', rows }]);
    expect(out.issues.filter((i) => i.severity !== 'INFO')).toEqual([]);
    const loans = customers.flatMap((c) => c.loans);
    expect(out.totals.customers).toBe(6);
    expect(out.totals.loans).toBe(loans.length);
    expect(out.totals.byType.GOLD.loans + out.totals.byType.UNSECURED.loans).toBe(loans.length);
    for (const c of customers) expect(out.totals.perCustomerPaise[c.cid]).toBe(expectedPaise(c));
    expect(out.subtotalChecks.length).toBeGreaterThanOrEqual(12);
    expect(out.subtotalChecks.every((s) => s.sheetPaise === s.computedPaise)).toBe(true);
    expect(out.rows.filter((r) => r.kind === 'DATA')).toHaveLength(loans.length);
    expect(out.rows.filter((r) => r.kind === 'SUBTOTAL')).toHaveLength(7);
    const first = out.rows.find((r) => r.kind === 'DATA')!;
    expect(first.normalised).toMatchObject({
      cid: 'CID0001', customerName: 'Test Customer 1', concernCode: 'GRC', loanType: 'GOLD', subHead: 'GRC 1010',
      pendingPrincipalPaise: '4001050', pendingInterestPaise: '120025', roiBps: 200, loanDate: '2024-01-12', asOfDate: '2026-11-27',
      phones: ['9800000001'], aadhaarLast4: fakeAadhaar(1).slice(-4), followByName: 'DHEEPAK', branchCode: 'HO',
    });
    expect(first.normalised!.aadhaarEnc).toMatch(/^v2\./);
    const json = JSON.stringify(out, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    for (const c of customers) expect(json).not.toContain(c.aadhaar!);
    // The INFO notes say where values came from.
    expect(out.issues.map((i) => i.code)).toContain('INFERRED_VALUES');
  });
});

describe('runChecks: every issue kind is reported with sheet / row / column', () => {
  it('row-level and customer-level rules', async () => {
    const customers: FakeCustomer[] = [
      { cid: 'CID0001', name: 'Kumar', loans: [{ subHead: 'GRC 1', pendingPrincipal: 100, pendingInt: 10 }], subtotal: { pendingPrincipal: 100, pendingInt: 10.01 } },
      {
        cid: 'CID0002', name: 'Selvi', aadhaar: fakeAadhaar(2), contact: '9876543210', subtotal: false,
        loans: [
          { subHead: 'GRC 2', pendingPrincipal: '1,00,000', pendingInt: '-' },
          { subHead: 'GRC2', pendingPrincipal: 5 },
          { subHead: 'GRC 3', pendingPrincipal: 'abc' },
          { subHead: 'GRC 4', pendingPrincipal: -5 },
          { subHead: null, pendingPrincipal: 5 },
          { subHead: 'GRC 6', type: 'HOUSE', pendingPrincipal: 5 },
          { subHead: 'ZZZ 7', pendingPrincipal: 5 },
          { subHead: 'GRC 8', loanDate: '31-02-2024', lastPaidDate: '01-01-2030', pendingPrincipal: 5 },
          { subHead: 'GRC 9', roi: 'two', months: '2.5', pendingPrincipal: 5 },
          { subHead: 'GRC 10', contact: '0422 2345678', aadhaar: '1234', pendingPrincipal: 5 },
          { subHead: 'GRC 11', pendingPrincipal: null },
          { subHead: 'GRC 12', followBy: 'DEEPAK', pendingPrincipal: 5 },
          { subHead: 'GRC 13', roi: 24, pendingPrincipal: 5 },
          { subHead: 'GRC 14', name: 'Totally Different Person', pendingPrincipal: 5 },
          { subHead: 'GRC 15', principal: '', pendingPrincipal: 5 },
          { subHead: 'GRC 16', aadhaar: fakeAadhaar(99), pendingPrincipal: 5 },
          { subHead: 'GRC 17', pendingPrincipal: 5, pendingInt: null },
        ],
      },
      { cid: 'X', name: 'NoCid', loans: [{ cid: null, subHead: 'GRC 20', pendingPrincipal: 5 }], subtotal: false },
      { cid: 'XYZ', name: 'BadCid', loans: [{ subHead: 'GRC 21', pendingPrincipal: 5 }], subtotal: false },
      { cid: 'CID-5', name: 'Reformat', loans: [{ subHead: 'GRC 22', pendingPrincipal: 5 }], subtotal: false },
      { cid: 'CID0006', name: 'Carry', loans: [{ subHead: 'GRC 23', pendingPrincipal: 5 }, { cid: null, name: null, subHead: 'GRC 24', pendingPrincipal: 6 }] },
      { cid: 'CID0007', name: 'Exists', loans: [{ subHead: 'GRC 25', pendingPrincipal: 5 }], subtotal: false },
      { cid: 'CID0008', name: 'LoanExists', loans: [{ subHead: 'GRC 800', pendingPrincipal: 5 }], subtotal: false },
      { cid: 'CID0009', name: '', loans: [{ name: null, subHead: 'GRC 26', pendingPrincipal: 5 }], subtotal: false },
      { cid: 'CID0010', name: 'Twin A', aadhaar: fakeAadhaar(10), loans: [{ subHead: 'GRC 27', pendingPrincipal: 5 }], subtotal: false },
      { cid: 'CID0011', name: 'Twin B', aadhaar: fakeAadhaar(10), loans: [{ subHead: 'GRC 28', pendingPrincipal: 5 }], subtotal: false },
      { cid: 'CID0012', name: 'Known', aadhaar: fakeAadhaar(12), loans: [{ subHead: 'GRC 29', pendingPrincipal: 5 }], subtotal: false },
    ];
    const rows = masterRows(customers);
    rows.splice(3, 0, [null, null, null, 'rows below copied from the old book']);
    rows.splice(5, 0, [...MASTER_HEADERS]);
    const out = await check(
      [{ name: 'MASTER', rows }, { name: 'FOLLOW BY', rows: [['Name', 'Staff', 'Area'], ['a', 'b', 'c']] }, { name: 'NOTES', rows: [['x']] }],
      {
        only: ['MASTER'],
        ctx: {
          existingCids: new Set(['CID0007']), existingLoanKeys: new Set(['GRC|GRC800']),
          existingAadhaarHashes: new Map([[ctx().hashAadhaar(fakeAadhaar(12)), 'CID0500']]),
        },
      },
    );
    const at = (subHead: string) => codesAt(out, rowOf(rows, subHead));
    expect(codesAt(out, 4)).toContain('ROW_SKIPPED');
    expect(codesAt(out, 6)).toContain('REPEATED_HEADER');
    expect(out.issues.find((i) => i.code === 'SUBTOTAL_MISMATCH')).toMatchObject({ severity: 'BLOCKER', column: 'Pending int', message: expect.stringContaining('₹0.01') });
    expect(at('GRC2')).toContain('DUPLICATE_LOAN_NUMBER');
    expect(at('GRC 3')).toContain('BAD_AMOUNT');
    expect(at('GRC 4')).toContain('NEGATIVE_AMOUNT');
    expect(out.issues.some((i) => i.code === 'MISSING_SUB_HEAD' && i.severity === 'BLOCKER')).toBe(true);
    expect(at('GRC 6')).toContain('UNKNOWN_LOAN_TYPE');
    expect(at('ZZZ 7')).toContain('UNKNOWN_CONCERN');
    expect(at('GRC 8')).toEqual(expect.arrayContaining(['BAD_DATE', 'FUTURE_DATE']));
    expect(at('GRC 9')).toEqual(expect.arrayContaining(['BAD_ROI', 'BAD_MONTHS']));
    expect(at('GRC 10')).toEqual(expect.arrayContaining(['BAD_PHONE', 'AADHAAR_LENGTH']));
    expect(at('GRC 11')).toContain('MISSING_PENDING_PRINCIPAL');
    expect(at('GRC 13')).toContain('ROI_HIGH');
    expect(at('GRC 15')).toContain('MISSING_PRINCIPAL');
    expect(at('GRC 17')).toContain('EMPTY_PENDING_INTEREST');
    expect(at('GRC 20')).toContain('MISSING_CID');
    expect(at('GRC 21')).toContain('BAD_CID');
    expect(at('GRC 22')).toContain('CID_REFORMATTED');
    expect(at('GRC 24')).toContain('CID_CARRIED_DOWN');
    expect(at('GRC 800')).toContain('LOAN_ALREADY_EXISTS');
    const staff = out.issues.find((i) => i.code === 'UNKNOWN_STAFF')!;
    expect(staff).toMatchObject({ severity: 'WARNING', column: 'Follow by' });
    expect(staff.suggestion).toMatchObject({ staffName: 'DEEPAK', candidates: [{ staffId: 's-dheepak', name: 'DHEEPAK' }] });
    const byCode = (code: string) => out.issues.filter((i) => i.code === code);
    expect(byCode('CONFLICTING_CUSTOMER_DETAILS')[0]).toMatchObject({ suggestion: { cid: 'CID0002', scope: 'CUSTOMER' } });
    expect(byCode('CONFLICTING_AADHAAR')[0]).toMatchObject({ severity: 'BLOCKER', suggestion: { cid: 'CID0002', canAccept: true } });
    expect(byCode('CUSTOMER_ALREADY_EXISTS')[0]!.suggestion).toMatchObject({ cid: 'CID0007' });
    expect(byCode('MISSING_CUSTOMER_NAME')[0]!.suggestion).toMatchObject({ cid: 'CID0009' });
    expect(byCode('DUPLICATE_AADHAAR')[0]!.message).toMatch(/CID0010.*CID0011|CID0011.*CID0010/);
    // Never a silent second record: an Aadhaar already in the system needs a decision (I2).
    expect(byCode('AADHAAR_ALREADY_REGISTERED')[0]).toMatchObject({ severity: 'BLOCKER', suggestion: { cid: 'CID0012', canAccept: true, canExclude: true } });
    expect(byCode('SHEET_NOT_IMPORTED')[0]).toMatchObject({ sheet: 'FOLLOW BY' });
    expect(byCode('SHEET_UNREADABLE')[0]).toMatchObject({ sheet: 'NOTES' });
    // Every row issue names its sheet and row; messages never carry a customer's name, phone or Aadhaar.
    for (const i of out.issues) {
      if (i.suggestion.scope === 'ROW') expect(i.sheet && i.rowNumber).toBeTruthy();
      for (const pii of ['Selvi', 'Kumar', '9876543210', fakeAadhaar(2), fakeAadhaar(99), fakeAadhaar(10), 'Totally Different']) expect(i.message).not.toContain(pii);
    }
  });

  it('batch and sheet level: no as-of date, missing required column, unmapped columns', async () => {
    const rows = masterRows(cleanCustomers(1));
    rows[0]!.push('Gross wt');
    const out = await check([{ name: 'MASTER', rows }], {
      options: { asOfDate: null },
      edit: (m) => { m.MASTER!['Pending principal'] = null; },
    });
    const codes = out.issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['MISSING_AS_OF_DATE', 'MISSING_REQUIRED_COLUMN', 'UNMAPPED_COLUMN']));
    expect(out.issues.find((i) => i.code === 'UNMAPPED_COLUMN' && i.column === 'Gross wt')).toBeTruthy();
  });

  it('merged CID and name cells fill down; a merged amount is counted once and announced; percent ROI', async () => {
    const rows: SheetValue[][] = [
      ['CID', 'Name', 'Sub head', 'Pending principal', 'Pending int', 'Closing', 'ROI'],
      ['CID0101', 'Merged Name', 'GRC 1', 100, 1, 300, { percent: 0.02 }],
      [null, null, 'GRC 2', 200, 2, null, { percent: 0.025 }],
    ];
    const out = await check([{ name: 'S', rows, merges: ['A2:A3', 'B2:B3', 'F2:F3'] }], { options: { defaultLoanType: 'GOLD' } });
    const data = out.rows.filter((r) => r.kind === 'DATA');
    expect(data.map((r) => r.normalised!.cid)).toEqual(['CID0101', 'CID0101']);
    expect(data.map((r) => r.normalised!.closingPaise)).toEqual(['30000', null]);
    expect(data.map((r) => r.normalised!.roiBps)).toEqual([200, 250]);
    expect(out.issues.find((i) => i.code === 'MERGED_AMOUNT')).toMatchObject({ rowNumber: 2, column: 'Closing' });
    expect(out.issues.some((i) => i.code === 'CID_CARRIED_DOWN' || i.code === 'MISSING_CID')).toBe(false);
  });

  it('implicit subtotal rows (no label, no loan number) and a wrong grand total', async () => {
    const rows: SheetValue[][] = [
      ['S.No', 'CID', 'Name', 'Sub head', 'Pending principal', 'Pending int'],
      [1, 'CID0201', 'A', 'GRC 1', 100.5, 1],
      [2, 'CID0201', 'A', 'GRC 2', 200, 2],
      [null, null, null, null, 300.5, 3],
      [3, 'CID0202', 'B', 'AP 1', 50, 0],
      [null, 'CID0202', null, null, { formula: 'SUM(E5:E5)', result: 50 }, 0],
      [null, null, 'GRAND TOTAL', null, 999, 3],
    ];
    const out = await check([{ name: 'S', rows }], { options: { defaultLoanType: 'GOLD' } });
    expect(out.rows.filter((r) => r.kind === 'SUBTOTAL').map((r) => r.rowNumber)).toEqual([4, 6, 7]);
    expect(out.totals.perCustomerPaise).toEqual({ CID0201: 30350n, CID0202: 5000n });
    expect(out.issues.filter((i) => i.severity === 'BLOCKER').map((i) => i.code).sort()).toEqual(['IMPLICIT_SUBTOTAL', 'SHEET_TOTAL_MISMATCH']);
  });

  it('csv: PAN, branch, as-of column, combined last paid cell, rounded amounts, checksum-failing Aadhaar', async () => {
    const bytes = buildCsv([
      ['CID', 'Customer Name', 'PAN', 'Branch', 'As on', 'Sub head', 'Pending principal', 'Pending int', 'Last paid date/amt', 'Aadhaar', 'Concern'],
      ['CID0301', 'P One', 'abcpe1234f', 'B2', '27-11-2026', '5970', '1,000.555', '0', '12-01-2024 / 5,000', '234123412346', 'GRC'],
      ['CID0302', 'P Two', 'BAD', 'Nowhere', '01-01-2031', '5971', '10', '0', 'sometime', '234123412345', 'grc'],
    ]);
    const scan = scanWorkbook(bytes, 'csv');
    const columns = rulesMapping(bytes, 'csv');
    const out = runChecks({ bytes, kind: 'csv', scan, mapping: { columns, options: { ...OPTIONS, defaultLoanType: 'GOLD' } }, ctx: ctx() });
    const [a, b] = out.rows.filter((r) => r.kind === 'DATA');
    expect(a!.normalised).toMatchObject({ branchCode: 'B2', panLast4: '234F', asOfDate: '2026-11-27', lastPaidDate: '2024-01-12', lastPaidPaise: '500000', pendingPrincipalPaise: '100056', concernCode: 'GRC', subHead: '5970' });
    expect(a!.normalised!.panEnc).toMatch(/^v2\./);
    expect(a!.raw.PAN).toMatch(/^v2\./);
    expect(codesAt(out, 2)).toContain('AMOUNT_ROUNDED');
    expect(codesAt(out, 3)).toEqual(expect.arrayContaining(['BAD_PAN', 'UNKNOWN_BRANCH', 'BAD_AS_OF_DATE', 'BAD_DATE', 'AADHAAR_INVALID']));
    expect(b!.normalised).toMatchObject({ branchCode: 'HO', concernCode: 'GRC' });
  });
});

describe('runChecks: layouts that must never import wrong balances (review #1–3)', () => {
  it('#1 a subtotal labelled in the Sub head column is a subtotal, never a loan (no carried CID, no defaults)', async () => {
    const rows: SheetValue[][] = [
      ['S.No', 'CID', 'Name', 'Sub head', 'Pending principal', 'Pending int'],
      [1, 'CID0501', 'A', 'GRC 1', 100, 1],
      [2, 'CID0501', 'A', 'GRC 2', 200, 2],
      [null, null, null, 'Sub Total', 300, 3],
      [3, 'CID0502', 'B', 'GRC 3', 50, 0],
      [null, null, null, 'TOTAL', null, null],
    ];
    const out = await check([{ name: 'S', rows }], { options: { defaultLoanType: 'GOLD', defaultConcernCode: 'GRC' } });
    expect(out.rows.filter((r) => r.kind === 'DATA').map((r) => r.subHead)).toEqual(['GRC 1', 'GRC 2', 'GRC 3']);
    expect(out.rows.find((r) => r.rowNumber === 4)!.kind).toBe('SUBTOTAL');
    expect(out.rows.find((r) => r.rowNumber === 6)!.kind).toBe('IGNORED');
    expect(out.issues.some((i) => i.code === 'CID_CARRIED_DOWN')).toBe(false);
    expect(out.totals.perCustomerPaise).toEqual({ CID0501: 30300n, CID0502: 5000n });
    expect(out.totals.loans).toBe(3);
  });

  it('#2 a row with amounts but no loan number is a subtotal only when it adds up (or S.No/Type are mapped and empty); otherwise a loan missing its number', async () => {
    // No S.No / Type columns; the amounts do not equal the block -> it is a loan row without a loan number.
    const loanLike: SheetValue[][] = [
      ['CID', 'Name', 'Sub head', 'Pending principal', 'Pending int'],
      ['CID0601', 'A', 'GRC 1', 100, 1],
      [null, null, null, 70, 2],
    ];
    const a = await check([{ name: 'S', rows: loanLike }], { options: { defaultLoanType: 'GOLD' } });
    expect(a.rows.find((r) => r.rowNumber === 3)!.kind).toBe('DATA');
    expect(a.issues.find((i) => i.rowNumber === 3 && i.code === 'MISSING_SUB_HEAD')).toBeTruthy();
    // Same layout, but the amounts equal the block: an inferred subtotal, announced.
    const adds = loanLike.map((r) => [...r]);
    adds[2] = [null, null, null, 100, 1];
    const b = await check([{ name: 'S', rows: adds }], { options: { defaultLoanType: 'GOLD' } });
    expect(b.rows.find((r) => r.rowNumber === 3)!.kind).toBe('SUBTOTAL');
    expect(b.issues.find((i) => i.code === 'IMPLICIT_SUBTOTAL')).toMatchObject({ severity: 'BLOCKER', rowNumber: 3, message: expect.stringContaining('row 2') });
    // S.No and Type mapped and empty: inferred subtotal even when it does not add up — the mismatch names the rows
    // and cannot simply be accepted (the row might be a loan).
    const structural: SheetValue[][] = [
      ['S.No', 'Type', 'CID', 'Name', 'Sub head', 'Pending principal', 'Pending int'],
      [1, 'GOLD', 'CID0701', 'A', 'GRC 1', 100, 1],
      [2, 'GOLD', 'CID0701', 'A', 'GRC 2', 200, 2],
      [null, null, null, null, null, 250, 4],
    ];
    const c = await check([{ name: 'S', rows: structural }]);
    expect(c.rows.find((r) => r.rowNumber === 4)!.kind).toBe('SUBTOTAL');
    const mismatch = c.issues.find((i) => i.code === 'SUBTOTAL_MISMATCH')!;
    expect(mismatch.message).toMatch(/rows 2, 3/);
    expect(mismatch.suggestion).toMatchObject({ canAccept: false });
    expect(c.issues.some((i) => i.code === 'IMPLICIT_SUBTOTAL')).toBe(true);
  });

  it('#2b ₹0 = ₹0 never "adds up": a loan with due now "-" but no loan number stays a loan', async () => {
    const rows: SheetValue[][] = [
      ['CID', 'Name', 'Sub head', 'Pending principal', 'Pending int', 'Due now'],
      ['CID0611', 'A', 'GRC 1', 100, 1, '-'],
      [null, null, null, 70, 2, '-'],
    ];
    const out = await check([{ name: 'S', rows }], { options: { defaultLoanType: 'GOLD' } });
    expect(out.rows.find((r) => r.rowNumber === 3)!.kind).toBe('DATA');
    expect(out.issues.find((i) => i.rowNumber === 3 && i.code === 'MISSING_SUB_HEAD')).toBeTruthy();
  });

  it('#2c an equal-amount second loan without a loan number is never dropped without a decision', async () => {
    const rows: SheetValue[][] = [
      ['CID', 'Name', 'Sub head', 'Pending principal', 'Pending int'],
      ['CID0621', 'A', 'GRC 1', 100, 1],
      [null, null, null, 100, 1],
    ];
    const out = await check([{ name: 'S', rows }], { options: { defaultLoanType: 'GOLD' } });
    const implicit = out.issues.find((i) => i.code === 'IMPLICIT_SUBTOTAL')!;
    expect(implicit).toMatchObject({ severity: 'BLOCKER', rowNumber: 3, suggestion: { canAccept: true, canExclude: false } });
    // Any difference on an inferred subtotal cannot simply be accepted.
    const diff: SheetValue[][] = [
      ['S.No', 'CID', 'Name', 'Sub head', 'Pending principal', 'Pending int'],
      [1, 'CID0631', 'A', 'GRC 1', 100, 1],
      [null, null, null, null, 100, 5],
    ];
    const d = await check([{ name: 'S', rows: diff }], { options: { defaultLoanType: 'GOLD' } });
    expect(d.issues.find((i) => i.code === 'SUBTOTAL_MISMATCH')!.suggestion).toMatchObject({ canAccept: false });
  });

  it('#3 horizontally and 2-D merged amounts are counted once and announced', async () => {
    const rows: SheetValue[][] = [
      ['CID', 'Name', 'Sub head', 'Pending principal', 'Pending int', 'Closing'],
      ['CID0801', 'A', 'GRC 1', 100, null, null],
      ['CID0802', 'B', 'GRC 2', 40, 2, 300],
      ['CID0803', 'C', 'GRC 3', 10, 1, null],
    ];
    const out = await check([{ name: 'S', rows, merges: ['D2:E2', 'F3:F4'] }], { options: { defaultLoanType: 'GOLD' } });
    const data = out.rows.filter((r) => r.kind === 'DATA');
    expect(data[0]!.normalised).toMatchObject({ pendingPrincipalPaise: '10000', pendingInterestPaise: '0' });
    expect(data.map((r) => r.normalised!.closingPaise)).toEqual([null, '30000', null]);
    const merged = out.issues.filter((i) => i.code === 'MERGED_AMOUNT');
    expect(merged.map((i) => [i.rowNumber, i.column])).toEqual([[2, 'Pending principal'], [3, 'Closing']]);
    expect(merged[0]!.message).toMatch(/columns/);
  });
});

describe('runChecks: review minor items', () => {
  it('dates outside 1950–today, implausible ages, fraction-looking ROI, negative informational amounts, subtotal rounding, masked Aadhaar, uncalculated formulas', async () => {
    const rows: SheetValue[][] = [
      ['CID', 'Name', 'Sub head', 'Pending principal', 'Pending int', 'Loan date', 'DOB', 'ROI', 'Closing', 'Aadhaar', 'Remarks'],
      ['CID1001', 'A', 'GRC 1', 100, 1, '01-01-1901', '01-01-2020', 0.02, -5, 'XXXX XXXX 1234', `aadhaar ${fakeAadhaar(3)} given`],
      ['CID1001', 'A', 'GRC 2', { formula: 'D2*2' }, 1, '01-01-2024', '01-01-1990', 2, 10, null, null],
      [null, null, 'Total', '100.005', 2, null, null, null, null, null, null],
    ];
    const out = await check([{ name: 'S', rows }], { options: { defaultLoanType: 'GOLD' } });
    const at = (r: number) => codesAt(out, r);
    expect(at(2)).toEqual(expect.arrayContaining(['IMPLAUSIBLE_DATE', 'ROI_LOW', 'NEGATIVE_AMOUNT', 'AADHAAR_MASKED']));
    expect(out.issues.find((i) => i.rowNumber === 2 && i.code === 'IMPLAUSIBLE_DATE' && i.column === 'DOB')!.message).not.toMatch(/2020/);
    expect(out.issues.find((i) => i.code === 'NEGATIVE_AMOUNT' && i.rowNumber === 2)!.severity).toBe('WARNING');
    expect(at(3)).toContain('FORMULA_NOT_CALCULATED');
    expect(at(4)).toContain('AMOUNT_ROUNDED');
    const first = out.rows.find((r) => r.rowNumber === 2)!;
    expect(JSON.stringify(first)).not.toContain(fakeAadhaar(3));
    expect(first.normalised!.remarks).toBe('aadhaar *** given');
    expect(first.raw.Remarks).toMatch(/^v2\./);
  });

  it('hidden sheets are announced; more than 5 phones are announced; 1904 dates', async () => {
    const rows: SheetValue[][] = [
      ['CID', 'Name', 'Sub head', 'Pending principal', 'Pending int', 'Contact', 'Loan date'],
      ['CID1101', 'A', 'GRC 1', 100, 1, '9800000001 / 9800000002 / 9800000003', 43000],
      ['CID1101', 'A', 'GRC 2', 100, 1, '9800000004 / 9800000005 / 9800000006', null],
    ];
    const out = await check([{ name: 'S', rows }, { name: 'H', rows, state: 'hidden' }], {
      options: { defaultLoanType: 'GOLD' }, only: ['S'], ctx: { date1904: true },
    });
    expect(out.issues.find((i) => i.code === 'HIDDEN_SHEET')).toMatchObject({ sheet: 'H', severity: 'INFO' });
    expect(out.issues.find((i) => i.code === 'TOO_MANY_PHONES')).toMatchObject({ severity: 'WARNING', suggestion: { cid: 'CID1101' } });
    // 43000 in the 1904 system is 2021-09-23 (1462 days later than in the 1900 system).
    expect(out.rows.find((r) => r.rowNumber === 2)!.normalised!.loanDate).toBe('2021-09-23');
  });
});

describe('runChecks: PAN and phone duplicates, like Aadhaar (I2)', () => {
  const sheet = (rows: (string | number | null)[][]) => [['CID', 'Name', 'Sub head', 'Pending principal', 'Pending int', 'PAN', 'Contact'], ...rows];
  it('a PAN under two CIDs is a warning; a PAN already registered needs a decision; nothing names the PAN', async () => {
    const out = await check([{ name: 'S', rows: sheet([
      ['CID1201', 'A', 'GRC 1', 100, 1, 'ABCPE1234F', null],
      ['CID1202', 'B', 'GRC 2', 100, 1, 'ABCPE1234F', null],
      ['CID1203', 'C', 'GRC 3', 100, 1, 'QQQPR1234S', null],
    ]) }], { options: { defaultLoanType: 'GOLD' }, ctx: { existingPanHashes: new Map([['pan-QQQPR1234S', 'CID0900']]) } });
    const dup = out.issues.find((i) => i.code === 'DUPLICATE_PAN')!;
    expect(dup).toMatchObject({ severity: 'WARNING', suggestion: { cid: 'CID1202', scope: 'CUSTOMER' } });
    expect(dup.message).toMatch(/CID1201 and CID1202 have the same PAN/);
    const known = out.issues.find((i) => i.code === 'PAN_ALREADY_REGISTERED')!;
    expect(known).toMatchObject({ severity: 'BLOCKER', suggestion: { cid: 'CID1203', canAccept: true, canExclude: true } });
    expect(known.message).toContain('CID0900');
    for (const i of out.issues) expect(i.message).not.toMatch(/ABCPE1234F|QQQPR1234S/);
  });
  it('a mobile under two CIDs or already on a customer is reported for information (families share phones)', async () => {
    const out = await check([{ name: 'S', rows: sheet([
      ['CID1301', 'A', 'GRC 1', 100, 1, null, '9800011111'],
      ['CID1302', 'B', 'GRC 2', 100, 1, null, '9800011111'],
      ['CID1303', 'C', 'GRC 3', 100, 1, null, '9800022222'],
    ]) }], { options: { defaultLoanType: 'GOLD' }, ctx: { existingPhoneHashes: new Map([['phone-9800022222', 'CID0901']]) } });
    expect(out.issues.find((i) => i.code === 'DUPLICATE_PHONE')).toMatchObject({ severity: 'INFO', suggestion: { cid: 'CID1302' } });
    expect(out.issues.find((i) => i.code === 'PHONE_ALREADY_REGISTERED')).toMatchObject({ severity: 'INFO', suggestion: { cid: 'CID1303' } });
    for (const i of out.issues) expect(i.message).not.toMatch(/98000/);
  });
  it('the number of mobiles kept per customer follows the MD setting', async () => {
    const out = await check([{ name: 'S', rows: [
      ['CID', 'Name', 'Sub head', 'Pending principal', 'Pending int', 'Contact'],
      ['CID1401', 'A', 'GRC 1', 100, 1, '9800000101 / 9800000102 / 9800000103'],
    ] }], { options: { defaultLoanType: 'GOLD' }, ctx: { maxPhones: 2 } });
    expect(out.issues.find((i) => i.code === 'TOO_MANY_PHONES')!.message).toMatch(/3 different mobile numbers; the first 2 are saved/);
  });
});

describe('runChecks: performance', () => {
  it('5,000 loan rows are checked in a few seconds', async () => {
    const customers = cleanCustomers(2600, { withAadhaar: false });
    const rows = masterRows(customers);
    const bytes = await buildXlsx([{ name: 'MASTER', rows }]);
    const loans = customers.reduce((a, c) => a + c.loans.length, 0);
    expect(loans).toBeGreaterThanOrEqual(5000);
    const t0 = Date.now();
    const scan = scanWorkbook(bytes, 'xlsx');
    const out = runChecks({ bytes, kind: 'xlsx', scan, mapping: { columns: rulesMapping(bytes, 'xlsx'), options: OPTIONS }, ctx: ctx() });
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(out.totals.loans).toBe(loans);
    expect(out.issues.filter((i) => i.severity !== 'INFO')).toEqual([]);
  }, 60_000);
});
