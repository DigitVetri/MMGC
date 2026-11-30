import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { eq, systemJobRuns } from '@mmgc/db';
import { runImportRowPurgeJob } from './import-row-purge';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

it('runs the purge and records the run', async () => {
  expect(await runImportRowPurgeJob(t.db, {} as never)).toEqual({ batches: 0, rows: 0 });
  const runs = await t.db.select().from(systemJobRuns).where(eq(systemJobRuns.job, 'imports.rowPurge'));
  expect(runs.map((r) => [r.ok, r.info])).toEqual([[true, { batches: 0, rows: 0 }]]);
});
