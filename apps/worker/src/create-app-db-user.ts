/**
 * D10 ops step: create (or update) the LOGIN user the web app and worker connect as, in the non-owner mmgc_app role.
 * Run after migrations, with the owner connection:
 *   DATABASE_OWNER_URL=postgres://owner:…@host/db APP_DB_USER=mmgc_web APP_DB_PASSWORD=… pnpm db:app-user
 * Then point DATABASE_URL at postgres://mmgc_web:<APP_DB_PASSWORD>@host/db. Re-run to rotate the password.
 * Passwords come from the environment, never the command line.
 */
import pg from 'pg';
import { ensureAppDbUser } from './ops/app-db-user';

const ownerUrl = process.env.DATABASE_OWNER_URL;
const user = process.env.APP_DB_USER || 'mmgc_web';
const password = process.env.APP_DB_PASSWORD ?? '';
if (!ownerUrl) throw new Error('DATABASE_OWNER_URL is not set (the owner / migration connection).');
if (!password) throw new Error('APP_DB_PASSWORD is not set. Generate one with: openssl rand -hex 24');

const url = new URL(ownerUrl);
const database = url.pathname.replace(/^\//, '') || 'postgres';
const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();
try {
  const r = await ensureAppDbUser(client, { user, password, database });
  console.log(`[db:app-user] ${r.created ? 'created' : 'updated'} ${user} in mmgc_app on ${database} (pg-boss schema ${r.bossSchema}).`);
  console.log(`[db:app-user] DATABASE_URL=postgres://${user}:<APP_DB_PASSWORD>@${url.host}/${database}`);
} finally {
  await client.end();
}
