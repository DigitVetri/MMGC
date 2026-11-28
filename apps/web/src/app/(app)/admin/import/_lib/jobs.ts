import 'server-only';
import { Worker } from 'node:worker_threads';
import { DomainError, ValidationError } from '@mmgc/platform';
import { createJobRegistry, type JobRegistry } from './job-registry';
import type { WorkerJob, WorkerReply } from './import-worker';

/** A worker-side failure that was not a DomainError: logged by name/code only, shown as a generic message. */
export class ImportWorkerError extends Error {
  constructor(readonly workerName: string, readonly code: string | null) {
    super('import worker failed');
    this.name = 'ImportWorkerError';
  }
}

/** Heap cap for one job (a 20 MB workbook with 200k rows fits well inside it). */
const WORKER_LIMITS = { maxOldGenerationSizeMb: 1536, maxYoungGenerationSizeMb: 64 };

/** Runs one import step in a worker thread and resolves with its result (DomainErrors are rebuilt for the caller). */
export function runInWorker<T>(job: WorkerJob): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const w = new Worker(new URL('./import-worker.ts', import.meta.url), { workerData: job, resourceLimits: WORKER_LIMITS });
    let replied = false;
    w.once('message', (m: WorkerReply) => {
      replied = true;
      if (m.ok) return resolve(m.data as T);
      const e = m.error;
      if (e.message !== null) {
        reject(e.name === 'ValidationError' ? new ValidationError(e.message, e.fieldErrors ?? {}) : new DomainError(e.code ?? 'IMPORT', e.message));
      } else reject(new ImportWorkerError(e.name, e.code));
    });
    w.once('error', (err) => {
      if (!replied) reject(new ImportWorkerError(err.name, (err as { code?: string }).code ?? null));
    });
    w.once('exit', (code) => {
      if (!replied) reject(new ImportWorkerError('WorkerExit', String(code)));
    });
  });
}

const g = globalThis as unknown as { __mmgcImportJobs?: JobRegistry };
/** One registry per server process (survives dev hot reloads). */
export function importJobs(): JobRegistry {
  g.__mmgcImportJobs ??= createJobRegistry();
  return g.__mmgcImportJobs;
}

/** Plain-English outcome for a failed job; unexpected failures are logged by name/code only. */
export function jobFailureMessage(e: unknown, generic: string): string {
  if (e instanceof DomainError) return e.message;
  const ref = Math.random().toString(16).slice(2, 10).toUpperCase();
  console.error('[import] job failed', { name: (e as Error)?.name ?? typeof e, code: (e as ImportWorkerError)?.code ?? null, ref });
  return `${generic} (${ref})`;
}
