import pg from 'pg';
import { branches, concerns, createDb, eq, settings, staff, staffRoles } from '@mmgc/db';
import { migrateDatabase } from '@mmgc/db/migrate';
import { ensureAppDbUser } from '../../worker/src/ops/app-db-user';
import { ADMIN_URL, E2E_APP_PASSWORD, E2E_APP_USER, E2E_DATABASE_URL, E2E_DB, E2E_ENCRYPTION_KEY, E2E_LOOKUP_KEY } from './env';
import { E2E, type E2EUser } from './fixtures';

process.env.APP_ENCRYPTION_KEY = E2E_ENCRYPTION_KEY;
process.env.APP_LOOKUP_KEY = E2E_LOOKUP_KEY;
const { applyMmgcConfiguration, encryptSecret, hashPin } = await import('@mmgc/platform');

const admin = new pg.Client({ connectionString: ADMIN_URL });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${E2E_DB} WITH (FORCE)`);
await admin.query(`CREATE DATABASE ${E2E_DB}`);
await admin.end();

await migrateDatabase(E2E_DATABASE_URL);
// D10: the E2E server runs as this non-owner user (E2E_SERVER_ENV.DATABASE_URL).
const owner = new pg.Client({ connectionString: E2E_DATABASE_URL });
await owner.connect();
await ensureAppDbUser(owner, { user: E2E_APP_USER, password: E2E_APP_PASSWORD, database: E2E_DB });
await owner.end();

const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
// Stage 3a: approval.limits is required with no default (an MD sets it). The E2E database sets it explicitly once
// (test value: the OH approves up to ₹2,00,000) so loan requests can be raised; it is not an MMGC rule.
await db.insert(settings).values({ key: 'approval.limits', version: 1, value: { ohMaxPaise: '20000000' } });
const [ho] = await db.insert(branches).values({ code: 'HO', name: 'Head Office', address: 'Coimbatore' }).returning();
const [b2] = await db.insert(branches).values({ code: 'B2', name: 'Tiruppur', address: 'Tiruppur' }).returning();
await db.insert(concerns).values([{ code: 'AP', name: 'AP' }, { code: 'GRC', name: 'GRC' }, { code: 'MAX', name: 'MAX' }]);
const DEPARTMENT: Record<string, 'LEADERSHIP' | 'IT' | 'COMPLIANCE' | 'OPERATIONS' | 'COLLECTION' | 'APPRAISAL' | 'ACCOUNTS' | 'LOCKER'> = {
  MD: 'LEADERSHIP', OH: 'LEADERSHIP', IT_ADMIN: 'IT', COMPLIANCE: 'COMPLIANCE', OPERATIONS: 'OPERATIONS', APPRAISER: 'APPRAISAL', ACCOUNTS: 'ACCOUNTS',
  // Stage 4: Locker staff; a field runner sits with Operations (there is no runner department).
  LOCKER: 'LOCKER', FIELD_RUNNER: 'OPERATIONS',
};
for (const u of Object.values(E2E) as E2EUser[]) {
  const roles: readonly string[] = u.roles;
  const [s] = await db.insert(staff).values({
    name: u.name,
    mobile: u.mobile,
    pinHash: await hashPin(u.pin),
    pinIsStarter: u.starter ?? false,
    branchId: u.branch === 'B2' ? b2!.id : ho!.id,
    department: DEPARTMENT[roles[0]!] ?? 'COLLECTION',
    totpSecretEnc: u.totpSecret ? encryptSecret(u.totpSecret) : null,
    totpEnabledAt: u.totpSecret ? new Date() : null,
  }).returning();
  await db.insert(staffRoles).values(u.roles.map((role) => ({ staffId: s!.id, role })));
}
// Question-sheet answers of 1 Dec 2026 (the product owner's provisional answers, waiting for MMGC): the configured values
// — role departments (2.5) and flagged customers = Block (2.7) — saved as the bootstrap saves them (never a code default;
// specs that need another value save one). The provisional servicing rules (1.2–1.6) are not settings.
const [md1] = await db.select({ id: staff.id }).from(staff).where(eq(staff.mobile, E2E.md1.mobile));
await applyMmgcConfiguration(db, md1!.id);
await pool.end();
console.log('E2E database ready.');
