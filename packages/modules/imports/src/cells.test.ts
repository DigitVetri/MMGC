import { describe, expect, it } from 'vitest';
import {
  parseAadhaarCell, parseCidCell, parseDateCell, parseLastPaidCell, parseLoanTypeCell, parseMoneyCell, parseMonthsCell, parsePanCell,
  parsePhonesCell, parseRoiCell, serialToIsoDate, splitSubHead, type Cell,
} from './cells';

const s = (text: string): Cell => ({ text, kind: 'string' });
const n = (text: string): Cell => ({ text, kind: 'number' });

describe('parseMoneyCell (Indian formats, never a JS number)', () => {
  it.each([
    ['1,23,456.78', 12345678n], ['₹ 1,23,456', 12345600n], ['Rs. 5000', 500000n], ['Rs 5,000/-', 500000n], ['5000/-', 500000n],
    ['INR 25,200.5', 2520050n], ['  7 ', 700n], ['-', 0n], ['nil', 0n], ['0', 0n], ['(1,234.00)', -123400n], ['-250', -25000n],
  ])('%j -> %s paise', (text, paise) => {
    expect(parseMoneyCell(s(text))).toEqual({ status: 'ok', paise, rounded: false });
  });
  it('reads numeric cells from their exact XML text, including float noise and exponents', () => {
    expect(parseMoneyCell(n('1234.5600000000002'))).toEqual({ status: 'ok', paise: 123456n, rounded: false });
    expect(parseMoneyCell(n('1234.5599999999999'))).toEqual({ status: 'ok', paise: 123456n, rounded: false });
    expect(parseMoneyCell(n('1.2345E5'))).toEqual({ status: 'ok', paise: 12345000n, rounded: false });
  });
  it('rounds real sub-paisa amounts half-up and says so', () => {
    expect(parseMoneyCell(s('10.555'))).toEqual({ status: 'ok', paise: 1056n, rounded: true });
  });
  it('digit grouping must be Indian or Western; a sign before the rupee symbol is fine', () => {
    expect(parseMoneyCell(s('1,23,45,678'))).toEqual({ status: 'ok', paise: 12345678_00n, rounded: false });
    expect(parseMoneyCell(s('12,345,678'))).toEqual({ status: 'ok', paise: 12345678_00n, rounded: false });
    expect(parseMoneyCell(s('-₹1,234'))).toEqual({ status: 'ok', paise: -123400n, rounded: false });
    expect(parseMoneyCell(s('1,2,3'))).toEqual({ status: 'bad' });
    expect(parseMoneyCell(s('12,34'))).toEqual({ status: 'bad' });
    expect(parseMoneyCell(s('1234,567'))).toEqual({ status: 'bad' });
  });
  it('empty and unreadable cells', () => {
    expect(parseMoneyCell(undefined)).toEqual({ status: 'empty' });
    expect(parseMoneyCell(s('   '))).toEqual({ status: 'empty' });
    expect(parseMoneyCell(s('12 thousand'))).toEqual({ status: 'bad' });
    expect(parseMoneyCell(s('1.2.3'))).toEqual({ status: 'bad' });
    expect(parseMoneyCell(s('9'.repeat(20)))).toEqual({ status: 'bad' });
  });
});

describe('parseDateCell', () => {
  const today = '2026-11-28';
  it.each([
    ['12-01-2024', '2024-01-12'], ['12/01/2024', '2024-01-12'], ['12.01.2024', '2024-01-12'], ['5/3/24', '2024-03-05'],
    ['12-Jan-24', '2024-01-12'], ['12 Jan 2024', '2024-01-12'], ['12-january-2024', '2024-01-12'], ['2024-01-12', '2024-01-12'],
    ['Jan 12, 2024', '2024-01-12'], ['12-01-2024 10:30', '2024-01-12'], ['1/2/85', '1985-02-01'],
  ])('%j -> %s', (text, iso) => {
    expect(parseDateCell(s(text), today)).toEqual({ status: 'ok', iso });
  });
  it('Excel serial numbers (number cells, or digits typed as text)', () => {
    expect(parseDateCell(n('45303'), today)).toEqual({ status: 'ok', iso: '2024-01-12' });
    expect(parseDateCell(n('45303.75'), today)).toEqual({ status: 'ok', iso: '2024-01-12' });
    expect(parseDateCell(s('45303'), today)).toEqual({ status: 'ok', iso: '2024-01-12' });
    expect(serialToIsoDate(1, true)).toBe('1904-01-02');
  });
  it('date cells already carry an ISO date', () => {
    expect(parseDateCell({ text: '2024-01-12', kind: 'date' }, today)).toEqual({ status: 'ok', iso: '2024-01-12' });
  });
  it('rejects impossible dates and flags month/day order', () => {
    expect(parseDateCell(s('31-02-2024'), today)).toEqual({ status: 'bad' });
    expect(parseDateCell(s('soon'), today)).toEqual({ status: 'bad' });
    expect(parseDateCell(s('01/13/2024'), today)).toEqual({ status: 'bad', monthDayOrder: true });
    expect(parseDateCell(undefined, today)).toEqual({ status: 'empty' });
  });
});

