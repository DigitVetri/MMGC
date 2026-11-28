import { afterAll, beforeAll, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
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
    async remove(keys) { removed.push(...keys); for (const k of keys) files.delete(k); },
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

function fakeDump(body: string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'fake-dump-'));
  const bin = path.join(dir, 'pg_dump');
  writeFileSync(bin, `#!/bin/sh\n${body}\n`);
  chmodSync(bin, 0o755);
  return { bin, pidFile: path.join(dir, 'pid') };
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('rejects cleanly (no unhandled rejection, nothing stored) when the binary is missing', async () => {
  const unhandled: unknown[] = [];
  const h = (e: unknown) => unhandled.push(e);
  process.on('unhandledRejection', h);
  const { store, files } = memoryStore();
  await expect(runBackup({ databaseUrl: t.url, store, pgDump: '/nonexistent' })).rejects.toThrow(/pg_dump failed/);
  await sleep(100);
  process.off('unhandledRejection', h);
  expect(unhandled).toEqual([]);
  expect(files.size).toBe(0);
});

it('kills the child and rejects when the upload fails mid-stream', async () => {
  const { bin, pidFile } = fakeDump(`echo $$ > ${'$'}{PIDFILE}\nhead -c 100000 /dev/zero\nexec sleep 60`.replace('${PIDFILE}', 'PIDFILE_PLACEHOLDER'));
  // write pid path into the script
  writeFileSync(bin, readFileSync(bin, 'utf8').replace('PIDFILE_PLACEHOLDER', pidFile));
  const { store, files } = memoryStore();
  store.upload = async (_k, body) => {
    for await (const _c of body) throw new Error('S3 exploded');
  };
  await expect(runBackup({ databaseUrl: t.url, store, pgDump: bin })).rejects.toThrow(/S3 exploded/);
  expect(existsSync(pidFile)).toBe(true);
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  // Poll instead of a fixed sleep: the kill is asynchronous and a loaded CI box can be slow to reap.
  await expect.poll(() => alive(pid), { timeout: 5_000, interval: 50 }).toBe(false);
  expect(files.size).toBe(0);
});

it('times out, kills the child and rejects', async () => {
  const { bin, pidFile } = fakeDump('echo $$ > PIDFILE_PLACEHOLDER\nexec sleep 60');
  writeFileSync(bin, readFileSync(bin, 'utf8').replace('PIDFILE_PLACEHOLDER', pidFile));
  const { store, files } = memoryStore();
  await expect(runBackup({ databaseUrl: t.url, store, pgDump: bin, timeoutMs: 400 })).rejects.toThrow(/timed out/);
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  // Poll instead of a fixed sleep: the kill is asynchronous and a loaded CI box can be slow to reap.
  await expect.poll(() => alive(pid), { timeout: 5_000, interval: 50 }).toBe(false);
  expect(files.size).toBe(0);
});

it('treats a 0-byte dump as a failure and removes it', async () => {
  const { bin } = fakeDump('exit 0');
  const { store, files, removed } = memoryStore();
  await expect(runBackup({ databaseUrl: t.url, store, pgDump: bin })).rejects.toThrow(/empty/);
  expect(files.size).toBe(0);
  expect(removed).toHaveLength(1);
});

it('returns success with pruneError when pruning fails after a good dump', async () => {
  const { store, files } = memoryStore();
  store.list = async () => { throw new Error('list boom'); };
  const r = await runBackup({ databaseUrl: t.url, store, now: new Date('2026-11-27T19:30:00Z') });
  expect(files.has(r.key)).toBe(true);
  expect(r.pruned).toBe(0);
  expect(r.pruneError).toBe('list boom');
});
