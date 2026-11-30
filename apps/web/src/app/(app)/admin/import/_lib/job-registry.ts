/**
 * In-process registry of import jobs (one per batch at a time). The heavy work runs in a worker thread (see jobs.ts);
 * this file holds only the bookkeeping, so it can be unit-tested with a fake runner.
 * One web process = one registry: a restart forgets running jobs, but nothing half-done is saved (every job is one
 * database transaction), so the person simply starts the step again.
 */
export type ImportJobKind = 'check' | 'commit' | 'dryRun';

export interface ImportJob {
  kind: ImportJobKind;
  batchId: string;
  startedAt: number;
  finishedAt: number | null;
  state: 'running' | 'done' | 'failed';
  /** Plain-English outcome (set when finished). */
  message: string | null;
}

export class JobAlreadyRunningError extends Error {
  constructor() {
    super('This import is already being processed. Wait for it to finish.');
    this.name = 'JobAlreadyRunningError';
  }
}

export interface JobRegistry {
  start(kind: ImportJobKind, batchId: string, run: () => Promise<unknown>, describe: { done: (result: unknown) => string; failed: (e: unknown) => string }): ImportJob;
  get(batchId: string): ImportJob | null;
  /** Resolves when the batch's current job ends (tests). */
  settled(batchId: string): Promise<void>;
}

/** How long a finished job's outcome stays visible on the page. */
export const KEEP_FINISHED_MS = 30 * 60 * 1000;

export function createJobRegistry(now: () => number = Date.now, opts: { keepFinishedMs?: number } = {}): JobRegistry {
  const keep = opts.keepFinishedMs ?? KEEP_FINISHED_MS;
  const jobs = new Map<string, ImportJob>();
  const running = new Map<string, Promise<void>>();
  /** Drops finished jobs older than the keep time (the registry never grows without bound). */
  const evict = () => {
    const t = now();
    for (const [id, j] of jobs) if (j.state !== 'running' && j.finishedAt !== null && t - j.finishedAt > keep) jobs.delete(id);
  };
  return {
    start(kind, batchId, run, describe) {
      evict();
      if (jobs.get(batchId)?.state === 'running') throw new JobAlreadyRunningError();
      const job: ImportJob = { kind, batchId, startedAt: now(), finishedAt: null, state: 'running', message: null };
      jobs.set(batchId, job);
      const p = (async () => {
        try {
          const result = await run();
          Object.assign(job, { state: 'done', finishedAt: now(), message: describe.done(result) });
        } catch (e) {
          Object.assign(job, { state: 'failed', finishedAt: now(), message: describe.failed(e) });
        } finally {
          running.delete(batchId);
        }
      })();
      running.set(batchId, p);
      return { ...job };
    },
    get(batchId) {
      evict();
      const j = jobs.get(batchId);
      return j ? { ...j } : null;
    },
    async settled(batchId) {
      await running.get(batchId);
    },
  };
}

/** Process-wide limit on import worker threads (uploads included). tryAcquire returns a release function, or null when full. */
export function createSlots(max: number): { tryAcquire(): (() => void) | null; inUse(): number } {
  let used = 0;
  return {
    tryAcquire() {
      if (used >= max) return null;
      used++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        used--;
      };
    },
    inUse: () => used,
  };
}
