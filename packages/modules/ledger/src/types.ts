import type { AccountKind, AccountType, LedgerSide, LedgerTxnKind, LoanType } from '@mmgc/domain';

/** What ensureAccount creates (get-or-create by code). */
export interface AccountSpec {
  /** domain accountCode.* */
  code: string;
  name: string;
  type: AccountType;
  kind: AccountKind;
  concernId?: string | null;
  branchId?: string | null;
  loanType?: LoanType | null;
  bankName?: string | null;
  bankAccountLast4?: string | null;
}

export interface AccountRow {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  kind: AccountKind;
  concernId: string | null;
  branchId: string | null;
  loanType: LoanType | null;
  active: boolean;
}

export interface AccountBalance {
  accountId: string;
  debitPaise: bigint;
  creditPaise: bigint;
  /** Signed by account type: ASSET/EXPENSE = debit − credit; LIABILITY/EQUITY/INCOME = credit − debit. */
  balancePaise: bigint;
}

export interface PostedTransaction {
  transactionId: string;
  txnNo: number;
}

export interface LedgerEntryRow {
  transactionId: string;
  txnNo: number;
  businessDate: string;
  kind: LedgerTxnKind;
  narration: string;
  lineNo: number;
  accountId: string;
  accountCode: string;
  side: LedgerSide;
  amountPaise: bigint;
  loanId: string | null;
  reversesId: string | null;
  postedAt: Date;
}

export interface LedgerEntryQuery {
  accountId?: string;
  loanId?: string;
  /** YYYY-MM-DD inclusive. */
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

/** postDisbursal input: one gold-loan payout. */
export interface DisbursalPostingInput {
  loanId: string;
  subHead: string;
  concernId: string;
  concernCode: string;
  loanType: LoanType;
  branchId: string;
  /** YYYY-MM-DD (IST) */
  businessDate: string;
  amountPaise: bigint;
  /** The payout's source account code (accountCode.cash(branchCode) or accountCode.bank(id)). */
  sourceAccountCode: string;
  payoutId: string;
}

/** postOpeningBalance input: one imported loan's opening principal / interest receivable. */
export interface OpeningBalancePostingInput {
  loanId: string;
  subHead: string;
  concernId: string;
  concernCode: string;
  loanType: LoanType;
  branchId: string;
  /** YYYY-MM-DD — the OPENING_BALANCE event's as-of date. */
  businessDate: string;
  principalPaise: bigint;
  interestPaise: bigint;
  /** loan_events.id of the OPENING_BALANCE event (the posting's source). */
  loanEventId: string;
}