describe('other cells', () => {
  it('ROI in % per month -> basis points', () => {
    expect(parseRoiCell(s('2%'))).toEqual({ status: 'ok', bps: 200, rounded: false });
    expect(parseRoiCell(s('2.75 %'))).toEqual({ status: 'ok', bps: 275, rounded: false });
    expect(parseRoiCell(n('1.5'))).toEqual({ status: 'ok', bps: 150, rounded: false });
    expect(parseRoiCell({ text: '0.02', kind: 'percent' })).toEqual({ status: 'ok', bps: 200, rounded: false });
    expect(parseRoiCell(s('1.125'))).toEqual({ status: 'ok', bps: 113, rounded: true });
    expect(parseRoiCell(s('two'))).toEqual({ status: 'bad' });
  });
  it('months', () => {
    expect(parseMonthsCell(s('3'))).toEqual({ status: 'ok', months: 3 });
    expect(parseMonthsCell(s('3 months'))).toEqual({ status: 'ok', months: 3 });
    expect(parseMonthsCell(s('2.5'))).toEqual({ status: 'bad' });
  });
  it('phones: one or more per cell, +91 / 0 prefixes, bad pieces counted', () => {
    expect(parsePhonesCell(s('98765 43210 / +91 91234-56780'))).toEqual({ phones: ['9876543210', '9123456780'], bad: 0 });
    expect(parsePhonesCell(n('9876543210'))).toEqual({ phones: ['9876543210'], bad: 0 });
    expect(parsePhonesCell(s('0422 2345678'))).toEqual({ phones: [], bad: 1 });
    expect(parsePhonesCell(undefined)).toEqual({ phones: [], bad: 0 });
  });
  it('Aadhaar: full (Verhoeff), masked last 4, wrong length, wrong check digit', () => {
    expect(parseAadhaarCell(s('2341 2341 2346'))).toEqual({ status: 'full', value: '234123412346' });
    expect(parseAadhaarCell(n('234123412346'))).toEqual({ status: 'full', value: '234123412346' });
    expect(parseAadhaarCell(s('XXXX XXXX 2346'))).toEqual({ status: 'last4', last4: '2346' });
    expect(parseAadhaarCell(s('23412341234'))).toEqual({ status: 'bad', reason: 'LENGTH' });
    expect(parseAadhaarCell(s('234123412345'))).toEqual({ status: 'bad', reason: 'CHECKSUM' });
  });
  it('PAN', () => {
    expect(parsePanCell(s('abcpe1234f'))).toEqual({ status: 'ok', value: 'ABCPE1234F' });
    expect(parsePanCell(s('ABC123'))).toEqual({ status: 'bad' });
  });
  it('CID: kept as written when valid, reformatted when close', () => {
    expect(parseCidCell(s('CID0187'))).toEqual({ status: 'ok', cid: 'CID0187', reformatted: false });
    expect(parseCidCell(s(' cid 0187 '))).toEqual({ status: 'ok', cid: 'CID0187', reformatted: false });
    expect(parseCidCell(s('CID-187'))).toEqual({ status: 'ok', cid: 'CID0187', reformatted: true });
    expect(parseCidCell(n('187'))).toEqual({ status: 'ok', cid: 'CID0187', reformatted: true });
    expect(parseCidCell(s('ABC'))).toEqual({ status: 'bad' });
  });
  it('loan type synonyms', () => {
    expect(parseLoanTypeCell(s('Gold Loan'))).toBe('GOLD');
    expect(parseLoanTypeCell(s('UNSECURE'))).toBe('UNSECURED');
    expect(parseLoanTypeCell(s('two wheeler'))).toBe('BIKE');
    expect(parseLoanTypeCell(s('4W'))).toBe('CAR');
    expect(parseLoanTypeCell(s('house'))).toBeNull();
  });
  it('sub head with a vehicle number after the loan number', () => {
    expect(splitSubHead('MAX578 TN38BX4521')).toEqual({ subHead: 'MAX578', vehicleNo: 'TN38BX4521' });
    expect(splitSubHead('BIKE-Bi013 / TN 38 AB 1234')).toEqual({ subHead: 'BIKE-Bi013', vehicleNo: 'TN38AB1234' });
    expect(splitSubHead('GRC  5970 ')).toEqual({ subHead: 'GRC 5970', vehicleNo: null });
  });
  it('last paid "date / amount" in one cell', () => {
    expect(parseLastPaidCell(s('12-01-2024 / 5,000'), '2026-11-28')).toEqual({ date: '2024-01-12', paise: 500000n, ok: true });
    expect(parseLastPaidCell(s('12-01-2024'), '2026-11-28')).toEqual({ date: '2024-01-12', paise: null, ok: true });
    expect(parseLastPaidCell(s('whenever'), '2026-11-28')).toEqual({ date: null, paise: null, ok: false });
  });
});
