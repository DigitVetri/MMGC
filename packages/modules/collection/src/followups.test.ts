// Stage 6 · C — calls, visits and promises on a real database: the log's rules (note, call-back, promise window and floor,
// note-only for others' customers, same day), the list item done, broken → collector + escalation, kept by any payment,
// the next morning's list (broken first, call-back), "says paid" → Accounts and the customer waits, dispute → complaint.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, complaints, eq, isNull, promises, sql, staff } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST } from '@mmgc/domain';
import { takePayment } from '@mmgc/lending';
import { bookedLoan, confirmedPayment, seedCustomer, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ForbiddenError, ValidationError } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { logFollowUp, runPromisesWatch } from './followups';
import { assignCustomers, buildMorningList, collectionList } from './lists';

let t: TestDb;
let w: PaymentsWorld;
let c1: TestStaff;
let c2: TestStaff;
let head: TestStaff;
let loanId: string;
let other: { customerId: string; loanId: string };

const today = todayIST();
const at = (day: number, hhmm = '10:00') => new Date(`${addDays(today, day)}T${hhmm}:00+05:30`);
const items = async (kind: string) => t.db.select().from(actionItems).where(eq(actionItems.kind, kind));

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  [c1, c2, head] = await Promise.all([
    makeStaff(t.db, { roles: ['COLLECTION'], name: 'Collector One' }), makeStaff(t.db, { roles: ['COLLECTION'], name: 'Collector Two' }),
    makeStaff(t.db, { roles: ['COLLECTION'], name: 'Collection Head' }),
  ]);
  await t.db.update(staff).set({ department: 'COLLECTION', isDepartmentHead: true }).where(eq(staff.id, head.id));
  ({ loanId } = await bookedLoan(t.db, w, { daysAgo: 75 }));
  const oc = (await seedCustomer(t.db, w.branchId, 'Selvi Murugan')).id;
  other = { customerId: oc, loanId: (await bookedLoan(t.db, w, { daysAgo: 75, customerId: oc })).loanId };
  await assignCustomers(t.db, w.oh.actor, { customerIds: [w.customerId], collectorStaffId: c1.id });
  await assignCustomers(t.db, w.oh.actor, { customerIds: [oc], collectorStaffId: c2.id });
  await buildMorningList(t.db, at(0, '07:00'));
});
afterAll(async () => { await t.drop(); });

const log = (actor: TestStaff['actor'], over: Record<string, unknown>, now = at(0)) =>
  logFollowUp(t.db, actor, { customerId: w.customerId, loanIds: [loanId], channel: 'CALL', ...over }, now);

