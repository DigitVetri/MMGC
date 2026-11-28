import { describe, expect, it } from 'vitest';
import { accountLabel, narrationLabel } from './labels';

const t = (k: string, v: Record<string, string | number> = {}) => `${k}|${Object.entries(v).map(([a, b]) => `${a}=${b}`).join(',')}`;

describe('ledger labels', () => {
  it('narrations come from the kind and what the posting is about, else the stored text', () => {
    expect(narrationLabel(t, { kind: 'DISBURSAL', narration: 'Loan GRC0001 disbursed', loanSubHead: 'GRC0001', reversesTxnNo: null })).toBe('narration.DISBURSAL|subHead=GRC0001');
    expect(narrationLabel(t, { kind: 'REVERSAL', narration: 'x', loanSubHead: null, reversesTxnNo: 7 })).toBe('narration.REVERSAL|txnNo=7');
    expect(narrationLabel(t, { kind: 'ADJUSTMENT', narration: 'Manual fix', loanSubHead: null, reversesTxnNo: null })).toBe('Manual fix');
  });
  it('system accounts are named from their code; bank accounts keep their name', () => {
    const lt = (k: string) => `T:${k}`;
    expect(accountLabel(t, lt, { code: 'CASH:HO', name: 'Cash — HO' })).toBe('accountName.CASH|branch=HO');
    expect(accountLabel(t, lt, { code: 'LOAN_PRINCIPAL:GRC:GOLD', name: 'x' })).toBe('accountName.LOAN_PRINCIPAL|concern=GRC,type=T:GOLD');
    expect(accountLabel(t, lt, { code: 'OPENING_EQUITY:GRC', name: 'x' })).toBe('accountName.OPENING_EQUITY|concern=GRC');
    expect(accountLabel(t, lt, { code: 'BANK:0b1c', name: 'Current account, Erode' })).toBe('Current account, Erode');
  });
});
