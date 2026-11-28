/**
 * Worker-thread entry for the heavy import steps (reading the workbook, every-row checks, the commit, the dry run),
 * so the web server's event loop stays free while they run. Own database pool and S3 client; the result (or a
 * plain-English error) is posted back. Started by jobs.ts only.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { createDb } from '@mmgc/db';
import { commitImport, createImportBatch, dryRunImport, runImportChecks } from '@mmgc/imports';
import { DomainError, ValidationError, s3FromEnv, type Actor } from '@mmgc/platform';

export type WorkerJob =
  | { kind: 'upload'; actor: Actor; file: { bytes: Uint8Array; name: string; mime: string } }
  | { kind: 'check' | 'commit' | 'dryRun'; actor: Actor; batchId: string };

export type WorkerReply =
  | { ok: true; data: unknown }
  | { ok: false; error: { name: string; code: string | null; message: string | null; fieldErrors?: Record<string, string> } };

async function main(job: WorkerJob): Promise<unknown> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const { db, pool } = createDb(url, { max: 3 });
  try {
    const s3 = s3FromEnv();
    switch (job.kind) {
      case 'upload': return await createImportBatch(db, s3, job.actor, job.file);
      case 'check': {
        const r = await runImportChecks(db, s3, job.actor, job.batchId);
        return { unresolvedBlockers: r.unresolvedBlockers, issueCounts: r.issueCounts };
      }
      case 'commit': return await commitImport(db, job.actor, job.batchId);
      case 'dryRun': return await dryRunImport(db, job.actor, job.batchId);
    }
  } finally {
    await pool.end();
  }
}

main(workerData as WorkerJob).then(
  (data) => parentPort!.postMessage({ ok: true, data } satisfies WorkerReply),
  (e: unknown) => {
    // Only DomainError messages are plain English for people; anything else travels as name/code only (D2).
    const err = e as { name?: string; code?: unknown };
    parentPort!.postMessage({
      ok: false,
      error: {
        name: typeof err?.name === 'string' ? err.name : 'Error',
        code: typeof err?.code === 'string' ? err.code : null,
        message: e instanceof DomainError ? e.message : null,
        ...(e instanceof ValidationError ? { fieldErrors: e.fieldErrors } : {}),
      },
    } satisfies WorkerReply);
  },
);
