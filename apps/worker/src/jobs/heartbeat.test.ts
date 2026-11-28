import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { workerHeartbeats } from '@mmgc/db';
import { beat } from './heartbeat';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

it('upserts one row per worker name', async () => {
  await beat(t.db);
  await beat(t.db);
  const rows = await t.db.select().from(workerHeartbeats);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.name).toBe('worker');
  expect(Date.now() - rows[0]!.beatAt.getTime()).toBeLessThan(10_000);
});
