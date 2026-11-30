// Owner: 3a track D. Postings and system accounts are shown in the user's language; the stored English narration /
// account name stays as the fallback (and for exports).
import { LOAN_TYPES } from '@mmgc/domain';

type T = (key: string, values?: Record<string, string | number>) => string;

/** Narration for a posting: from its kind and what it is about, else the stored text. */
export function narrationLabel(
  t: T,
  r: { kind: string; narration: string; loanSubHead: string | null; reversesTxnNo: number | null },
): string {
  if ((r.kind === 'DISBURSAL' || r.kind === 'OPENING_BALANCE') && r.loanSubHead) return t(`narration.${r.kind}`, { subHead: r.loanSubHead });
  if (r.kind === 'REVERSAL' && r.reversesTxnNo != null) return t('narration.REVERSAL', { txnNo: r.reversesTxnNo });
  return r.narration;
}

const LOAN_KINDS = new Set(['LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'INTEREST_INCOME', 'PENAL_INCOME', 'FEE_INCOME']);

/** Name of a system account from its code (CASH:HO, LOAN_PRINCIPAL:GRC:GOLD, OPENING_EQUITY:GRC, SUSPENSE); bank and other accounts keep their own name. */
export function accountLabel(t: T, tLoanType: (k: string) => string, a: { code: string; name: string }): string {
  const [kind, x, y] = a.code.split(':');
  if (kind === 'CASH' && x) return t('accountName.CASH', { branch: x });
  if (kind && LOAN_KINDS.has(kind) && x && y && (LOAN_TYPES as readonly string[]).includes(y)) {
    return t(`accountName.${kind}`, { concern: x, type: tLoanType(y) });
  }
  if (kind === 'OPENING_EQUITY' && x) return t('accountName.OPENING_EQUITY', { concern: x });
  if (a.code === 'SUSPENSE') return t('accountName.SUSPENSE');
  return a.name;
}
