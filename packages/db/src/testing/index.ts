import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createDb, type Db } from '../client';
import { TEMPLATE_DB, adminUrl, urlFor } from './global-setup';

export interface TestDb {
  db: Db;
  pool: pg.Pool;
  url: string;
  drop(): Promise<void>;
}

async function withAdmin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: adminUrl() });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** A fresh, fully migrated database for one test file. Call drop() in afterAll. */
export async function createTestDb(): Promise<TestDb> {
  const name = `mmgc_t_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  await withAdmin(async (c) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await c.query(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE_DB}`);
        return;
      } catch (e) {
        // 55006 = template busy (another clone in progress); retry briefly.
        if ((e as { code?: string }).code !== '55006' || attempt >= 40) throw e;
        await new Promise((r) => setTimeout(r, Math.min(1000, 100 + attempt * 50) + Math.random() * 100));
      }
    }
  });
  const url = urlFor(name);
  const { db, pool } = createDb(url, { max: 5 });
  let dropping = false;
  // pool.end() resolves once its clients are told to close, not when their sockets have closed. DROP … WITH (FORCE)
  // can then terminate a backend that is still closing (FATAL 57P01), which the pool re-emits as an 'error' event:
  // unhandled, that fails the whole vitest run although every test passed (seen in CI). Only that case is ignored.
  pool.on('error', (e: Error & { code?: string }) => {
    if (dropping && e.code === '57P01') return;
    throw e;
  });
  return {
    db,
    pool,
    url,
    async drop() {
      dropping = true;
      await pool.end();
      await withAdmin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    },
  };
}
