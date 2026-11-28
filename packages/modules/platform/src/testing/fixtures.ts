import { branches, concerns, eq, staff, staffRoles, type Db } from '@mmgc/db';
import type { Role } from '@mmgc/domain';
import { hashPin } from '../auth/pin';
import { encryptSecret } from '../crypto';
import type { Actor } from '../permissions';

export async function seedBranch(db: Db, code = 'HO') {
  const [created] = await db.insert(branches).values({ code, name: `${code} branch` }).onConflictDoNothing().returning();
  if (created) return created;
  const [existing] = await db.select().from(branches).where(eq(branches.code, code));
  return existing!;
}

export async function seedConcern(db: Db, code = 'GRC') {
  const [created] = await db.insert(concerns).values({ code, name: `${code} concern` }).onConflictDoNothing().returning();
  if (created) return created;
  const [existing] = await db.select().from(concerns).where(eq(concerns.code, code));
  return existing!;
}

export interface TestStaff {
  id: string;
  mobile: string;
  pin: string;
  actor: Actor;
}

const randomMobile = () => `9${Math.floor(100_000_000 + Math.random() * 899_999_999)}`;

/** Creates a staff member for tests. Default PIN 482915 (test value only). */
export async function makeStaff(
  db: Db,
  opts: { roles: Role[]; pin?: string; starter?: boolean; totpSecret?: string; name?: string; active?: boolean },
): Promise<TestStaff> {
  const branch = await seedBranch(db);
  const pin = opts.pin ?? '482915';
  const mobile = randomMobile();
  const [s] = await db
    .insert(staff)
    .values({
      name: opts.name ?? `Staff ${mobile.slice(-4)}`,
      mobile,
      pinHash: await hashPin(pin),
      pinIsStarter: opts.starter ?? false,
      branchId: branch.id,
      department: 'OPERATIONS',
      active: opts.active ?? true,
      totpSecretEnc: opts.totpSecret ? encryptSecret(opts.totpSecret) : null,
      totpEnabledAt: opts.totpSecret ? new Date() : null,
    })
    .returning();
  await db.insert(staffRoles).values(opts.roles.map((role) => ({ staffId: s!.id, role })));
  return { id: s!.id, mobile, pin, actor: { staffId: s!.id, roles: opts.roles, branchId: branch.id, ip: null } };
}
