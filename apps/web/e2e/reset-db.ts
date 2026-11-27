import pg from 'pg';
import { branches, concerns, createDb, staff, staffRoles } from '@mmgc/db';
import { migrateDatabase } from '@mmgc/db/migrate';
import { ADMIN_URL, E2E_DATABASE_URL, E2E_DB, E2E_ENCRYPTION_KEY } from './env';
import { E2E } from './fixtures';

process.env.APP_ENCRYPTION_KEY = E2E_ENCRYPTION_KEY;
const { encryptSecret, hashPin } = await import('@mmgc/platform');

const admin = new pg.Client({ connectionString: ADMIN_URL });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${E2E_DB} WITH (FORCE)`);
await admin.query(`CREATE DATABASE ${E2E_DB}`);
await admin.end();

await migrateDatabase(E2E_DATABASE_URL);

const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
const [ho] = await db.insert(branches).values({ code: 'HO', name: 'Head Office', address: 'Coimbatore' }).returning();
await db.insert(concerns).values([{ code: 'AP', name: 'AP' }, { code: 'GRC', name: 'GRC' }, { code: 'MAX', name: 'MAX' }]);
for (const u of Object.values(E2E)) {
  const roles: readonly string[] = u.roles;
  const [s] = await db.insert(staff).values({
    name: u.name,
    mobile: u.mobile,
    pinHash: await hashPin(u.pin),
    pinIsStarter: 'starter' in u ? u.starter : false,
    branchId: ho!.id,
    department: roles.includes('MD') ? 'LEADERSHIP' : roles.includes('IT_ADMIN') ? 'IT' : 'COLLECTION',
    totpSecretEnc: 'totpSecret' in u ? encryptSecret(u.totpSecret) : null,
    totpEnabledAt: 'totpSecret' in u ? new Date() : null,
  }).returning();
  await db.insert(staffRoles).values(u.roles.map((role) => ({ staffId: s!.id, role })));
}
await pool.end();
console.log('E2E database ready.');
