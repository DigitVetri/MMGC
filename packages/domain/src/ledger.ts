import type { LoanType } from './org';

/** Double-entry ledger core (Stage 3a spec §2.6). Amounts are bigint paise > 0; the side says debit or credit. */
export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

/** What the account is for (posting rules find accounts by kind + dimensions, through accountCode). */
export const ACCOUNT_KINDS = [
  'CASH', 'BANK', 'IPM', 'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'INTEREST_INCOME', 'PENAL_INCOME', 'SUSPENSE', 'OTHER',
] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/** The account type each kind must have (DB CHECK ledger_accounts_kind_type repeats it). OTHER may be any type. */
export const ACCOUNT_KIND_TYPE: Record<Exclude<AccountKind, 'OTHER'>, AccountType> = {
  CASH: 'ASSET', BANK: 'ASSET', IPM: 'ASSET', LOAN_PRINCIPAL: 'ASSET', INTEREST_RECEIVABLE: 'ASSET',
  INTEREST_INCOME: 'INCOME', PENAL_INCOME: 'INCOME', SUSPENSE: 'LIABILITY',
};

export const LEDGER_SIDES = ['DR', 'CR'] as const;
export type LedgerSide = (typeof LEDGER_SIDES)[number];

/** ledger_transactions.kind. REVERSAL must reference the transaction it reverses. */
export const LEDGER_TXN_KINDS = ['DISBURSAL', 'PAYMENT', 'REVERSAL', 'ADJUSTMENT', 'OPENING'] as const;
export type LedgerTxnKind = (typeof LEDGER_TXN_KINDS)[number];

/**
 * Account codes (ledger_accounts.code, unique). Codes are built from stable business codes so posting rules are
 * pure: `CASH:HO`, `BANK:<bank account uuid>`, `LOAN_PRINCIPAL:GRC:GOLD`, `INTEREST_INCOME:GRC:GOLD`, `SUSPENSE`.
 */
export const accountCode = {
  cash: (branchCode: string) => `CASH:${branchCode}`,
  bank: (bankAccountId: string) => `BANK:${bankAccountId}`,
  ipm: (ipmAccountId: string) => `IPM:${ipmAccountId}`,
  loanPrincipal: (concernCode: string, loanType: LoanType) => `LOAN_PRINCIPAL:${concernCode}:${loanType}`,
  interestReceivable: (concernCode: string, loanType: LoanType) => `INTEREST_RECEIVABLE:${concernCode}:${loanType}`,
  interestIncome: (concernCode: string, loanType: LoanType) => `INTEREST_INCOME:${concernCode}:${loanType}`,
  penalIncome: (concernCode: string, loanType: LoanType) => `PENAL_INCOME:${concernCode}:${loanType}`,
  suspense: () => 'SUSPENSE',
} as const;
export const ACCOUNT_CODE_PATTERN = /^[A-Z_]+(:[A-Za-z0-9_-]+)*$/;

/** One line of a transaction to post. Accounts are named by code; @mmgc/ledger `post` resolves them. */
export interface LedgerEntryDraft {
  accountCode: string;
  side: LedgerSide;
  /** > 0 */
  amountPaise: bigint;
  /** Subledger dimension (the loan this line is about). */
  loanId?: string | null;
  memo?: string | null;
}

export interface LedgerTransactionDraft {
  kind: LedgerTxnKind;
  /** YYYY-MM-DD (IST). */
  businessDate: string;
  narration: string;
  branchId: string;
  concernId?: string | null;
  loanId?: string | null;
  /** What caused it, e.g. { type: 'payout', id }. No FK; for drill-down. */
  source?: { type: string; id: string } | null;
  /** REVERSAL only: the transaction it reverses, and why. */
  reversesId?: string | null;
  reason?: string | null;
  entries: LedgerEntryDraft[];
}

/** Debits = credits, at least two lines, every amount > 0. (The DB repeats this with a deferred constraint trigger.) */
export function isBalanced(entries: readonly Pick<LedgerEntryDraft, 'side' | 'amountPaise'>[]): boolean {
  if (entries.length < 2) return false;
  let dr = 0n;
  let cr = 0n;
  for (const e of entries) {
    if (e.amountPaise <= 0n) return false;
    if (e.side === 'DR') dr += e.amountPaise;
    else cr += e.amountPaise;
  }
  return dr === cr && dr > 0n;
}
