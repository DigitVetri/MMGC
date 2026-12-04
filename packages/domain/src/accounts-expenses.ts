// Stage 8 · D — expenses, vendors, transfers, adjustments and journals (PDF §13.1: "Adjustments and internal transfers:
// recorded with two-person approval; amounts above a set limit also need the OH"; "Expenses and petty cash: office
// expenses, vendor payments and petty cash with approvals, so profit per concern is complete").
import { z } from 'zod';

const paise = z.string().regex(/^(0|[1-9][0-9]{0,14})$/, 'Enter the amount');

/** expenses.approvals (REQUIRED, 8#3 — lean): who approves an expense by amount; above the OH's limit an MD. */
export const expensesApprovalsSchema = z.object({ accountsHeadUpToPaise: paise, ohUpToPaise: paise }).strict()
  .refine((v) => BigInt(v.accountsHeadUpToPaise) <= BigInt(v.ohUpToPaise), { message: 'The OH\'s limit must be at least the Accounts Head\'s', path: ['ohUpToPaise'] });
export type ExpensesApprovals = z.infer<typeof expensesApprovalsSchema>;
export const EXPENSE_APPROVERS = ['ACCOUNTS_HEAD', 'OH', 'MD'] as const;
export type ExpenseApprover = (typeof EXPENSE_APPROVERS)[number];

/** The approval level an amount needs (limits are "up to and including"). */
export function expenseApprover(amountPaise: bigint, s: ExpensesApprovals): ExpenseApprover {
  if (amountPaise <= BigInt(s.accountsHeadUpToPaise)) return 'ACCOUNTS_HEAD';
  if (amountPaise <= BigInt(s.ohUpToPaise)) return 'OH';
  return 'MD';
}

/** accounts.adjustmentApprovals (REQUIRED, 8#4 — lean): a transfer, adjustment or journal above this also needs the OH. */
export const adjustmentApprovalsSchema = z.object({ ohAbovePaise: paise }).strict();
export type AdjustmentApprovals = z.infer<typeof adjustmentApprovalsSchema>;

export const JOURNAL_KINDS = ['TRANSFER', 'ADJUSTMENT', 'JOURNAL'] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];
/** Accounts kept by their own records (loans, receivables, investors, pledges, stock): never touched by a manual journal (DV 8.139). */
export const CONTROL_ACCOUNT_KINDS = [
  'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'PENAL_RECEIVABLE', 'FEE_RECEIVABLE', 'TAKEOVER_RECEIVABLE', 'CUSTOMER_PAYABLE', 'STOCK_GOLD',
  'PLEDGE_LOAN', 'INTEREST_PAYABLE', 'INVESTOR_DEPOSIT', 'TDS_PAYABLE', 'GST_PAYABLE',
] as const;
/** A transfer moves money between MMGC's own cash, bank and IPM accounts only. */
export const MONEY_ACCOUNT_KINDS = ['CASH', 'BANK', 'IPM'] as const;
