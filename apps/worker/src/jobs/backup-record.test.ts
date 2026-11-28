import { afterAll, beforeAll, expect, it } from 'vitest';
import { auditLog, eq, workerHeartbeats } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { runAndRecordBackup } from './backup-record';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

it('records audit row and backup heartbeat on success (even with pruneError)', async () => {
  const r = await runAndRecordBackup(t.db, async () => ({ key: 'daily/x.dump', bytes: 42, pruned: 0, pruneError: 'nope' }));
  expect(r.key).toBe('daily/x.dump');
  const [hb] = await t.db.select().from(workerHeartbeats).where(eq(workerHeartbeats.name, 'backup'));
  expect(hb!.info).toEqual({ key: 'daily/x.dump', bytes: 42 });
  const rows = await t.db.select().from(auditLog).where(eq(auditLog.action, 'system.backup'));
  expect(rows).toHaveLength(1);
});

it('records system.backup_failed and rethrows, leaving the heartbeat untouched', async () => {
  const [before] = await t.db.select().from(workerHeartbeats).where(eq(workerHeartbeats.name, 'backup'));
  await expect(runAndRecordBackup(t.db, async () => { throw new Error('dump broke'); })).rejects.toThrow('dump broke');
  const rows = await t.db.select().from(auditLog).where(eq(auditLog.action, 'system.backup_failed'));
  expect(rows).toHaveLength(1);
  const [after] = await t.db.select().from(workerHeartbeats).where(eq(workerHeartbeats.name, 'backup'));
  expect(after!.beatAt).toEqual(before!.beatAt);
});
