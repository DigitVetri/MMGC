// Owner: 3b track A. The 3b document outbox runner (document_jobs): renders each kind through its track's generator, stores it (storeGeneratedPdf with source), marks done; backoff; documents.generationFailed for Accounts after repeated failures.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { Db } from '@mmgc/db';

/** Worker job documents-generate (every minute): generates the pending 3b documents (idempotent per job row). */
export async function runDocumentJobs(_db: Db, _now?: Date): Promise<{ done: number; failed: number }> {
  return notImplemented3b('a', 'runDocumentJobs');
}
