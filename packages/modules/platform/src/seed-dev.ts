/**
 * Bootstraps an empty database: Head Office branch, AP/GRC/MAX concerns and the
 * first MD with a random starter PIN (printed once).
 * Usage: SEED_MD_MOBILE=98xxxxxxxx SEED_MD_NAME="Name" pnpm db:seed
 */
import { branches, concerns, count, createDb, staff, staffRoles } from '@mmgc/db';
import { normalizeMobile } from '@mmgc/domain';
import { generateStarterPin, hashPin } from './auth/pin';
import { recordAudit } from './audit';

const url = process.env.DATABASE_URL;
const mobile = normalizeMobile(process.env.SEED_MD_MOBILE ?? '');
if (!url) throw new Error('DATABASE_URL is not set');
if (!mobile) throw new Error('Set SEED_MD_MOBILE to the first MD’s 10-digit mobile number');

const { db, pool } = createDb(url, { max: 1 });
try {
  const [{ n }] = (await db.select({ n: count() }).from(staff)) as [{ n: number }];
  if (n > 0) {
    console.log('Staff already exist — nothing to seed.');
  } else {
    const [ho] = await db.insert(branches).values({ code: 'HO', name: 'Head Office', address: 'Coimbatore' }).onConflictDoNothing().returning();
    await db.insert(concerns).values([
      { code: 'AP', name: 'AP' },
      { code: 'GRC', name: 'GRC' },
      { code: 'MAX', name: 'MAX' },
    ]).onConflictDoNothing();
    const pin = generateStarterPin();
    const [md] = await db.insert(staff).values({
      name: process.env.SEED_MD_NAME ?? 'Managing Director', mobile, pinHash: await hashPin(pin), pinIsStarter: true,
      branchId: ho!.id, department: 'LEADERSHIP', isDepartmentHead: true,
    }).returning();
    await db.insert(staffRoles).values({ staffId: md!.id, role: 'MD' });
    await recordAudit(db, { actorStaffId: null, action: 'seed.bootstrap', entityType: 'staff', entityId: md!.id });
    console.log(`First MD created. Mobile ${mobile}, starter PIN ${pin} (shown once — change it at first sign-in).`);
  }
} finally {
  await pool.end();
}
