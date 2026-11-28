// Owner: T2. Loan counts / outstanding for the customers list (one query per page, not per row).
import { and, asc, customers, eq, inArray, loanEvents, loans, type DbOrTx } from '@mmgc/db';
import { LoanEventError, deriveLoanBalance, type LoanEventLike } from '@mmgc/domain';
import { assertCan, type Actor } from '@mmgc/platform';
import { customerScope } from './access';

export interface CustomerLoanSummary {
  loans: number;
  openLoans: number;
  /** Sum of deriveLoanBalance(events).totalPaise over the customer's loans that are not CLOSED. */
  outstandingPaise: bigint;
}

/**
 * Loan count and outstanding per customer id (loans.view, branch-scoped: ids outside the scope are left out).
 * Customers without loans are absent from the map (show 0). A loan whose events cannot be derived yet counts as 0.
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
  if (loanRows.length === 0) return out;
  const events = await db
    .select({
      loanId: loanEvents.loanId, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate,
      principalPaise: loanEvents.principalPaise, interestPaise: loanEvents.interestPaise, payload: loanEvents.payload,
    })
    .from(loanEvents)
    .where(inArray(loanEvents.loanId, loanRows.map((l) => l.id)))
    .orderBy(asc(loanEvents.loanId), asc(loanEvents.seq));
  const byLoan = new Map<string, LoanEventLike[]>();
  for (const e of events) {
    const list = byLoan.get(e.loanId) ?? [];
    list.push(e);
    byLoan.set(e.loanId, list);
  }
  for (const l of loanRows) {
    const s = out.get(l.customerId) ?? { loans: 0, openLoans: 0, outstandingPaise: 0n };
    s.loans += 1;
    if (l.status !== 'CLOSED') {
      s.openLoans += 1;
      try {
        s.outstandingPaise += deriveLoanBalance(byLoan.get(l.id) ?? []).totalPaise;
      } catch (e) {
        if (!(e instanceof LoanEventError)) throw e;
      }
    }
    out.set(l.customerId, s);
  }
  return out;
}
