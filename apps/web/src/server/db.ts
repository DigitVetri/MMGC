import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createDb, type Db } from '@mmgc/db';
import { env } from './env';

const g = globalThis as unknown as { __mmgcDb?: ReturnType<typeof createDb> };

/** Set while the body of an idempotent gatedAction runs: its database work must go through the action's transaction. */
const actionTransaction = new AsyncLocalStorage<true>();

/** Message of the programming error getDb() raises inside an idempotent action body. */
export const GET_DB_IN_ACTION_TX = 'Inside an idempotent action, use the db passed to the action body (its transaction), not getDb().';

/**
 * One pool per server process (survives dev hot reloads).
 * I6: inside the body of an idempotent gatedAction this throws — the body must use the `db` it is given, which is the
 * transaction its idempotency key commits in, so a write made through the pool could never escape it (and be repeated
 * by a retry). Code started from such a body that outlives it (background work) must take its own connection.
 */
export function getDb(): Db {
  if (actionTransaction.getStore()) throw new Error(GET_DB_IN_ACTION_TX);
  g.__mmgcDb ??= createDb(env('DATABASE_URL'));
  return g.__mmgcDb.db;
}

/** Runs an idempotent action body with getDb() switched off (see getDb). */
export function inActionTransaction<T>(fn: () => Promise<T>): Promise<T> {
  return actionTransaction.run(true, fn);
}
