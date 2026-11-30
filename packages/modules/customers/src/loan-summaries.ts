// Owner: T2. Loan counts / outstanding for the customers list (one query per page, not per row).
import { and, customers, eq, inArray, loans, type DbOrTx } from '@mmgc/db';
import { assertCan, type Actor } from '@mmgc/platform';
import { customerScope } from './access';
import { deriveLoanBalances } from './loan-balances';

export interface CustomerLoanSummary {
  loans: number;
  openLoans: number;
  /** Total due (principal + interest + penal) over the readable loans — the Customer 360's "Total due" (loan-balances.ts). */
  outstandingPaise: bigint;
  /** Loans whose balance could not be worked out: left out of outstandingPaise, flagged on the list (never a silent ₹0). */
  unreadableLoans: number;
}

/**
 * Loan count and outstanding per customer id (loans.view, branch-scoped: ids outside the scope are left out).
 * Customers without loans are absent from the map (show 0). A loan whose balance cannot be worked out is counted in
 * unreadableLoans and left out of the total.
 */
export async function customerLoanSummaries(db: DbOrTx, actor: Actor, customerIds: readonly string[]): Promise<Map<string, CustomerLoanSummary>> {
  assertCan(actor, 'loans.view');
  const out = new Map<string, CustomerLoanSummary>();
  if (customerIds.length === 0) return out;
  const { branchId } = customerScope(actor, 'loans.view');
  const loanRows = await db
    .select({ id: loans.id, customerId: loans.customerId, status: loans.status })
    .from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId))
    .where(and(inArray(loans.customerId, [...customerIds]), branchId ? eq(customers.branchId, branchId) : undefined));
  const balances = await deriveLoanBalances(db, loanRows.map((l) => l.id));
  for (const l of loanRows) {
    const s = out.get(l.customerId) ?? { loans: 0, openLoans: 0, outstandingPaise: 0n, unreadableLoans: 0 };
    s.loans += 1;
    if (l.status !== 'CLOSED') s.openLoans += 1;
    // Same figure as the Customer 360's "Total due": principal + interest + penal of every readable loan.
    const b = balances.get(l.id)!;
    if (b.unreadable) s.unreadableLoans += 1;
    else s.outstandingPaise += b.balance.totalPaise;
    out.set(l.customerId, s);
  }
  return out;
}
