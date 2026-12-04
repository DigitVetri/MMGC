import type { LoanType } from './org';

/** Double-entry ledger core (Stage 3a spec §2.6). Amounts are bigint paise > 0; the side says debit or credit. */
export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

/**
 * What the account is for (posting rules find accounts by kind + dimensions, through accountCode).
 * FEE_INCOME: processing / other fees · CUSTOMER_PAYABLE: money owed back to a customer (excess paid, auction surplus) ·
 * ROUNDING: rounding differences · GST_PAYABLE: GST collected · STOCK_GOLD: MMGC's own gold (purchases, auctions).
 * Stage 3b: PENAL_RECEIVABLE (penal charged and not yet paid) and FEE_RECEIVABLE (EMI late / bounce / foreclosure
 * charges not yet paid) — receivables, kept apart from interest receivable.
 */
export const ACCOUNT_KINDS = [
  'CASH', 'BANK', 'IPM', 'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'INTEREST_INCOME', 'PENAL_INCOME', 'SUSPENSE', 'OTHER',
  'FEE_INCOME', 'CUSTOMER_PAYABLE', 'ROUNDING', 'GST_PAYABLE', 'STOCK_GOLD',
  'PENAL_RECEIVABLE', 'FEE_RECEIVABLE',
  // Stage 5: money paid to other lenders for a customer, cleared by conversion or repayment (one per concern).
  'TAKEOVER_RECEIVABLE',
  // Stage 6 · F: interest and penal waived (an income-side account with a debit balance — income less waivers).
  'INTEREST_WAIVED',
  // Stage 7 · B: money borrowed on a pledge (per pledge), the interest owed on it, and its cost.
  'PLEDGE_LOAN', 'INTEREST_PAYABLE', 'INTEREST_EXPENSE',
  // Stage 7 · D: an investor's money held (per investment), and TDS deducted and owed to the government.
  'INVESTOR_DEPOSIT', 'TDS_PAYABLE',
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
  PENAL_RECEIVABLE: ['ASSET'], FEE_RECEIVABLE: ['ASSET'], TAKEOVER_RECEIVABLE: ['ASSET'], INTEREST_WAIVED: ['INCOME'],
  PLEDGE_LOAN: ['LIABILITY'], INTEREST_PAYABLE: ['LIABILITY'], INTEREST_EXPENSE: ['EXPENSE'],
  INVESTOR_DEPOSIT: ['LIABILITY'], TDS_PAYABLE: ['LIABILITY'],
};
export const isAllowedAccountType = (kind: AccountKind, type: AccountType): boolean =>
  kind === 'OTHER' || ACCOUNT_KIND_TYPES[kind].includes(type);

export const LEDGER_SIDES = ['DR', 'CR'] as const;
export type LedgerSide = (typeof LEDGER_SIDES)[number];

/**
 * ledger_transactions.kind. REVERSAL must reference the transaction it reverses. OPENING_BALANCE = an imported loan's
 * opening principal / interest receivable against opening equity (postOpeningBalance). 3b/5/7 post the servicing kinds.
 * Stage 3b appends REFUND (customer credit paid back by a payout) and FEE_CHARGE (an EMI late / bounce / foreclosure
 * charge raised as a receivable).
 */
export const LEDGER_TXN_KINDS = [
  'DISBURSAL', 'PAYMENT', 'REVERSAL', 'ADJUSTMENT', 'OPENING_BALANCE',
  'INTEREST_CHARGE', 'PENAL_CHARGE', 'WAIVER', 'TOPUP', 'PART_RELEASE', 'CLOSURE', 'RENEWAL', 'GOLD_PURCHASE',
  'REFUND', 'FEE_CHARGE',
  // Stage 8 · B: bank charges and interest posted from a statement line.
  'BANK_CHARGE', 'BANK_INTEREST',
  // Stage 8 · D: an expense paid; a transfer between MMGC's own money accounts; a manual journal (ADJUSTMENT already exists).
  'EXPENSE', 'TRANSFER', 'JOURNAL',
  // Stage 9 · D: a month's payroll (expense and payables) and the salaries paid from the bank.
  'PAYROLL', 'SALARY_PAYMENT',
  // Stage 9 · F: an advance paid to a staff member; a leaver's final settlement paid.
  'STAFF_ADVANCE', 'FINAL_SETTLEMENT',
  // Stage 5: pay a lender (Dr TAKEOVER_RECEIVABLE), convert (Cr TAKEOVER_RECEIVABLE), funding repaid; TAKEOVER_LOSS reserved.
  'TAKEOVER_PAYOUT', 'TAKEOVER_CONVERSION', 'TAKEOVER_FUNDING_REPAYMENT', 'TAKEOVER_LOSS',
  // Stage 6 · E2: the gold sold in recovery — proceeds in, the loan's buckets out, any surplus to the customer payable.
  'RECOVERY_SALE',
  // Stage 7 · B: pledge money in, the daily interest owed, the release paid.
  'PLEDGE_RECEIPT', 'PLEDGE_INTEREST', 'PLEDGE_RELEASE', 'PLEDGE_INTEREST_PAYMENT', 'PLEDGE_PRINCIPAL_CHANGE',
  // Stage 7 · D: investor money in, cancelled from the start, interest due (per schedule line), paid out, principal repaid.
  'INVESTMENT_RECEIPT', 'INVESTMENT_CANCEL', 'INVESTOR_INTEREST', 'INVESTOR_PAYOUT', 'INVESTMENT_REPAYMENT',
] as const;

