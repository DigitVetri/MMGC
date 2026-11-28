// Owner: 3a track F (loan page). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented3a } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { LoanDetail, LoanListRow } from './types-3a';

/** loans.view, branch-scoped through the customer; balance from accrue() as of today. */
export async function getLoanDetail(_db: DbOrTx, _actor: Actor, _loanId: string): Promise<LoanDetail> {
  return notImplemented3a('F', 'getLoanDetail');
}

/** loans.view; server-paged (sort by loanDate/subHead), branch-scoped. Search text comes from a POST body. */
export async function listLoans(
  _db: DbOrTx,
  _actor: Actor,
  _query: { q?: string; status?: 'OPEN' | 'REVIEW' | 'CLOSED'; page?: number; pageSize?: number; sort?: { id: 'loanDate' | 'subHead'; desc: boolean } },
): Promise<{ rows: LoanListRow[]; total: number; page: number; pageSize: number }> {
  return notImplemented3a('F', 'listLoans');
}
