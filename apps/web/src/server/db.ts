import 'server-only';
import { createDb, type Db } from '@mmgc/db';
import { env } from './env';

const g = globalThis as unknown as { __mmgcDb?: ReturnType<typeof createDb> };

/** One pool per server process (survives dev hot reloads). */
export function getDb(): Db {
  g.__mmgcDb ??= createDb(env('DATABASE_URL'));
  return g.__mmgcDb.db;
}
