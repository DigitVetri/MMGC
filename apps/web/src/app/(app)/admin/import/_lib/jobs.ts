import 'server-only';
import { Worker } from 'node:worker_threads';
import { DomainError, ValidationError } from '@mmgc/platform';
import { createJobRegistry, createSlots, type JobRegistry } from './job-registry';
import type { WorkerJob, WorkerReply } from './import-worker';

/** A worker-side failure that was not a DomainError: logged by name/code only, shown as a generic message. */
export class ImportWorkerError extends Error {
  constructor(readonly workerName: string, readonly code: string | null) {
    super('import worker failed');
    this.name = 'ImportWorkerError';
  }
}

/** Heap cap per worker (the reader's own limits keep a 20 MB workbook well inside it). */
const WORKER_LIMITS = { maxOldGenerationSizeMb: 768, maxYoungGenerationSizeMb: 48 };
/** At most this many import workers at once, uploads included (IMPORT_MAX_WORKERS, default 2). */
const MAX_WORKERS = Math.min(4, Math.max(1, Number.parseInt(process.env.IMPORT_MAX_WORKERS ?? '2', 10) || 2));
/** A worker running longer than this is terminated (IMPORT_JOB_TIMEOUT_MINUTES, default 15); its transaction rolls back. */
const TIMEOUT_MS = Math.max(1, Number.parseInt(process.env.IMPORT_JOB_TIMEOUT_MINUTES ?? '15', 10) || 15) * 60_000;

const gs = globalThis as unknown as { __mmgcImportSlots?: ReturnType<typeof createSlots> };
const slots = () => (gs.__mmgcImportSlots ??= createSlots(MAX_WORKERS));

/**
 * Runs one import step in a worker thread and resolves with its result (DomainErrors are rebuilt for the caller).
 * Refuses with "busy" when all worker slots are taken; terminates the worker after the wall-clock timeout.
 */
export function runInWorker<T>(job: WorkerJob): Promise<T> {
  const release = slots().tryAcquire();
  if (!release) return Promise.reject(new DomainError('BUSY', 'The importer is busy with other files right now. Try again in a minute.'));
  return new Promise<T>((resolve, reject) => {
    // The bundler turns this into a worker chunk (.next/server/chunks/…) and also drops a copy of the source into the
    // public .next/static/media; `pnpm build` deletes that copy (scripts/strip-public-server-sources.mjs, minor 5).
    const w = new Worker(new URL('./import-worker.ts', import.meta.url), { workerData: job, resourceLimits: WORKER_LIMITS });
    let replied = false;
    const timer = setTimeout(() => {
      if (replied) return;
      replied = true;
      void w.terminate();
      reject(new DomainError('TIMEOUT', 'This step took too long and was stopped; nothing was saved. Split the file into smaller ones and try again.'));
    }, TIMEOUT_MS);
    w.once('exit', () => { clearTimeout(timer); release(); });
    w.once('message', (m: WorkerReply) => {
      if (replied) return;
      replied = true;
      if (m.ok) return resolve(m.data as T);
      const e = m.error;
      if (e.message !== null) {
        reject(e.name === 'ValidationError' ? new ValidationError(e.message, e.fieldErrors ?? {}) : new DomainError(e.code ?? 'IMPORT', e.message));
      } else reject(new ImportWorkerError(e.name, e.code));
    });
    w.once('error', (err) => {
      if (replied) return;
      replied = true;
      reject(new ImportWorkerError(err.name, (err as { code?: string }).code ?? null));
    });
    w.once('exit', (code) => {
      if (replied) return;
      replied = true;
      reject(new ImportWorkerError('WorkerExit', String(code)));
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
