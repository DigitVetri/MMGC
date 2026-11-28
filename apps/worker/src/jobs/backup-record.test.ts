import { afterAll, beforeAll, expect, it } from 'vitest';
import { actionItems, and, auditLog, desc, eq, isNull, workerHeartbeats } from '@mmgc/db';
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

it('anchors the latest audit seq and hash in the system.backup row', async () => {
  const [latest] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
  await runAndRecordBackup(t.db, async () => ({ key: 'daily/anchor.dump', bytes: 7, pruned: 0 }));
  const [row] = await t.db.select().from(auditLog).where(eq(auditLog.entityId, 'daily/anchor.dump'));
  expect(row!.action).toBe('system.backup');
  expect(row!.after).toMatchObject({ key: 'daily/anchor.dump', auditAnchor: { seq: latest!.seq.toString(), hash: latest!.hash } });
});

it('a failed backup raises one My-actions item each for IT Admin and MD; the next success closes them', async () => {
  const open = () => t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'security.backupFailed'), isNull(actionItems.doneAt)));
  await expect(runAndRecordBackup(t.db, async () => { throw new Error('postgres://user:secret@db failed'); })).rejects.toThrow();
  await expect(runAndRecordBackup(t.db, async () => { throw new Error('again'); })).rejects.toThrow();
  const items = await open();
  expect(items.map((i) => i.assigneeRole).sort()).toEqual(['IT_ADMIN', 'MD']);
  expect(JSON.stringify(items)).not.toContain('secret');
  await runAndRecordBackup(t.db, async () => ({ key: 'daily/ok.dump', bytes: 1, pruned: 0 }));
  expect(await open()).toHaveLength(0);
  const done = await t.db.select().from(actionItems).where(eq(actionItems.kind, 'security.backupFailed'));
  expect(done.every((i) => i.doneAt !== null)).toBe(true);
});
