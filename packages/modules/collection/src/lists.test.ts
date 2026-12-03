// Stage 6 · B — the morning list on a real database: who joins (past due + grace + 1 day), the pool, assignment history,
// own-list scoping, yesterday's undone first (+ the collection head told), the cap and overflow, the guards.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, eq, sql, staff } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { bookedLoan, seedCustomer, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ForbiddenError, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { assignCustomers, buildMorningList, collectionList, currentCollector } from './lists';

let t: TestDb;
let w: PaymentsWorld;
let c1: TestStaff;
let c2: TestStaff;
let head: TestStaff;
let late: { loanId: string };
let other: string;

const at = (daysAhead: number) => new Date(`${addDays(todayIST(), daysAhead)}T07:00:00+05:30`);

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  [c1, c2, head] = await Promise.all([
    makeStaff(t.db, { roles: ['COLLECTION'], name: 'Collector One' }), makeStaff(t.db, { roles: ['COLLECTION'], name: 'Collector Two' }),
    makeStaff(t.db, { roles: ['COLLECTION'], name: 'Collection Head' }),
  ]);
  await t.db.update(staff).set({ department: 'COLLECTION', isDepartmentHead: true }).where(eq(staff.id, head.id));
  late = await bookedLoan(t.db, w, { daysAgo: 75 }); // months unpaid: past due + grace
  other = (await seedCustomer(t.db, w.branchId, 'Selvi Murugan')).id;
  await bookedLoan(t.db, w, { daysAgo: 2, customerId: other }); // nothing due yet
});
afterAll(async () => { await t.drop(); });

describe('the morning list (PDF §10.1 step 5)', () => {
  it('a customer past due + grace joins; one not yet due does not; with no collector it goes to the pool', async () => {
    expect(await buildMorningList(t.db, at(0))).toMatchObject({ built: true, items: 1, carried: 0 });
    expect(await buildMorningList(t.db, at(0))).toMatchObject({ built: false });
    const pool = await collectionList(t.db, w.md.actor, { who: 'POOL' }, at(0));
    expect(pool.rows).toEqual([expect.objectContaining({ customerId: w.customerId, collectorStaffId: null, reason: 'OVERDUE', rank: 1, carried: false })]);
    expect(pool.rows[0]!.daysOverdue).toBeGreaterThan(0);
    expect(pool.rows[0]!.duePaise).toBeGreaterThan(0n);
  });

  it('the OH moves a customer to a collector (history kept); collectors and Operations cannot', async () => {
    await expect(assignCustomers(t.db, c1.actor, { customerIds: [w.customerId], collectorStaffId: c1.id })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await assignCustomers(t.db, w.oh.actor, { customerIds: [w.customerId], collectorStaffId: c2.id })).toEqual({ moved: 1 });
    expect(await assignCustomers(t.db, head.actor, { customerIds: [w.customerId, other], collectorStaffId: c1.id, reason: 'Area change' })).toEqual({ moved: 2 });
    expect(await currentCollector(t.db, w.customerId)).toBe(c1.id);
    await expect(t.db.execute(sql`DELETE FROM collection_assignments`)).rejects.toThrow();
  });

  it('next morning: the undone customer comes first on their collector\'s list, the collection head is told', async () => {
    expect(await buildMorningList(t.db, at(1))).toMatchObject({ built: true, items: 1, carried: 1 });
    const mine = await collectionList(t.db, c1.actor, {}, at(1));
    expect(mine).toMatchObject({ manager: false, canAssign: false });
    expect((await collectionList(t.db, w.md.actor, {}, at(1))).canAssign).toBe(false);
    expect((await collectionList(t.db, head.actor, {}, at(1))).canAssign).toBe(true);
    expect(mine.rows).toEqual([expect.objectContaining({ customerId: w.customerId, collectorStaffId: c1.id, carried: true, rank: 1 })]);
    expect(mine.rows[0]!.loans.map((l) => l.id)).toEqual([late.loanId]);
    expect((await collectionList(t.db, c2.actor, {}, at(1))).rows).toEqual([]);
    expect((await collectionList(t.db, head.actor, { who: c1.id }, at(1))).rows).toHaveLength(1);
    await expect(collectionList(t.db, w.ops.actor, {}, at(1))).rejects.toBeInstanceOf(ForbiddenError);
    expect(await t.db.select().from(actionItems).where(eq(actionItems.kind, 'collection.carriedOver'))).toEqual([expect.objectContaining({ assigneeStaffId: head.id })]);
  });

  it('past the cap the rest go to the pool, marked as overflow', async () => {
    await bookedLoan(t.db, w, { daysAgo: 100, customerId: other });
    await updateSetting(t.db, w.md.actor, 'collection.list', { readyBy: '08:00', joinAfterDueDays: 1, emiJoinAfterDays: 3, capPerCollector: 1, contactEveryDays: 7, visitAfterCalls: 3, visitAfterDays: 30, weights: { amountPct: 34, daysPct: 33, ltvPct: 33 } });
    expect(await buildMorningList(t.db, at(2))).toMatchObject({ built: true, items: 2 });
    const all = (await collectionList(t.db, w.md.actor, { who: 'ALL' }, at(2))).rows;
    expect(all.filter((r) => r.collectorStaffId === c1.id)).toHaveLength(1);
    expect(all.filter((r) => r.collectorStaffId === null)).toEqual([expect.objectContaining({ overflow: true, rank: 1 })]);
  });

  it('a list item never changes except being done once', async () => {
    await expect(t.db.execute(sql`UPDATE collection_list_items SET rank = 9`)).rejects.toThrow();
    await expect(t.db.execute(sql`DELETE FROM collection_list_items`)).rejects.toThrow();
  });
});
