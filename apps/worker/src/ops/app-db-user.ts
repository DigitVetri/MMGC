import type pg from 'pg';
import PgBoss from 'pg-boss';

/** NOLOGIN group role created by migration 0013 with DML on every table, sequence and function (never owner). */
export const APP_ROLE = 'mmgc_app';
export const BOSS_SCHEMA = 'pgboss';

export type GuardedPrivilege = 'UPDATE' | 'DELETE' | 'TRUNCATE';

/**
 * I4: the append-only guards, read from the catalogue at run time (never a hand-kept list): every public table with a
 * trigger that calls forbid_mutation(), and which of UPDATE / DELETE / TRUNCATE those triggers forbid. The app user
 * then holds none of those privileges either, so the triggers are a second line rather than the only one — including
 * on tables a later migration makes append-only (Stage 3a's ledger, approvals, …). kyc_secrets keeps UPDATE (superseding
 * a value sets superseded_at, guarded by its own trigger) and loses only TRUNCATE.
 */
export async function appendOnlyGuards(client: pg.ClientBase): Promise<{ table: string; privileges: GuardedPrivilege[] }[]> {
  const r = await client.query<{ table: string; upd: boolean; del: boolean; trunc: boolean }>(
    `SELECT c.relname AS table,
            bool_or((t.tgtype::int & 16) <> 0) AS upd,
            bool_or((t.tgtype::int & 8) <> 0) AS del,
            bool_or((t.tgtype::int & 32) <> 0) AS trunc
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE n.nspname = 'public' AND p.proname = 'forbid_mutation' AND NOT t.tgisinternal
      GROUP BY c.relname
      ORDER BY c.relname`,
  );
  return r.rows.map((row) => ({
    table: row.table,
    privileges: ([['UPDATE', row.upd], ['DELETE', row.del], ['TRUNCATE', row.trunc]] as const).filter(([, on]) => on).map(([p]) => p),
  }));
}

export interface AppDbUserOptions {
  /** LOGIN user the web app and worker connect as (DATABASE_URL). e.g. mmgc_web */
  user: string;
  /** URL-safe (letters, digits, - and _), at least 16 characters: it goes into DATABASE_URL as is. */
  password: string;
  /** Database to grant CONNECT on. */
  database: string;
}

export interface AppDbUserResult {
  created: boolean;
  /** pg-boss keeps its job tables in its own schema, which it must own (it adds partitions at runtime). */
  bossSchema: 'created' | 'transferred' | 'kept';
}

const NAME_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const PASSWORD_RE = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * D10 ops step, run with the owner (migration) connection after migrations: creates or updates the LOGIN user the app
 * runs as and makes it a member of mmgc_app. Being neither superuser nor owner, it cannot ALTER/DROP/TRUNCATE tables,
 * DISABLE TRIGGER or set session_replication_role, so the append-only guards hold even if the app is compromised;
 * it holds none of the privileges the forbid_mutation() triggers forbid (appendOnlyGuards, read from the catalogue).
 * It also owns the pg-boss schema (job queue only; no guarded data). Idempotent; re-run to rotate the password.
 */
