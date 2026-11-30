import { sql, type DbOrTx } from '@mmgc/db';

/**
 * D10 startup check: the app must connect as a non-owner user (a member of mmgc_app), so it can never alter tables or
 * switch off the append-only guards. Returns why the current connection is too powerful, or null when it is fine.
 * "Owns" includes membership in a role that owns a public table (the owner's rights would be inherited or SET ROLE-able).
 */
export async function dbRoleProblem(db: DbOrTx): Promise<string | null> {
  const r = await db.execute(sql`
    SELECT current_user AS name, r.rolsuper AS super, r.rolcreaterole AS createrole, r.rolcreatedb AS createdb,
           r.rolbypassrls AS bypassrls,
           EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND pg_has_role(current_user, c.relowner, 'MEMBER')) AS owns
      FROM pg_roles r WHERE r.rolname = current_user`);
  const row = r.rows[0] as { name: string; super: boolean; createrole: boolean; createdb: boolean; bypassrls: boolean; owns: boolean } | undefined;
  if (!row) return 'the database user could not be checked';
  const why = [
    row.super && 'is a superuser',
    row.owns && 'owns (or can act as the owner of) the application tables',
    row.createrole && 'may create roles',
    row.createdb && 'may create databases',
    row.bypassrls && 'bypasses row security',
  ].filter(Boolean);
  return why.length ? `Database user ${row.name} ${why.join(', ')}. Connect as the app user (pnpm db:app-user) instead.` : null;
}