describe('the call log (DV 6.099–6.109)', () => {
  it('refuses a note-needing outcome without a note, a call-back without a time, a promise too far / too small, someone else\'s customer', async () => {
    await expect(log(c1.actor, { outcome: 'REFUSED' })).rejects.toBeInstanceOf(ValidationError);
    await expect(log(c1.actor, { outcome: 'CALL_BACK' })).rejects.toBeInstanceOf(ValidationError);
    await expect(log(c1.actor, { outcome: 'PROMISED', promise: { date: addDays(today, 8), amountPaise: '9000000' } })).rejects.toThrow(/up to 7 days/);
    await expect(log(c1.actor, { outcome: 'PROMISED', promise: { date: addDays(today, 1), amountPaise: '100' } })).rejects.toThrow(/at least the interest due/);
    await expect(log(c2.actor, { outcome: 'PROMISED', promise: { date: addDays(today, 1), amountPaise: '9000000' } })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(log(c1.actor, { outcome: 'NO_ANSWER', deviceAt: at(-1).toISOString() })).rejects.toThrow(/only on the day/);
    expect((await log(c2.actor, { outcome: 'OTHER', note: 'Met at the branch' })).id).toBeTruthy(); // a note is fine
  });

  it('a promise for tomorrow (no time → branch closing time) marks today\'s list item done', async () => {
    const r = await log(c1.actor, { outcome: 'PROMISED', note: 'Salary on the 5th', promise: { date: addDays(today, 1), amountPaise: '9000000' } });
    const [p] = await t.db.select().from(promises).where(eq(promises.id, r.promiseId!));
    expect(p).toMatchObject({ status: 'OPEN', amountPaise: 9_000_000n, dueAt: new Date(`${addDays(today, 1)}T18:00:00+05:30`) });
    expect((await collectionList(t.db, c1.actor, { tab: 'DONE' }, at(0))).rows).toHaveLength(1);
    await expect(t.db.execute(sql`UPDATE follow_ups SET note = 'x'`)).rejects.toThrow();
    await expect(t.db.execute(sql`UPDATE promises SET amount_paise = 1`)).rejects.toThrow();
  });

  it('not paid 2 h after the promised time → broken: the collector must follow up; next morning it tops the list', async () => {
    expect(await runPromisesWatch(t.db, at(1, '19:59'))).toEqual({ kept: 0, broken: 0 });
    expect(await runPromisesWatch(t.db, at(1, '20:01'))).toEqual({ kept: 0, broken: 1 });
    expect((await items('collection.promiseBroken')).filter((i) => !i.doneAt)).toEqual([expect.objectContaining({ assigneeStaffId: c1.id })]);
    await buildMorningList(t.db, at(2, '07:00'));
    const list = await collectionList(t.db, c1.actor, {}, at(2));
    expect(list.rows[0]).toMatchObject({ customerId: w.customerId, reason: 'BROKEN', rank: 1 });
    await log(c1.actor, { outcome: 'CALL_BACK', nextFollowUpAt: at(3, '11:00').toISOString() }, at(2));
    expect((await items('collection.promiseBroken')).every((i) => i.doneAt)).toBe(true);
  });

  it('the second broken promise within 30 days goes to the collection head too', async () => {
    await log(c1.actor, { outcome: 'PROMISED', promise: { date: addDays(today, 3), time: '12:00', amountPaise: '9000000' } }, at(3));
    await runPromisesWatch(t.db, at(3, '14:01'));
    expect(await items('collection.promiseBrokenCopy')).toEqual([expect.objectContaining({ assigneeStaffId: head.id })]);
  });

  it('a call-back due puts the customer on that day\'s list', async () => {
    await buildMorningList(t.db, at(3, '07:00'));
    expect((await collectionList(t.db, c1.actor, {}, at(3))).rows[0]).toMatchObject({ customerId: w.customerId });
  });

  it('kept once paid in full across the promised loans (any mode)', async () => {
    const r = await logFollowUp(t.db, c2.actor, { customerId: other.customerId, loanIds: [other.loanId], channel: 'VISIT', outcome: 'PROMISED', note: 'At home',
      geo: { lat: 11.0168, lng: 76.9558, accuracyM: 12 }, promise: { date: today, time: '23:59', amountPaise: '700000' } }, at(0));
    await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, other.loanId, 700_000n));
    expect(await runPromisesWatch(t.db, new Date())).toMatchObject({ kept: 1 });
    expect((await t.db.select().from(promises).where(eq(promises.id, r.promiseId!)))[0]).toMatchObject({ status: 'KEPT', paidPaise: 700_000n });
  });

  it('"says paid earlier" → Accounts trace it; "disputes the amount" → a complaint', async () => {
    await logFollowUp(t.db, c2.actor, { customerId: other.customerId, loanIds: [other.loanId], channel: 'CALL', outcome: 'SAYS_PAID', note: 'Paid by UPI on the 1st' }, at(0));
    expect(await items('collection.paymentTrace')).toEqual([expect.objectContaining({ assigneeRole: 'ACCOUNTS', doneAt: null })]);
    const d = await logFollowUp(t.db, c2.actor, { customerId: other.customerId, loanIds: [other.loanId], channel: 'CALL', outcome: 'DISPUTES', note: 'Says interest is too high' }, at(0));
    expect((await t.db.select().from(complaints).where(and(eq(complaints.id, d.complaintId!), isNull(complaints.ownerStaffId))))[0]).toMatchObject({ category: 'PAYMENT', dueDate: addDays(today, 7) });
  });
});
