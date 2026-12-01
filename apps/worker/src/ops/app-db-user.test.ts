import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import PgBoss from 'pg-boss';
import { auditLog, createDb, eq } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { dbRoleProblem, recordAudit } from '@mmgc/platform';
import { spawnSync } from 'node:child_process';
import { appendOnlyGuards, ensureAppDbUser } from './app-db-user';

/** Roles are cluster-wide: a unique name per run, dropped at the end. */
const USER = `mmgc_web_t${randomBytes(4).toString('hex')}`;
const PASSWORD = randomBytes(18).toString('hex');
const APPEND_ONLY = ['audit_log', 'settings', 'scheme_versions', 'customer_events', 'loan_events', 'ai_calls'];
/** A real column per table, so the UPDATE probe fails on privilege, not on a missing column. */
const UPDATE_COLUMN: Record<string, string> = {
  audit_log: 'action', settings: 'version', scheme_versions: 'version', customer_events: 'kind', loan_events: 'seq', ai_calls: 'purpose',
};

let t: TestDb;
let owner: pg.Client;

const urlAs = (user: string, password: string) => {
  const u = new URL(t.url);
  u.username = user;
  u.password = password;
  return u.toString();
};

async function asApp<T>(fn: (c: pg.Client) => Promise<T>, password = PASSWORD): Promise<T> {
  const c = new pg.Client({ connectionString: urlAs(USER, password) });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const sqlState = async (c: pg.Client, q: string) => {
  try {
    await c.query(q);
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code;
  }
};

beforeAll(async () => {
  t = await createTestDb();
  owner = new pg.Client({ connectionString: t.url });
  await owner.connect();
});
afterAll(async () => {
  await owner.end();
  await t.drop();
  const admin = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP ROLE IF EXISTS ${USER}`);
  await admin.end();
});

describe('ensureAppDbUser (D10 ops step)', () => {
  it('creates a LOGIN user in mmgc_app that the app can run as', async () => {
    const database = new URL(t.url).pathname.slice(1);
    expect(await ensureAppDbUser(owner, { user: USER, password: PASSWORD, database })).toEqual({ created: true, bossSchema: 'created' });
    const { db, pool } = createDb(urlAs(USER, PASSWORD), { max: 1 });
    try {
      await recordAudit(db, { actorStaffId: null, action: 'test.as_app', entityType: 'x' });
      expect(await db.select().from(auditLog).where(eq(auditLog.action, 'test.as_app'))).toHaveLength(1);
    } finally {
      await pool.end();
    }
    const [boss] = (await owner.query(`SELECT pg_get_userbyid(nspowner) AS o FROM pg_namespace WHERE nspname = 'pgboss'`)).rows;
    expect(boss.o).toBe(USER);
    // A fresh pg-boss install runs as the app user in the schema it owns.
    const boss1 = new PgBoss({ connectionString: urlAs(USER, PASSWORD), schema: 'pgboss' });
    boss1.on('error', () => {});
    await boss1.start();
    try {
      await boss1.createQueue('t6-fresh');
      expect(await boss1.send('t6-fresh', {})).toEqual(expect.any(String));
    } finally {
      await boss1.stop({ graceful: false, wait: true });
    }
  });

  it('the app user cannot alter tables, switch off guards, bypass triggers or rewrite append-only rows', async () => {
    await asApp(async (c) => {
      for (const table of APPEND_ONLY) {
        expect(await sqlState(c, `ALTER TABLE ${table} DISABLE TRIGGER ALL`)).toBe('42501'); // must be owner
        expect(await sqlState(c, `ALTER TABLE ${table} ADD COLUMN sneaky int`)).toBe('42501');
        expect(await sqlState(c, `TRUNCATE ${table}`)).toBe('42501');
        expect(await sqlState(c, `DROP TABLE ${table}`)).toBe('42501');
      }
      // Append-only tables: no UPDATE / DELETE privilege at all (the triggers are the second line, not the only one).
      for (const table of APPEND_ONLY) {
        expect(await sqlState(c, `UPDATE ${table} SET ${UPDATE_COLUMN[table]} = ${UPDATE_COLUMN[table]} WHERE false`), `UPDATE ${table}`).toBe('42501');
        expect(await sqlState(c, `DELETE FROM ${table} WHERE false`), `DELETE ${table}`).toBe('42501');
      }
      expect(await sqlState(c, `SET session_replication_role = replica`)).toBe('42501'); // would skip triggers
      expect(await sqlState(c, `CREATE TABLE public.sneaky (id int)`)).toBe('42501');
      expect(await sqlState(c, `DROP FUNCTION forbid_mutation() CASCADE`)).toBe('42501');
      const [seq] = (await c.query(`SELECT schemaname || '.' || sequencename AS s FROM pg_sequences WHERE schemaname = 'public' LIMIT 1`)).rows;
      expect(await sqlState(c, `SELECT setval('${seq.s}', 1)`)).toBe('42501'); // cannot rewind a sequence
    });
  });

  it('re-running restores the append-only REVOKE if a later grant put UPDATE / DELETE back, and the app still appends', async () => {
    await owner.query(`GRANT UPDATE, DELETE ON audit_log, customer_events TO mmgc_app`);
    expect(await asApp((c) => sqlState(c, `DELETE FROM customer_events WHERE false`))).toBe('ok');
    const database = new URL(t.url).pathname.slice(1);
    await ensureAppDbUser(owner, { user: USER, password: PASSWORD, database });
    expect(await asApp((c) => sqlState(c, `DELETE FROM customer_events WHERE false`))).toBe('42501');
    expect(await asApp((c) => sqlState(c, `UPDATE audit_log SET action = action WHERE false`))).toBe('42501');
    const { db, pool } = createDb(urlAs(USER, PASSWORD), { max: 1 });
    try {
      await recordAudit(db, { actorStaffId: null, action: 'test.after_revoke', entityType: 'x' });
      expect(await db.select().from(auditLog).where(eq(auditLog.action, 'test.after_revoke'))).toHaveLength(1);
    } finally {
      await pool.end();
    }
  });

  it('I4: the append-only list comes from the catalogue: every table guarded by forbid_mutation(), with what it forbids', async () => {
    const guards = await appendOnlyGuards(owner);
    const byTable = new Map(guards.map((g) => [g.table, g.privileges]));
    for (const table of APPEND_ONLY) expect(byTable.get(table), table).toEqual(['UPDATE', 'DELETE', 'TRUNCATE']);
    // Tables that may change rows but must never be emptied lose only TRUNCATE.
    for (const table of ['customers', 'loans', 'documents', 'kyc_secrets', 'gold_rates']) expect(byTable.get(table), table).toEqual(['TRUNCATE']);
    expect(byTable.has('staff')).toBe(false);
  });

  it('I4 (Stage 3a integration): the eight 3a append-only tables and the never-emptied ones are revoked for the app user (42501)', async () => {
    const appendOnly3a: Record<string, string> = {
      request_history: 'seq', approvals: 'round', approval_chain_versions: 'version', document_template_versions: 'version',
      generated_documents: 'kind', ledger_transactions: 'narration', ledger_entries: 'line_no', loan_gold_rates: 'purity',
    };
    const guards = new Map((await appendOnlyGuards(owner)).map((g) => [g.table, g.privileges]));
    for (const table of Object.keys(appendOnly3a)) expect(guards.get(table), table).toEqual(['UPDATE', 'DELETE', 'TRUNCATE']);
    // Rows change but are never deleted or emptied (0016 + 0018's loan-documents outbox).
    for (const table of ['requests', 'payouts', 'gold_lots', 'appraisals', 'ledger_accounts', 'loan_document_jobs']) {
      expect(guards.get(table), table).toEqual(['DELETE', 'TRUNCATE']);
    }
    await ensureAppDbUser(owner, { user: USER, password: PASSWORD, database: new URL(t.url).pathname.slice(1) });
    await asApp(async (c) => {
      for (const [table, col] of Object.entries(appendOnly3a)) {
        expect(await sqlState(c, `UPDATE ${table} SET ${col} = ${col} WHERE false`), `UPDATE ${table}`).toBe('42501');
        expect(await sqlState(c, `DELETE FROM ${table} WHERE false`), `DELETE ${table}`).toBe('42501');
        expect(await sqlState(c, `TRUNCATE ${table}`), `TRUNCATE ${table}`).toBe('42501');
      }
      for (const table of ['requests', 'payouts', 'loan_document_jobs']) {
        expect(await sqlState(c, `DELETE FROM ${table} WHERE false`), `DELETE ${table}`).toBe('42501');
      }
      expect(await sqlState(c, `UPDATE loan_document_jobs SET attempts = attempts WHERE false`)).toBe('ok'); // the worker updates it
    });
  });

  it('I4 (Stage 4): the custody append-only tables and the never-deleted ones are revoked for the app user (42501)', async () => {
    const appendOnly4: Record<string, string> = {
      custody_events: 'seq', gold_lot_changes: 'reason', custody_offline_actions: 'payload', custody_transit_pings: 'kind',
      insurance_checks: 'status', gold_lot_opening_lines: 'line_no', custody_sync_resolutions: 'note',
    };
    const neverDeleted4 = ['custody_locations', 'custody_handovers', 'gold_lot_freezes', 'gold_lot_unfreeze_requests', 'locker_audits', 'locker_audit_items',
      'insurance_policies', 'gold_lot_openings'];
    const guards = new Map((await appendOnlyGuards(owner)).map((g) => [g.table, g.privileges]));
    for (const table of Object.keys(appendOnly4)) expect(guards.get(table), table).toEqual(['UPDATE', 'DELETE', 'TRUNCATE']);
    for (const table of neverDeleted4) expect(guards.get(table), table).toEqual(['DELETE', 'TRUNCATE']);
    await ensureAppDbUser(owner, { user: USER, password: PASSWORD, database: new URL(t.url).pathname.slice(1) });
    await asApp(async (c) => {
      for (const [table, col] of Object.entries(appendOnly4)) {
        expect(await sqlState(c, `UPDATE ${table} SET ${col} = ${col} WHERE false`), `UPDATE ${table}`).toBe('42501');
        expect(await sqlState(c, `DELETE FROM ${table} WHERE false`), `DELETE ${table}`).toBe('42501');
        expect(await sqlState(c, `TRUNCATE ${table}`), `TRUNCATE ${table}`).toBe('42501');
      }
      for (const table of neverDeleted4) {
        expect(await sqlState(c, `DELETE FROM ${table} WHERE false`), `DELETE ${table}`).toBe('42501');
        expect(await sqlState(c, `UPDATE ${table} SET id = id WHERE false`), `UPDATE ${table}`).toBe('ok'); // guarded by triggers
      }
      // The kernel's cache: gold_lots rows change (guarded), never deleted.
      expect(await sqlState(c, `UPDATE gold_lots SET version = version WHERE false`)).toBe('ok');
      expect(await sqlState(c, `DELETE FROM gold_lots WHERE false`)).toBe('42501');
    });
  });

  it('3a ledger runs as the app user: a posting and its reversal (no row lock that needs UPDATE on an append-only table)', async () => {
    await ensureAppDbUser(owner, { user: USER, password: PASSWORD, database: new URL(t.url).pathname.slice(1) });
    const { post, reverse, ensureAccount } = await import('@mmgc/ledger');
    const [b] = (await owner.query(`INSERT INTO branches (code, name) VALUES ('LG', 'Ledger') RETURNING id`)).rows;
    const [s] = (await owner.query(`INSERT INTO staff (name, mobile, pin_hash, branch_id, department) VALUES ('Acc', '9000099901', 'x', $1, 'ACCOUNTS') RETURNING id`, [b.id])).rows;
    const { db: appDb, pool } = createDb(urlAs(USER, PASSWORD), { max: 1 });
    try {
      const actor = { staffId: s.id, roles: ['MD' as const], branchId: b.id, ip: null };
      await ensureAccount(appDb, { code: 'CASH:LG', name: 'Cash', type: 'ASSET', kind: 'CASH', branchId: b.id });
      await ensureAccount(appDb, { code: 'SUSPENSE', name: 'Suspense', type: 'LIABILITY', kind: 'SUSPENSE' });
      const p = await post(appDb, actor, {
        kind: 'ADJUSTMENT', businessDate: '2026-11-30', narration: 'App-user posting', branchId: b.id,
        entries: [{ accountCode: 'CASH:LG', side: 'DR', amountPaise: 100n }, { accountCode: 'SUSPENSE', side: 'CR', amountPaise: 100n }],
      });
      const r = await reverse(appDb, actor, { transactionId: p.transactionId, reason: 'Wrong account', businessDate: '2026-11-30' });
      expect(r.transactionId).toEqual(expect.any(String));
    } finally {
      await pool.end();
    }
  });

  it('I4: a table a later migration makes append-only (as Stage 3a does) is revoked on the next run, without a code change', async () => {
    await owner.query(`CREATE TABLE public.ledger_entries_t (id int, amount bigint)`);
    await owner.query(`CREATE TRIGGER ledger_entries_t_no_change BEFORE UPDATE OR DELETE ON public.ledger_entries_t FOR EACH ROW EXECUTE FUNCTION forbid_mutation()`);
    await owner.query(`CREATE TRIGGER ledger_entries_t_no_truncate BEFORE TRUNCATE ON public.ledger_entries_t FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation()`);
    // The migration's default privileges hand the app full DML on it.
    await owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON public.ledger_entries_t TO mmgc_app`);
    expect(await asApp((c) => sqlState(c, `UPDATE ledger_entries_t SET amount = amount WHERE false`))).toBe('ok');
    const database = new URL(t.url).pathname.slice(1);
    await ensureAppDbUser(owner, { user: USER, password: PASSWORD, database });
    await asApp(async (c) => {
      expect(await sqlState(c, `UPDATE ledger_entries_t SET amount = amount WHERE false`)).toBe('42501');
      expect(await sqlState(c, `DELETE FROM ledger_entries_t WHERE false`)).toBe('42501');
      expect(await sqlState(c, `TRUNCATE ledger_entries_t`)).toBe('42501');
      expect(await sqlState(c, `INSERT INTO ledger_entries_t VALUES (1, 100)`)).toBe('ok');
    });
  });

  it.skipIf(spawnSync('pg_dump', ['--version']).status !== 0)('the nightly pg_dump can run as the app user', () => {
    const u = new URL(urlAs(USER, ''));
    u.password = '';
    const r = spawnSync('pg_dump', ['--format=custom', '--no-owner', '--dbname', u.toString()], {
      env: { ...process.env, PGPASSWORD: PASSWORD }, maxBuffer: 256 * 1024 * 1024,
    });
    expect(r.stderr.toString()).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout.length).toBeGreaterThan(1000);
  });

  it('can be re-run to rotate the password', async () => {
    const database = new URL(t.url).pathname.slice(1);
    const next = randomBytes(18).toString('hex');
    expect(await ensureAppDbUser(owner, { user: USER, password: next, database })).toEqual({ created: false, bossSchema: 'kept' });
    await expect(asApp(async () => 'x', PASSWORD)).rejects.toThrow();
    expect(await asApp(async (c) => (await c.query('SELECT 1 AS one')).rows[0].one, next)).toBe(1);
  });

  it('hands an existing pg-boss install over to the app user, which can then run the queue', async () => {
    const t2 = await createTestDb();
    const owner2 = new pg.Client({ connectionString: t2.url });
    await owner2.connect();
    try {
      const asOwner = new PgBoss({ connectionString: t2.url, schema: 'pgboss' });
      await asOwner.start();
      await asOwner.createQueue('t6-owner');
      await asOwner.stop({ graceful: false, wait: true });
      const next = randomBytes(18).toString('hex');
      const database = new URL(t2.url).pathname.slice(1);
      expect(await ensureAppDbUser(owner2, { user: USER, password: next, database })).toEqual({ created: false, bossSchema: 'transferred' });
      const u = new URL(t2.url);
      u.username = USER;
      u.password = next;
      const asApp2 = new PgBoss({ connectionString: u.toString(), schema: 'pgboss' });
      asApp2.on('error', () => {});
      await asApp2.start();
      try {
        await asApp2.createQueue('t6-app');
        expect(await asApp2.send('t6-app', { n: 1 })).toEqual(expect.any(String));
        expect(await asApp2.send('t6-owner', { n: 2 })).toEqual(expect.any(String));
      } finally {
        await asApp2.stop({ graceful: false, wait: true });
      }
    } finally {
      await owner2.end();
      await t2.drop();
    }
  });

  it('startup check: the app user passes, the owner / a superuser is refused', async () => {
    await ensureAppDbUser(owner, { user: USER, password: PASSWORD, database: new URL(t.url).pathname.slice(1) }); // earlier tests rotated it
    const { db, pool } = createDb(urlAs(USER, PASSWORD), { max: 1 });
    try {
      expect(await dbRoleProblem(db)).toBeNull();
    } finally {
      await pool.end();
    }
    expect(await dbRoleProblem(t.db)).toMatch(/superuser|owns/);
  });

  it('refuses a role that may create databases or belongs to any role besides mmgc_app', async () => {
    const database = new URL(t.url).pathname.slice(1);
    const other = `${USER}_x`;
    await owner.query(`CREATE ROLE ${other} LOGIN CREATEDB`);
    try {
      await expect(ensureAppDbUser(owner, { user: other, password: PASSWORD, database })).rejects.toThrow(/separate/);
      await owner.query(`ALTER ROLE ${other} NOCREATEDB`);
      await owner.query(`GRANT pg_read_all_data TO ${other}`);
      await expect(ensureAppDbUser(owner, { user: other, password: PASSWORD, database })).rejects.toThrow(/pg_read_all_data/);
    } finally {
      await owner.query(`REASSIGN OWNED BY ${other} TO CURRENT_USER`);
      await owner.query(`DROP OWNED BY ${other}`);
      await owner.query(`DROP ROLE ${other}`);
    }
  });

  it('refuses a superuser or table owner, a weak password and a bad name', async () => {
    const database = new URL(t.url).pathname.slice(1);
    const ownerName = new URL(t.url).username;
    await expect(ensureAppDbUser(owner, { user: ownerName, password: PASSWORD, database })).rejects.toThrow(/separate/);
    await expect(ensureAppDbUser(owner, { user: USER, password: 'short', database })).rejects.toThrow(/password/i);
    await expect(ensureAppDbUser(owner, { user: 'bad-name; DROP', password: PASSWORD, database })).rejects.toThrow(/name/i);
  });
});
