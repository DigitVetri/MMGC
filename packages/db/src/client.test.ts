import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestDb, type TestDb } from './testing';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('test database', () => {
  it('connects and has pgcrypto', async () => {
    const r = await t.db.execute(sql`SELECT encode(digest('abc', 'sha256'), 'hex') AS h`);
    expect(r.rows[0]).toEqual({ h: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' });
  });
  it('has the forbid_mutation trigger function', async () => {
    const r = await t.db.execute(sql`SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'forbid_mutation'`);
    expect(r.rows[0]).toEqual({ n: 1 });
  });
});
