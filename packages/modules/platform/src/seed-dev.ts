/**
 * Bootstraps an empty database: Head Office branch, AP/GRC/MAX concerns and the
 * first MD with a random starter PIN (printed once).
 * Usage: SEED_MD_MOBILE=98xxxxxxxx SEED_MD_NAME="Name" pnpm db:seed
 *
 * Dev only (Stage 2): also SEED_DEV_USERS=1 adds a second branch (B2) with an OPERATIONS user, and a COMPLIANCE user
 * at Head Office, each with a printed starter PIN — for trying branch scope and KYC reveal locally. Idempotent by mobile.
 * Mobiles: SEED_OPS_MOBILE (default 9000000201), SEED_COMPLIANCE_MOBILE (default 9000000202); Stage 3a: SEED_APPRAISER_MOBILE (…203),
 * SEED_ACCOUNTS1_MOBILE (…204), SEED_ACCOUNTS2_MOBILE (…205). Never use in production.
 *
 * The configuration answered on 1 Dec 2026 (the product owner's provisional answers, waiting for MMGC: role departments,
 * flagged customers = Block — MMGC_ANSWERED_SETTINGS) is saved on every run for the settings no MD has saved yet (never
 * overwritten). The Stage 3b money rules still TBC are not saved: each stays unset until an MD saves it.
 */
import { branches, concerns, count, createDb, eq, staff, staffRoles, type Db } from '@mmgc/db';
import { normalizeMobile, type Department, type Role } from '@mmgc/domain';
import { generateStarterPin, hashPin } from './auth/pin';
import { recordAudit } from './audit';
import { applyMmgcConfiguration } from './settings/mmgc-configuration';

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
    const name = process.env.SEED_MD_NAME ?? 'Managing Director';
    const pin = generateStarterPin();
    const pinHash = await hashPin(pin);
    await db.transaction(
      async (tx) => {
        await tx.insert(branches).values({ code: 'HO', name: 'Head Office', address: 'Coimbatore' }).onConflictDoNothing();
        const [ho] = await tx.select().from(branches).where(eq(branches.code, 'HO'));
        await tx.insert(concerns).values([
          { code: 'AP', name: 'AP' },
          { code: 'GRC', name: 'GRC' },
          { code: 'MAX', name: 'MAX' },
        ]).onConflictDoNothing();
        const [md] = await tx.insert(staff).values({
          name, mobile, pinHash, pinIsStarter: true,
          branchId: ho!.id, department: 'LEADERSHIP', isDepartmentHead: true,
        }).returning();
        await tx.insert(staffRoles).values({ staffId: md!.id, role: 'MD' });
        await recordAudit(tx, { actorStaffId: null, action: 'seed.bootstrap', entityType: 'staff', entityId: md!.id });
      },
      { isolationLevel: 'read committed' },
    );
    // Printed only after the transaction has committed.
    console.log(`First MD created. Mobile ${mobile}, starter PIN ${pin} (shown once — change it at first sign-in).`);
  }
  const [md] = await db.select({ id: staff.id }).from(staff).where(eq(staff.mobile, mobile));
  const saved = await applyMmgcConfiguration(db, md?.id ?? null);
  if (saved.length) console.log(`MMGC configuration saved: ${saved.join(', ')}.`);
  if (process.env.SEED_DEV_USERS === '1') await seedDevUsers(db);
} finally {
  await pool.end();
}

async function seedDevUsers(d: Db): Promise<void> {
  const users: { mobile: string; name: string; role: Role; department: Department; branch: 'HO' | 'B2' }[] = [
    { mobile: process.env.SEED_OPS_MOBILE ?? '9000000201', name: 'Dev Operations (B2)', role: 'OPERATIONS', department: 'OPERATIONS', branch: 'B2' },
    { mobile: process.env.SEED_COMPLIANCE_MOBILE ?? '9000000202', name: 'Dev Compliance', role: 'COMPLIANCE', department: 'COMPLIANCE', branch: 'HO' },
    // Stage 3a: the gold-loan chain needs an appraiser and two Accounts people (prepare / check).
    { mobile: process.env.SEED_APPRAISER_MOBILE ?? '9000000203', name: 'Dev Appraiser', role: 'APPRAISER', department: 'APPRAISAL', branch: 'HO' },
    { mobile: process.env.SEED_ACCOUNTS1_MOBILE ?? '9000000204', name: 'Dev Accounts 1', role: 'ACCOUNTS', department: 'ACCOUNTS', branch: 'HO' },
    { mobile: process.env.SEED_ACCOUNTS2_MOBILE ?? '9000000205', name: 'Dev Accounts 2', role: 'ACCOUNTS', department: 'ACCOUNTS', branch: 'HO' },
  ];
  await d.insert(branches).values({ code: 'B2', name: 'Branch 2 (dev)', address: '' }).onConflictDoNothing();
  for (const u of users) {
    const m = normalizeMobile(u.mobile);
    if (!m) throw new Error(`Not a mobile number: ${u.mobile}`);
    const [existing] = await d.select({ id: staff.id }).from(staff).where(eq(staff.mobile, m));
    if (existing) { console.log(`${u.name} already exists (${m}).`); continue; }
    const [b] = await d.select().from(branches).where(eq(branches.code, u.branch));
    const pin = generateStarterPin();
    const pinHash = await hashPin(pin);
    await d.transaction(async (tx) => {
      const [s] = await tx.insert(staff).values({ name: u.name, mobile: m, pinHash, pinIsStarter: true, branchId: b!.id, department: u.department }).returning();
      await tx.insert(staffRoles).values({ staffId: s!.id, role: u.role });
      await recordAudit(tx, { actorStaffId: null, action: 'seed.devUser', entityType: 'staff', entityId: s!.id, after: { role: u.role, branch: u.branch } });
    }, { isolationLevel: 'read committed' });
    console.log(`${u.name}: mobile ${m}, starter PIN ${pin} (dev only).`);
  }
}