export async function ensureAppDbUser(client: pg.ClientBase, o: AppDbUserOptions): Promise<AppDbUserResult> {
  if (!NAME_RE.test(o.user)) throw new Error('The app user name must be lower-case letters, digits or _ (e.g. mmgc_web).');
  if (!PASSWORD_RE.test(o.password)) {
    throw new Error('The app user password must be at least 16 letters, digits, - or _ (e.g. openssl rand -hex 24).');
  }
  if (!NAME_RE.test(o.database)) throw new Error('The database name must be lower-case letters, digits or _.');
  const user = client.escapeIdentifier(o.user);
  const pass = client.escapeLiteral(o.password);

  await client.query('BEGIN');
  try {
    const group = await client.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [APP_ROLE]);
    if (group.rowCount === 0) throw new Error(`Role ${APP_ROLE} is missing: run the migrations (as the owner) first.`);

    const existing = await client.query<{
      rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolbypassrls: boolean; owns: boolean; other_roles: string[];
    }>(
      `SELECT r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls,
              ARRAY(SELECT g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
                    WHERE m.member = r.oid AND g.rolname <> '${APP_ROLE}' ORDER BY 1)::text[] AS other_roles,
              EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                      WHERE n.nspname = 'public' AND c.relowner = r.oid) AS owns
         FROM pg_roles r WHERE r.rolname = $1`,
      [o.user],
    );
    const row = existing.rows[0];
    if (row && (row.rolsuper || row.rolcreaterole || row.rolcreatedb || row.rolbypassrls || row.owns)) {
      throw new Error(`${o.user} is a superuser, may create roles or databases, or owns tables: the app must use a separate, non-owner user.`);
    }
    if (row && row.other_roles.length) {
      throw new Error(`${o.user} also belongs to ${row.other_roles.join(', ')}: the app user may belong to ${APP_ROLE} only.`);
    }
    if (row) {
      await client.query(`ALTER ROLE ${user} WITH LOGIN PASSWORD ${pass}`);
    } else {
      await client.query(`CREATE ROLE ${user} WITH LOGIN PASSWORD ${pass} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT`);
    }
    await client.query(`GRANT ${client.escapeIdentifier(APP_ROLE)} TO ${user}`);
    await client.query(`GRANT CONNECT ON DATABASE ${client.escapeIdentifier(o.database)} TO ${user}`);
    // Re-applied on every run (idempotent), so a later migration that re-grants DML on ALL TABLES cannot undo it.
    for (const g of await appendOnlyGuards(client)) {
      await client.query(`REVOKE ${g.privileges.join(', ')} ON public.${client.escapeIdentifier(g.table)} FROM ${client.escapeIdentifier(APP_ROLE)}, ${user}, PUBLIC`);
    }
    // Nightly pg_dump runs as this user too: it must be able to read the migrations journal.
    const drizzle = await client.query(`SELECT 1 FROM pg_namespace WHERE nspname = 'drizzle'`);
    if (drizzle.rowCount) {
      await client.query(`GRANT USAGE ON SCHEMA drizzle TO ${client.escapeIdentifier(APP_ROLE)}`);
      await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA drizzle TO ${client.escapeIdentifier(APP_ROLE)}`);
      await client.query(`GRANT SELECT ON ALL SEQUENCES IN SCHEMA drizzle TO ${client.escapeIdentifier(APP_ROLE)}`);
    }

    await client.query('COMMIT');
    return { created: !row, bossSchema: await ensureBossSchema(client, o.user) };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  }
}

/** The pg-boss schema, owned by the app user (with every object in it, so pg-boss can add queue partitions). */
async function ensureBossSchema(client: pg.ClientBase, appUser: string): Promise<AppDbUserResult['bossSchema']> {
  const user = client.escapeIdentifier(appUser);
  const schema = client.escapeIdentifier(BOSS_SCHEMA);
  const cur = await client.query<{ owner: string }>(`SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1`, [BOSS_SCHEMA]);
  const fresh = cur.rowCount === 0;
  // pg-boss's installer runs CREATE SCHEMA IF NOT EXISTS, which the app user may not do (no CREATE on the database):
  // install it here as the owner (the plans carry their own transaction), then hand it over like an existing install.
  if (fresh) await client.query(PgBoss.getConstructionPlans(BOSS_SCHEMA));
  else if (cur.rows[0]!.owner === appUser) return 'kept';
  await client.query('BEGIN');
  try {
    await transferBossSchema(client, user, schema);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  }
  return fresh ? 'created' : 'transferred';
}

async function transferBossSchema(client: pg.ClientBase, user: string, schema: string): Promise<void> {
  await client.query(`ALTER SCHEMA ${schema} OWNER TO ${user}`);
  const rels = await client.query<{ name: string; kind: string }>(
    `SELECT c.relname AS name, c.relkind::text AS kind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
        -- sequences owned by a column follow their table; partitions (also auto-dependent) need their own ALTER
        AND NOT (c.relkind = 'S' AND EXISTS (
          SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.classid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')))`,
    [BOSS_SCHEMA],
  );
  for (const r of rels.rows) {
    const what = r.kind === 'S' ? 'SEQUENCE' : r.kind === 'v' ? 'VIEW' : r.kind === 'm' ? 'MATERIALIZED VIEW' : 'TABLE';
    await client.query(`ALTER ${what} ${schema}.${client.escapeIdentifier(r.name)} OWNER TO ${user}`);
  }
  const fns = await client.query<{ sig: string }>(
    `SELECT p.oid::regprocedure::text AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1`,
    [BOSS_SCHEMA],
  );
  for (const f of fns.rows) await client.query(`ALTER ROUTINE ${f.sig} OWNER TO ${user}`);
  const types = await client.query<{ name: string }>(
    `SELECT t.typname AS name FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = $1 AND t.typtype IN ('e', 'd') `,
    [BOSS_SCHEMA],
  );
  for (const ty of types.rows) await client.query(`ALTER TYPE ${schema}.${client.escapeIdentifier(ty.name)} OWNER TO ${user}`);
}
