// Owner: 3b track A. Assign a scheme to imported loans (3a money M-1): MD raises IMPORTED_SCHEME_ASSIGN, a second MD confirms (A-12 open); answer 5.1 — the sheet's pending interest includes the import day.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';

export interface ImportedLoanRow {
  loanId: string;
  subHead: string;
  customerCid: string;
  customerName: string;
  asOf: string;
  principalPaise: bigint;
  interestPaise: bigint;
  /** An open IMPORTED_SCHEME_ASSIGN request, if any. */
  pendingRequestId: string | null;
}

/** importedLoans.assignScheme: imported OPEN loans without a scheme yet. */
export async function listImportedLoansWithoutScheme(_db: DbOrTx, _actor: Actor): Promise<ImportedLoanRow[]> {
  return notImplemented3b('a', 'listImportedLoansWithoutScheme');
}

/** importedLoans.assignScheme (MD): raises IMPORTED_SCHEME_ASSIGN (scheme version + opening anchor; no default). */
export async function assignImportedScheme(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ requestId: string; ref: string }> {
  return notImplemented3b('a', 'assignImportedScheme');
}

/** The confirmed (COMPLETED) IMPORTED_SCHEME_ASSIGN `{ requestId }`: loans.scheme_id/version/opening_anchor set, event IMPORTED_SCHEME_ASSIGNED, audited. */
export async function applyImportedScheme(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ loanId: string }> {
  return notImplemented3b('a', 'applyImportedScheme');
}
