import { desc, eq, systemJobRuns, type DbOrTx } from '@mmgc/db';
import { toAuditJson } from './audit';

export interface JobRunInput {
  /** e.g. 'audit.verify', 'backup.check' */
  job: string;
  startedAt: Date;
  finishedAt?: Date;
  ok: boolean;
  info?: unknown;
}

export interface JobRunRow {
  id: string;
  job: string;
  startedAt: Date;
  finishedAt: Date | null;
  ok: boolean | null;
  info: unknown;
}

export async function recordJobRun(db: DbOrTx, r: JobRunInput): Promise<{ id: string }> {
  const [row] = await db
    .insert(systemJobRuns)
    .values({ job: r.job, startedAt: r.startedAt, finishedAt: r.finishedAt ?? new Date(), ok: r.ok, info: toAuditJson(r.info) })
    .returning({ id: systemJobRuns.id });
  return row!;
}

export async function latestJobRun(db: DbOrTx, job: string): Promise<JobRunRow | null> {
  const [row] = await db.select().from(systemJobRuns).where(eq(systemJobRuns.job, job)).orderBy(desc(systemJobRuns.startedAt)).limit(1);
  return row ?? null;
}
