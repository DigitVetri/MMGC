import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Readable } from 'node:stream';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { runBackup, type BackupStore } from './backup';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

function memoryStore(existing: { key: string; lastModified: Date }[] = []) {
  const files = new Map<string, Buffer>();
  const removed: string[] = [];
  const store: BackupStore = {
    async upload(key: string, body: Readable) {
      const chunks: Buffer[] = [];
      for await (const c of body) chunks.push(Buffer.from(c));
      files.set(key, Buffer.concat(chunks));
    },
    async list() { return existing; },
    async remove(keys) { removed.push(...keys); },
  };
  return { store, files, removed };
}

it('streams a custom-format pg_dump and prunes backups older than 30 days', async () => {
  const now = new Date('2026-11-27T19:30:00Z');
  const { store, files, removed } = memoryStore([
    { key: 'daily/2026-10-01/old.dump', lastModified: new Date('2026-10-01T00:00:00Z') },
    { key: 'daily/2026-11-20/recent.dump', lastModified: new Date('2026-11-20T00:00:00Z') },
  ]);
  const r = await runBackup({ databaseUrl: t.url, store, now, retainDays: 30 });
  expect(r.key).toMatch(/^daily\/2026-11-27\/mmgc-2026-11-27T19-30-00-000Z\.dump$/);
  const dump = files.get(r.key)!;
  expect(dump.subarray(0, 5).toString()).toBe('PGDMP');
  expect(r.bytes).toBe(dump.length);
  expect(removed).toEqual(['daily/2026-10-01/old.dump']);
  expect(r.pruned).toBe(1);
});

it('fails loudly and removes the partial file when pg_dump fails', async () => {
  const { store, files, removed } = memoryStore();
  const bad = t.url.replace(/\/[^/]+$/, '/does_not_exist');
  await expect(runBackup({ databaseUrl: bad, store })).rejects.toThrow(/pg_dump failed/);
  expect([...files.keys()].every((k) => removed.includes(k))).toBe(true);
});
