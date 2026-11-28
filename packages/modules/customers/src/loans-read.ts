// Owner: T4 (Customer 360). Loans are written only by the importer (T5) in Stage 2.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented } from './not-implemented';
import type { CustomerLoanRow, CustomerOverview, LoanTypeSplitRow } from './types';

/** A customer's loans with balances from deriveLoanBalance(loan_events). loans.view, branch-scoped via the customer. */
export async function listCustomerLoans(_db: DbOrTx, _actor: Actor, _customerId: string): Promise<CustomerLoanRow[]> {
  return notImplemented('T4', 'listCustomerLoans');
}

/** F3 type split: every LOAN_TYPES entry, zero rows included, in GOLD/UNSECURED/BIKE/CAR order. Pure. */
export function loanTypeSplit(_loans: readonly CustomerLoanRow[]): LoanTypeSplitRow[] {
  return notImplemented('T4', 'loanTypeSplit');
}

/** 360 overview card. customers.view. */
export async function getCustomerOverview(_db: DbOrTx, _actor: Actor, _customerId: string): Promise<CustomerOverview> {
  return notImplemented('T4', 'getCustomerOverview');
}
