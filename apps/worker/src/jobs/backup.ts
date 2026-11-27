import { spawn } from 'node:child_process';
import { PassThrough, type Readable } from 'node:stream';

export interface BackupStore {
  upload(key: string, body: Readable): Promise<void>;
  list(prefix: string): Promise<{ key: string; lastModified: Date }[]>;
  remove(keys: string[]): Promise<void>;
}

/** Streams pg_dump (custom format) to the store, then prunes old backups. */
export async function runBackup(opts: {
  databaseUrl: string;
  store: BackupStore;
  now?: Date;
  retainDays?: number;
  pgDump?: string;
}): Promise<{ key: string; bytes: number; pruned: number }> {
  const now = opts.now ?? new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const key = `daily/${now.toISOString().slice(0, 10)}/mmgc-${stamp}.dump`;

  // Keep the password out of the process list.
  const url = new URL(opts.databaseUrl);
  const password = decodeURIComponent(url.password);
  url.password = '';
  const child = spawn(opts.pgDump ?? process.env.PG_DUMP_BIN ?? 'pg_dump', ['--format=custom', '--no-owner', '--dbname', url.toString()], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PGPASSWORD: password },
  });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += String(d)));
  let bytes = 0;
  const body = new PassThrough();
  body.on('data', (c: Buffer) => (bytes += c.length));
  child.stdout.pipe(body);
  const exited = new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });

  await opts.store.upload(key, body);
  const code = await exited;
  if (code !== 0) {
    await opts.store.remove([key]).catch(() => undefined);
    throw new Error(`pg_dump failed (exit ${code}): ${stderr.trim().slice(0, 500)}`);
  }

  const cutoff = new Date(now.getTime() - (opts.retainDays ?? 30) * 86_400_000);
  const old = (await opts.store.list('daily/')).filter((o) => o.lastModified < cutoff).map((o) => o.key);
  if (old.length) await opts.store.remove(old);
  return { key, bytes, pruned: old.length };
}
