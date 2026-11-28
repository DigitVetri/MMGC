import { describe, expect, it } from 'vitest';
import { scanWorkbook } from './detect';
import { normaliseHeader, ruleMatch, suggestByRules } from './synonyms';
import { buildCsv, buildXlsx } from './testing/sheets';

describe('header synonyms', () => {
  it.each([
    ['S.No', 'sno'], ['Sl. No', 'sno'], ['CID', 'cid'], ['Cust ID', 'cid'], ['Nick name', 'nickname'], ['Type', 'loanType'],
    ['Sub head (loan no + vehicle no)', 'subHead'], ['SUB HEAD', 'subHead'], ['Principal', 'principal'], ['INT/EMI', 'interestOrEmi'],
    ['ROI', 'roi'], ['Loan date', 'loanDate'], ['Bill Dt', 'billDate'], ['Pending principal', 'pendingPrincipal'],
    ['Pending int', 'pendingInterest'], ['Months', 'monthsDue'], ['Closing', 'closingAmount'], ['Due now', 'dueNow'],
    ['DIFF/LTV', 'ltv'], ['DIFF', 'ltv'], ['Last paid date', 'lastPaidDate'], ['Last paid amt', 'lastPaidAmount'],
    ['Last paid date/amt', 'lastPaid'], ['Contact', 'phone'], ['Follow by', 'followBy'], ['Support by', 'support'],
    ['Full name', 'customerName'], ['Aadhaar name', 'aadhaarName'], ['Aadhar No', 'aadhaar'], ['Mobile 2', 'altPhone'],
    ['  pending   PRINCIPAL ', 'pendingPrincipal'], ['Principal Pending Amt', 'pendingPrincipal'],
  ])('%j -> %s', (header, field) => {
    expect(ruleMatch(header)?.field).toBe(field);
  });
  it('unknown headers are not guessed', () => {
    expect(ruleMatch('Gross wt')).toBeNull();
    expect(ruleMatch('Xyz')).toBeNull();
    expect(normaliseHeader(' Int / EMI ')).toBe('intemi');
  });
  it('per sheet, one column per field: a second phone becomes the alternate phone, other repeats are left for a person', () => {
    const s = suggestByRules('S', ['Contact', 'Phone', 'Loan date', 'Date', 'Remarks']);
    expect(s.map((x) => [x.header, x.field])).toEqual([
      ['Contact', 'phone'], ['Phone', 'altPhone'], ['Loan date', 'loanDate'], ['Date', null], ['Remarks', 'remarks'],
    ]);
    expect(s[3]!.reason).toMatch(/Loan date/);
  });
});

describe('scanWorkbook: messy layouts', () => {
  it('finds the header below a title, combines a merged group header, names blank and repeated headers', async () => {
    const bytes = await buildXlsx([{
      name: 'MASTER',
      rows: [
        ['MMGC COLLECTION MASTER DATA', null, null, null, null, null, null],
        [null],
        ['S.No', 'CID', 'Name', 'Pending', null, 'Date', 'Date'],
        [null, null, null, 'Principal', 'Int', null, null],
        [1, 'CID0001', 'Kumar', 100, 5, '12-01-2024', '13-01-2024', 'stray'],
        [null],
        [2, 'CID0002', 'Selvi', 200, 6, '12-01-2024', null],
        ['S.No', 'CID', 'Name', 'Pending', null, 'Date', 'Date'],
      ],
      merges: ['A1:G1', 'D3:E3', 'A3:A4', 'B3:B4', 'C3:C4'],
    }, { name: 'NOTES', rows: [['just a note']] }]);
    const scan = scanWorkbook(bytes, 'xlsx', { samples: 3 });
    expect(scan.unreadable).toEqual([{ sheet: 'NOTES', reason: 'NO_HEADER' }]);
    const [m] = scan.layouts;
    expect(m!.sheet).toBe('MASTER');
    expect(m!.headerRow).toBe(4);
    expect(m!.headers).toEqual(['S.No', 'CID', 'Name', 'Pending Principal', 'Pending Int', 'Date', 'Date (2)', 'Column H']);
    expect(m!.dataRowCount).toBe(2);
    expect(scan.samples.MASTER!['Pending Principal']).toEqual(['100', '200']);
  });

  it('header in row 1 of a csv', () => {
    const scan = scanWorkbook(buildCsv([['CID', 'Customer Name', 'Sub head', 'Pending principal'], ['CID0001', 'A', 'GRC 1', '10']]), 'csv');
    expect(scan.layouts[0]).toMatchObject({ sheet: 'CSV', headerRow: 1, headers: ['CID', 'Customer Name', 'Sub head', 'Pending principal'], dataRowCount: 1 });
  });
});
