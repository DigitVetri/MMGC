// One derivation of loan balances for the customers list (T2) and the Customer 360 (T4): deriveLoanBalance over each
// loan's loan_events. A loan whose events cannot be derived (LoanEventError) gets a zero balance and is marked
// unreadable, so one bad loan never takes a page down.
import { asc, inArray, loanEvents, type DbOrTx } from '@mmgc/db';
import { LoanEventError, deriveLoanBalance, type LoanBalance, type LoanEventLike } from '@mmgc/domain';

export interface DerivedLoanBalance {
  balance: LoanBalance;
  unreadable: boolean;
}

/** Balances per loan id (every id gets an entry; a loan without events has a zero balance). Not scope-checked. */
export async function deriveLoanBalances(db: DbOrTx, loanIds: readonly string[]): Promise<Map<string, DerivedLoanBalance>> {
  const out = new Map<string, DerivedLoanBalance>();
  if (loanIds.length === 0) return out;
  const events = await db
    .select({
      loanId: loanEvents.loanId, seq: loanEvents.seq, kind: loanEvents.kind, eventDate: loanEvents.eventDate,
      principalPaise: loanEvents.principalPaise, interestPaise: loanEvents.interestPaise, payload: loanEvents.payload,
    })
    .from(loanEvents)
    .where(inArray(loanEvents.loanId, [...loanIds]))
    .orderBy(asc(loanEvents.loanId), asc(loanEvents.seq));
  const byLoan = new Map<string, LoanEventLike[]>();
  for (const e of events) {
    const list = byLoan.get(e.loanId) ?? [];
    list.push(e);
    byLoan.set(e.loanId, list);
  }
  for (const id of loanIds) {
    try {
      out.set(id, { balance: deriveLoanBalance(byLoan.get(id) ?? []), unreadable: false });
    } catch (e) {
      if (!(e instanceof LoanEventError)) throw e;
      out.set(id, { balance: deriveLoanBalance([]), unreadable: true });
    }
  }
  return out;
}
