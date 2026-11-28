import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { actionItems, complaints, customers, eq, systemJobRuns } from '@mmgc/db';
import { makeStaff } from '@mmgc/platform/testing';
import { runComplaintOverdue } from './complaint-overdue';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

it('raises overdue complaint reminders for the IST business date and records the run', async () => {
  const s = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  const [c] = await t.db.insert(customers).values({ cid: 'CID7001', branchId: s.actor.branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning();
  const [k] = await t.db.insert(complaints).values({ customerId: c!.id, category: 'SERVICE', description: 'Slow', dueDate: '2026-11-27', ownerStaffId: s.id, createdBy: s.id }).returning();
  // 28 Nov 00:30 IST is still 27 Nov in UTC: the business date must be IST.
  const now = new Date('2026-11-27T19:00:00Z');
  expect(await runComplaintOverdue(t.db, now)).toEqual({ today: '2026-11-28', raised: 2 });
  expect(await runComplaintOverdue(t.db, now)).toEqual({ today: '2026-11-28', raised: 0 });
  expect((await t.db.select().from(actionItems).where(eq(actionItems.entityId, k!.id))).length).toBe(2);
  const runs = await t.db.select().from(systemJobRuns).where(eq(systemJobRuns.job, 'complaints.overdue'));
  expect(runs).toHaveLength(2);
  expect(runs[0]).toMatchObject({ ok: true });
});
