import type { LoanType } from './org';

/** Double-entry ledger core (Stage 3a spec §2.6). Amounts are bigint paise > 0; the side says debit or credit. */
export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

/**
 * What the account is for (posting rules find accounts by kind + dimensions, through accountCode).
 * FEE_INCOME: processing / other fees · CUSTOMER_PAYABLE: money owed back to a customer (excess paid, auction surplus) ·
 * ROUNDING: rounding differences · GST_PAYABLE: GST collected · STOCK_GOLD: MMGC's own gold (purchases, auctions).
 */
export const ACCOUNT_KINDS = [
  'CASH', 'BANK', 'IPM', 'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'INTEREST_INCOME', 'PENAL_INCOME', 'SUSPENSE', 'OTHER',
  'FEE_INCOME', 'CUSTOMER_PAYABLE', 'ROUNDING', 'GST_PAYABLE', 'STOCK_GOLD',
] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/**
 * The account types each kind may have (DB CHECK ledger_accounts_kind_type repeats it — tested equal). OTHER may be
 * any type. IPM may be an asset (money placed with an institution) or a liability (an institution's money held — e.g.
 * a pledge loan taken); SUSPENSE and ROUNDING sit on either side until cleared.
 */
export const ACCOUNT_KIND_TYPES: Record<Exclude<AccountKind, 'OTHER'>, readonly AccountType[]> = {
  CASH: ['ASSET'], BANK: ['ASSET'], IPM: ['ASSET', 'LIABILITY'], LOAN_PRINCIPAL: ['ASSET'], INTEREST_RECEIVABLE: ['ASSET'],
  INTEREST_INCOME: ['INCOME'], PENAL_INCOME: ['INCOME'], SUSPENSE: ['ASSET', 'LIABILITY'],
  FEE_INCOME: ['INCOME'], CUSTOMER_PAYABLE: ['LIABILITY'], ROUNDING: ['INCOME', 'EXPENSE'], GST_PAYABLE: ['LIABILITY'], STOCK_GOLD: ['ASSET'],
};
export const isAllowedAccountType = (kind: AccountKind, type: AccountType): boolean =>
  kind === 'OTHER' || ACCOUNT_KIND_TYPES[kind].includes(type);

export const LEDGER_SIDES = ['DR', 'CR'] as const;
export type LedgerSide = (typeof LEDGER_SIDES)[number];

/**
 * ledger_transactions.kind. REVERSAL must reference the transaction it reverses. OPENING_BALANCE = an imported loan's
 * opening principal / interest receivable against opening equity (postOpeningBalance). 3b/5/7 post the servicing kinds.
 */
export const LEDGER_TXN_KINDS = [
  'DISBURSAL', 'PAYMENT', 'REVERSAL', 'ADJUSTMENT', 'OPENING_BALANCE',
  'INTEREST_CHARGE', 'PENAL_CHARGE', 'WAIVER', 'TOPUP', 'PART_RELEASE', 'CLOSURE', 'RENEWAL', 'GOLD_PURCHASE',
] as const;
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
  feeIncome: (concernCode: string, loanType: LoanType) => `FEE_INCOME:${concernCode}:${loanType}`,
  customerPayable: (concernCode: string) => `CUSTOMER_PAYABLE:${concernCode}`,
  rounding: (concernCode: string) => `ROUNDING:${concernCode}`,
  gstPayable: (concernCode: string) => `GST_PAYABLE:${concernCode}`,
  stockGold: (branchCode: string) => `STOCK_GOLD:${branchCode}`,
  /** Opening equity (kind OTHER, type EQUITY): the other side of imported loans' opening balances. */
  openingEquity: (concernCode: string) => `OPENING_EQUITY:${concernCode}`,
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
