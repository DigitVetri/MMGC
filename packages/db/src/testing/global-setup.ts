import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { MIGRATIONS_DIR, migrateDatabase } from '../migrate';

/** Override per worktree when several agents run tests at once. */
export const TEMPLATE_DB = process.env.MMGC_TEST_TEMPLATE_DB ?? 'mmgc_test_template';
const LOCK_KEY = 727360002;

export function adminUrl(): string {
  return process.env.DATABASE_ADMIN_URL ?? 'postgres://mmgc:mmgc@localhost:55432/postgres';
}

export function urlFor(database: string): string {
  const u = new URL(adminUrl());
  u.pathname = `/${database}`;
  return u.toString();
}

function migrationsFingerprint(): string {
  const hash = createHash('sha256');
  const files = (readdirSync(MIGRATIONS_DIR, { recursive: true }) as string[])
    .filter((f) => statSync(path.join(MIGRATIONS_DIR, f)).isFile())
    .sort();
  for (const f of files) hash.update(f).update(readFileSync(path.join(MIGRATIONS_DIR, f)));
  return hash.digest('hex');
}

/** Builds a migrated template database once; test files clone it. */
export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  try {
    await admin.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    const fp = migrationsFingerprint();
    const existing = await admin.query<{ c: string | null }>(
      `SELECT shobj_description(oid, 'pg_database') AS c FROM pg_database WHERE datname = $1`,
      [TEMPLATE_DB],
    );
    if (existing.rows[0]?.c === fp) return;
    await admin.query(`DROP DATABASE IF EXISTS ${TEMPLATE_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEMPLATE_DB}`);
    await migrateDatabase(urlFor(TEMPLATE_DB));
    await admin.query(`COMMENT ON DATABASE ${TEMPLATE_DB} IS '${fp}'`);
  } finally {
    await admin.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    await admin.end();
  }
}
