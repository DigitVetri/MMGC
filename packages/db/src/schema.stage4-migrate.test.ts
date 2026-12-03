// Stage 4 contracts: a database that already holds Stage 3a gold lots migrates through 0020 + 0021 — every lot gets
// its branch COUNTER, the appraiser of record as holder (Q6) and a backfilled INTAKE event, and the guards then hold.
// (A fresh database migrating from zero is the test template itself: global-setup.ts.)
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { MIGRATIONS_DIR, migrateDatabase } from './migrate';
import { adminUrl, urlFor } from './testing/global-setup';

const DB = `mmgc_t_s4mig_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
let dir: string;
let c: pg.Client;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${DB}`);
  await admin.end();
  // The migrations as they were before Stage 4 (journal cut after 0019).
  dir = mkdtempSync(path.join(tmpdir(), 'mmgc-s4mig-'));
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  for (const f of ['0020_stage4_custody.sql', '0021_stage4_guards.sql']) rmSync(path.join(dir, f));
  const journalPath = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((e) => e.idx <= 19);
  writeFileSync(journalPath, JSON.stringify(journal));
  const { createDb } = await import('./client');
  const { migrate } = await import('drizzle-orm/node-postgres/migrator');
  const { db, pool } = createDb(urlFor(DB), { max: 1 });
  try {
    await migrate(db, { migrationsFolder: dir });
  } finally {
    await pool.end();
  }
  c = new pg.Client({ connectionString: urlFor(DB) });
  await c.connect();
});
afterAll(async () => {
  await c?.end();
  rmSync(dir, { recursive: true, force: true });
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await admin.end();
});

describe('a database with Stage 3a lots migrates to Stage 4', () => {
  it('backfills a COUNTER per branch and an INTAKE per lot, held by the appraiser of record; then the guards hold', async () => {
    const one = async <T = Record<string, string>>(q: string, p: unknown[] = []) => (await c.query(q, p)).rows[0] as T;
    const b = await one(`INSERT INTO branches (code, name) VALUES ('HO', 'Head Office') RETURNING id`);
    const appraiser = await one(`INSERT INTO staff (name, mobile, pin_hash, branch_id, department) VALUES ('Anand', '9000000401', 'x', $1, 'APPRAISAL') RETURNING id`, [b.id]);
    const cust = await one(`INSERT INTO customers (cid, branch_id, full_name, name_normalised) VALUES ('CID0001', $1, 'Kumar', 'kumar') RETURNING id`, [b.id]);
    const a = await one(`INSERT INTO appraisals (customer_id, branch_id, appraiser_staff_id) VALUES ($1, $2, $3) RETURNING id`, [cust.id, b.id, appraiser.id]);
    await c.query(`INSERT INTO jewels (appraisal_id, line_no, description, category, gross_mg, stone_mg, net_mg, tested_purity_ppt, purity_ppt, test_method, created_by, photo_keys)
                   VALUES ($1, 1, 'Chain', 'CHAIN', 10250, 250, 10000, 916, 916, 'XRF', $2, ARRAY['vault/appraisals/a/jewels/j/1.jpg'])`, [a.id, appraiser.id]);
    await c.query(`UPDATE appraisals SET status = 'COMPLETED', completed_at = now(), rate_date = '2026-11-28', valuation = '{}', eligibility = '{}', total_net_mg = 10000, metal_value_paise = 1 WHERE id = $1`, [a.id]);
    await c.query(`UPDATE appraisals SET status = 'USED' WHERE id = $1`, [a.id]);
    const lot = await one(`INSERT INTO gold_lots (lot_no, owner_kind, customer_id, branch_id, reference_gross_mg, reference_net_mg) VALUES ('LOT000001', 'LOAN', $1, $2, 10250, 10000) RETURNING id`, [cust.id, b.id]);
    await c.query(`UPDATE jewels SET gold_lot_id = $1 WHERE appraisal_id = $2`, [lot.id, a.id]);

    await migrateDatabase(urlFor(DB));

    const counter = await one(`SELECT id FROM custody_locations WHERE branch_id = $1 AND kind = 'COUNTER'`, [b.id]);
    expect(counter).toBeTruthy();
    expect(await one(`SELECT location::text, location_id, holder_staff_id, last_event_seq FROM gold_lots WHERE id = $1`, [lot.id]))
      .toEqual({ location: 'COUNTER', location_id: counter.id, holder_staff_id: appraiser.id, last_event_seq: 1 });
    const e = await one<Record<string, unknown>>(`SELECT seq, kind::text, weight_source::text, to_location_id, to_staff_id, weighed_gross_mg, photo_keys FROM custody_events WHERE lot_id = $1`, [lot.id]);
    expect(e).toEqual({ seq: 1, kind: 'INTAKE', weight_source: 'APPRAISAL', to_location_id: counter.id, to_staff_id: appraiser.id, weighed_gross_mg: 10250,
      photo_keys: ['vault/appraisals/a/jewels/j/1.jpg'] });
    // The guards are live on the migrated data: the lot cannot be moved by hand.
    await expect(c.query(`UPDATE gold_lots SET holder_staff_id = NULL WHERE id = $1`, [lot.id])).rejects.toMatchObject({ code: 'P0001' });
    const b2 = await one(`INSERT INTO branches (code, name) VALUES ('B2', 'Tiruppur') RETURNING id`);
    expect(await one(`SELECT count(*)::int AS n FROM custody_locations WHERE branch_id = $1 AND kind = 'COUNTER'`, [b2.id])).toEqual({ n: 1 });
  });
});