/**
 * Stage 3b: the posting kinds that carry one business reference each (source type + id) — DB partial UNIQUE
 * ledger_transactions_one_posting_per_source (a replayed or raced posting of the same payment / top-up / purchase …
 * fails instead of posting twice). INTEREST_CHARGE / PENAL_CHARGE are keyed by the event that recognised them.
 */
export const LEDGER_TXN_KINDS_ONE_PER_SOURCE = [
  'PAYMENT', 'INTEREST_CHARGE', 'PENAL_CHARGE', 'TOPUP', 'PART_RELEASE', 'CLOSURE', 'RENEWAL', 'GOLD_PURCHASE', 'REFUND', 'FEE_CHARGE',
  'TAKEOVER_PAYOUT', 'TAKEOVER_CONVERSION', 'TAKEOVER_FUNDING_REPAYMENT', 'TAKEOVER_LOSS',
  // Stage 6 · F: a waiver posts once (source = its WAIVER request).
  'WAIVER',
  // Stage 6 · E2: a recovery sale posts once (source = its recovery_sales row).
  'RECOVERY_SALE',
  // Stage 7 · B: once per pledge (receipt, release) and per accrual event.
  'PLEDGE_RECEIPT', 'PLEDGE_INTEREST', 'PLEDGE_RELEASE', 'PLEDGE_INTEREST_PAYMENT', 'PLEDGE_PRINCIPAL_CHANGE',
  // Stage 7 · D: once per investment (receipt, cancel) and per schedule line (interest, payout, repayment).
  'INVESTMENT_RECEIPT', 'INVESTMENT_CANCEL', 'INVESTOR_INTEREST', 'INVESTOR_PAYOUT', 'INVESTMENT_REPAYMENT',
] as const satisfies readonly LedgerTxnKind[];
export type LedgerTxnKind = (typeof LEDGER_TXN_KINDS)[number];

/**
 * Stage 3b: the source types of servicing postings (ledger_transactions.source_type). Every 3b posting rule names one:
 * payment (payment and its interest recognition), loan_event (closure, part release, fee charge), request (credit
 * adjustment), gold_purchase, credit_entry, interest_month_end (see interestMonthEndSource), payout (top-up, refund —
 * already refused as a payout).
 */
export const SERVICING_SOURCE_TYPES = ['payment', 'loan_event', 'request', 'gold_purchase', 'credit_entry', 'interest_month_end'] as const;

/**
 * A servicing posting is reversed only through its servicing reversal (re-derives the loan), never from the ledger
 * screen (review I7): every one-per-source servicing kind, and an ADJUSTMENT with a servicing source.
 */
export function isServicingPosting(kind: string, sourceType: string | null): boolean {
  if ((LEDGER_TXN_KINDS_ONE_PER_SOURCE as readonly string[]).includes(kind)) return true;
  return kind === 'ADJUSTMENT' && sourceType !== null && (SERVICING_SOURCE_TYPES as readonly string[]).includes(sourceType);
}

/**
 * The month-end interest recognition's business reference (review m12), so the posting fits the one-posting-per-source
 * index: source { type: 'interest_month_end', id: '<loanId>:<YYYY-MM>' } — one per loan and month.
 */
export const interestMonthEndSource = (loanId: string, month: string): { type: 'interest_month_end'; id: string } => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('Month like 2026-12');
  return { type: 'interest_month_end', id: `${loanId}:${month}` };
};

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
  /** Stage 5: money paid to other lenders for a concern's customers (TAKEOVER_RECEIVABLE:GRC). */
  takeoverReceivable: (concernCode: string) => `TAKEOVER_RECEIVABLE:${concernCode}`,
  rounding: (concernCode: string) => `ROUNDING:${concernCode}`,
  gstPayable: (concernCode: string) => `GST_PAYABLE:${concernCode}`,
  stockGold: (branchCode: string) => `STOCK_GOLD:${branchCode}`,
  /** Stage 3b: penal charged and not yet paid (kind PENAL_RECEIVABLE, ASSET). */
  penalReceivable: (concernCode: string, loanType: LoanType) => `PENAL_RECEIVABLE:${concernCode}:${loanType}`,
  /** Stage 3b: EMI late / bounce / foreclosure charges not yet paid (kind FEE_RECEIVABLE, ASSET). */
  feeReceivable: (concernCode: string, loanType: LoanType) => `FEE_RECEIVABLE:${concernCode}:${loanType}`,
  /** Opening equity (kind OTHER, type EQUITY): the other side of imported loans' opening balances. */
  openingEquity: (concernCode: string) => `OPENING_EQUITY:${concernCode}`,
  /** Stage 6 · F: interest and penal waived (kind INTEREST_WAIVED, INCOME, debit balance). */
  interestWaived: (concernCode: string, loanType: LoanType) => `INTEREST_WAIVED:${concernCode}:${loanType}`,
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
  /** Stage 5: the takeover this posting belongs to (required for TAKEOVER_* kinds and TAKEOVER_RECEIVABLE lines — DB). */
  takeoverId?: string | null;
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
