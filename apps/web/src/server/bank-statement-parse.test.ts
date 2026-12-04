// Stage 8 · B: the statement reader — headings found anywhere above the lines, signed amount or debit / credit columns,
// "opening balance" rows skipped, unreadable rows named, then the balances checked by the service.
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { checkStatementBalances } from '@mmgc/ledger';
import { parseBankStatement } from './bank-statement-parse';

const csv = (s: string) => new TextEncoder().encode(s);

describe('parseBankStatement', () => {
  it('debit / credit columns: money in +, money out −, balances add up', () => {
    const file = csv('Sample Bank statement\nAccount 1234\nTxn Date,Narration,Ref No,Debit,Credit,Balance\n01-12-2026,Opening balance,,,,"1,000.00"\n02-12-2026,NEFT IN,UTR001,,"5,000.00","6,000.00"\n03-12-2026,SMS CHARGES,,5.90,,"5,994.10"\n');
    const { lines, sha256 } = parseBankStatement(file, { date: 'Txn Date', description: 'Narration', reference: 'Ref No', amount: null, debit: 'Debit', credit: 'Credit', balance: 'Balance' });
    expect(lines.map((l) => [l.txnDate, l.reference, l.amountPaise, l.balancePaise])).toEqual([['2026-12-02', 'UTR001', 500_000n, 600_000n], ['2026-12-03', null, -590n, 599_410n]]);
    expect(checkStatementBalances(lines)).toEqual({ openingPaise: 100_000n, closingPaise: 599_410n });
    expect(sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  it('a signed amount column; missing headings and unreadable rows are named', () => {
    const map = { date: 'Date', description: 'Details', reference: null, amount: 'Amount', debit: null, credit: null, balance: 'Balance' };
    expect(parseBankStatement(csv('Date,Details,Amount,Balance\n2026-12-02,IN,100,100\n2026-12-03,OUT,-40,60\n'), map).lines.map((l) => l.amountPaise)).toEqual([10_000n, -4_000n]);
    expect(() => parseBankStatement(csv('When,What,How much\n'), map)).toThrow(/No header row/);
    expect(() => parseBankStatement(csv('Date,Details,Amount,Balance\nyesterday,IN,abc,100\n'), map)).toThrow(/row 2/);
  });
});
