import { spawn } from 'node:child_process';
import { Transform, type Readable } from 'node:stream';

export interface BackupStore {
  upload(key: string, body: Readable): Promise<void>;
  list(prefix: string): Promise<{ key: string; lastModified: Date }[]>;
  remove(keys: string[]): Promise<void>;
}

const STDERR_KEEP = 8 * 1024;
const KILL_GRACE_MS = 5_000;

function defaultTimeoutMs(): number {
  const m = Number(process.env.BACKUP_TIMEOUT_MINUTES);
  return (Number.isFinite(m) && m > 0 ? m : 60) * 60_000;
}

/**
 * Streams pg_dump (custom format) to the store, then prunes old backups.
 * Any failure (spawn error, non-zero exit, empty dump, upload error, timeout) kills the child,
 * destroys the stream, removes the partial object and throws.
 */
export async function runBackup(opts: {
  databaseUrl: string;
  store: BackupStore;
  now?: Date;
  retainDays?: number;
  pgDump?: string;
  timeoutMs?: number;
}): Promise<{ key: string; bytes: number; pruned: number; pruneError?: string }> {
  const now = opts.now ?? new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  // The folder date is the UTC date of the run: 01:00 IST is the previous UTC day, i.e. the business day captured.
  const key = `daily/${now.toISOString().slice(0, 10)}/mmgc-${stamp}.dump`;
  const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs();

  // Keep the password out of the process list.
  const url = new URL(opts.databaseUrl);
  const password = decodeURIComponent(url.password);
  url.password = '';
  const child = spawn(opts.pgDump ?? process.env.PG_DUMP_BIN ?? 'pg_dump', ['--format=custom', '--no-owner', '--dbname', url.toString()], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: password ? { ...process.env, PGPASSWORD: password } : process.env,
  });

  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + String(d)).slice(-STDERR_KEEP); });
  child.stderr.on('error', () => undefined);
  child.stdout.on('error', () => undefined);

  let bytes = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) { bytes += chunk.length; cb(null, chunk); },
  });
  counter.on('error', () => undefined);
  child.stdout.pipe(counter);

  let closed = false;
  const closedP = new Promise<number | null>((resolve) => child.on('close', (code) => { closed = true; resolve(code); }));
  let killTimer: NodeJS.Timeout | undefined;
  const killChild = () => {
    if (closed) return;
    child.kill('SIGTERM');
    killTimer = setTimeout(() => { if (!closed) child.kill('SIGKILL'); }, KILL_GRACE_MS);
    killTimer.unref();
    void closedP.then(() => clearTimeout(killTimer));
  };

  let failure: Error | undefined;
  let rejectAbort!: (e: Error) => void;
  const abortP = new Promise<never>((_, reject) => { rejectAbort = reject; });
  abortP.catch(() => undefined);
  const fail = (e: Error) => {
    if (failure) return;
    failure = e;
    rejectAbort(e);
    killChild();
    child.stdout.destroy();
    counter.destroy();
  };
  child.on('error', (e) => fail(new Error(`pg_dump failed to start: ${e.message}`)));
  const timer = setTimeout(() => fail(new Error(`pg_dump failed: timed out after ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);

  try {
    const uploadP = opts.store.upload(key, counter).catch((e) => {
      throw new Error(`backup upload failed: ${e instanceof Error ? e.message : String(e)}`);
    });
    await Promise.race([uploadP, abortP]);
    const code = await Promise.race([closedP, abortP]);
    if (code !== 0) throw new Error(`pg_dump failed (exit ${code}): ${stderr.trim()}`);
    if (bytes === 0) throw new Error('pg_dump failed: produced an empty dump');
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    fail(err);
    try {
      await opts.store.remove([key]);
    } catch (re) {
      console.error(`[backup] could not remove partial object ${key}:`, re);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  // The dump is safely stored; a prune failure must not turn this into a failed backup (no retry / re-dump).
  try {
    const cutoff = new Date(now.getTime() - (opts.retainDays ?? 30) * 86_400_000);
    const old = (await opts.store.list('daily/')).filter((o) => o.lastModified < cutoff).map((o) => o.key);
    if (old.length) await opts.store.remove(old);
    return { key, bytes, pruned: old.length };
  } catch (e) {
    const pruneError = e instanceof Error ? e.message : String(e);
    console.error('[backup] prune failed after successful backup:', e);
    return { key, bytes, pruned: 0, pruneError };
  }
}
