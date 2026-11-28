import { boolean, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const workerHeartbeats = pgTable('worker_heartbeats', {
  name: text('name').primaryKey(),
  beatAt: timestamp('beat_at', { withTimezone: true, mode: 'date' }).notNull(),
  info: jsonb('info'),
});

/** Results of scheduled system jobs (nightly audit-chain verify, backup checks …); the admin pages show the latest. */
export const systemJobRuns = pgTable(
  'system_job_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** e.g. 'audit.verify', 'backup.check' */
    job: text('job').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'date' }),
    ok: boolean('ok'),
    /** e.g. { brokenSeq: null, lastSeq: '1234', lastHash: '…' } */
    info: jsonb('info'),
  },
  (t) => [index('system_job_runs_job_idx').on(t.job, t.startedAt)],
);
