import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb, type TestDb } from './testing';
import { branches, staff, staffRoles } from './schema';
import { isCheckViolation, isUniqueViolation } from './errors';

let t: TestDb;
let branchId: string;
beforeAll(async () => {
  t = await createTestDb();
  const [b] = await t.db.insert(branches).values({ code: 'HO', name: 'Head Office' }).returning();
  branchId = b!.id;
});
afterAll(async () => { await t.drop(); });

const base = () => ({ name: 'Test', pinHash: 'x', branchId, department: 'IT' as const });

describe('staff table', () => {
  it('stores staff with roles and cascades role deletion', async () => {
    const [s] = await t.db.insert(staff).values({ ...base(), mobile: '9876543210' }).returning();
    await t.db.insert(staffRoles).values([{ staffId: s!.id, role: 'IT_ADMIN' }, { staffId: s!.id, role: 'MD' }]);
    expect(await t.db.select().from(staffRoles).where(eq(staffRoles.staffId, s!.id))).toHaveLength(2);
    await t.db.delete(staff).where(eq(staff.id, s!.id));
    expect(await t.db.select().from(staffRoles).where(eq(staffRoles.staffId, s!.id))).toHaveLength(0);
  });

  it('rejects a duplicate mobile', async () => {
    await t.db.insert(staff).values({ ...base(), mobile: '9000000001' });
    await expect(t.db.insert(staff).values({ ...base(), mobile: '9000000001' })).rejects.toSatisfy(isUniqueViolation);
  });

  it('rejects a mobile that is not a 10-digit Indian number', async () => {
    await expect(t.db.insert(staff).values({ ...base(), mobile: '12345' })).rejects.toSatisfy(isCheckViolation);
  });
});
