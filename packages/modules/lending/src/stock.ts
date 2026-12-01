// Owner: 3b track D. Stock (gold bought, for sale).
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { StockRow } from './types-3b';

/** stock.view: lots owned by MMGC (owner STOCK, status FOR_SALE), branch-scoped. */
export async function listStock(_db: DbOrTx, _actor: Actor, _query: { branchId?: string }): Promise<StockRow[]> {
  return notImplemented3b('d', 'listStock');
}
