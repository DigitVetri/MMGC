// Stage 6 · D — reminders on a real database: no approved template → not queued + an MD item; MD-only approval (service
// and DB); the amount equals loanDues to the paisa, worked out to the due date; Tamil text with only allowed fields; one per
// customer per day; the stop list; opt-out → call instead; sent once; unsent carry to tomorrow.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, customerPhones, eq, messageTemplates, reminders, sql, and } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, todayIST, workingDayOnOrBefore } from '@mmgc/domain';
import { loanDues, upcomingDueDates } from '@mmgc/lending';
import { bookedLoan, seedCustomer, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ConflictError, ForbiddenError, ValidationError } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { assignCustomers } from './lists';
import { addStop, approveTemplate, buildReminders, carryReminders, markReminderSent, reminderQueue, saveTemplateDraft } from './reminders';

let t: TestDb;
let w: PaymentsWorld;
let col: TestStaff;
let loanId: string;
let due: string;
let day: string;
let others: { stopped: string; optOut: string };
const at = (d: string, hhmm = '07:00') => new Date(`${d}T${hhmm}:00+05:30`);

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  col = await makeStaff(t.db, { roles: ['COLLECTION'], name: 'Collector One' });
  ({ loanId } = await bookedLoan(t.db, w, { daysAgo: 10 }));
  const today = todayIST();
  const u = await upcomingDueDates(t.db, loanId, today, addDays(today, 60));
  due = u.dueDates.find((d) => workingDayOnOrBefore(addDays(d, -3), new Set()) > today)!;
  day = workingDayOnOrBefore(addDays(due, -3), new Set());
  const stopped = (await seedCustomer(t.db, w.branchId, 'Stopped Customer')).id;
  const optOut = (await seedCustomer(t.db, w.branchId, 'Opted Out')).id;
  await bookedLoan(t.db, w, { daysAgo: 10, customerId: stopped });
  await bookedLoan(t.db, w, { daysAgo: 10, customerId: optOut });
  others = { stopped, optOut };
  let n = 0;
  for (const c of [w.customerId, stopped, optOut]) {
    await t.db.insert(customerPhones).values({ customerId: c, phone: `98765432${String(++n).padStart(2, '0')}`, phoneHash: String(n).repeat(64), isPrimary: true, whatsapp: true });
  }
  await assignCustomers(t.db, w.oh.actor, { customerIds: [w.customerId, stopped, optOut], collectorStaffId: col.id });
  await addStop(t.db, w.md.actor, { cid: (await t.db.execute(sql`SELECT cid FROM customers WHERE id = ${stopped}`)).rows[0]!.cid as string, reason: 'COURT_CASE' });
  await addStop(t.db, w.oh.actor, { cid: (await t.db.execute(sql`SELECT cid FROM customers WHERE id = ${optOut}`)).rows[0]!.cid as string, reason: 'WHATSAPP_OPT_OUT' });
});
afterAll(async () => { await t.drop(); });

describe('templates (MD-approved; allowed fields only)', () => {
  it('without an approved template nothing is queued (except call-instead) and the MD is told', async () => {
    const r = await buildReminders(t.db, at(day));
    expect(r).toMatchObject({ queued: 0, templateMissing: 1, callInstead: 1, stopped: 1 });
    const [item] = await t.db.select().from(actionItems).where(eq(actionItems.kind, 'reminders.templateMissing'));
    expect(item).toMatchObject({ assigneeRole: 'MD', doneAt: null, dedupeKey: 'reminders.templateMissing:BEFORE_DUE:ta' });
  });
  it('a field outside the list is refused; only an MD approves (the DB too)', async () => {
    await expect(saveTemplateDraft(t.db, w.md.actor, { kind: 'BEFORE_DUE', language: 'ta', body: 'Gold {weight} grams, {amount} due' })).rejects.toBeInstanceOf(ValidationError);
    const [draft] = await t.db.select().from(messageTemplates).where(and(eq(messageTemplates.kind, 'BEFORE_DUE'), eq(messageTemplates.language, 'ta')));
    await expect(approveTemplate(t.db, w.oh.actor, draft!.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(t.db.execute(sql`UPDATE message_templates SET status = 'APPROVED', approved_by = ${w.oh.id}, approved_at = now() WHERE id = ${draft!.id}`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/only an MD/) } });
    await expect(t.db.execute(sql`UPDATE message_templates SET body = 'x' WHERE id = ${draft!.id}`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never changes/) } });
    await approveTemplate(t.db, w.md.actor, draft!.id);
    expect((await t.db.select().from(actionItems).where(eq(actionItems.kind, 'reminders.templateMissing')))[0]!.doneAt).not.toBeNull();
  });
});

describe('the queue', () => {
  it('Tamil text; the amount equals loanDues at the due date to the paisa; one per customer per day', async () => {
    const r = await buildReminders(t.db, at(day));
    expect(r.queued).toBe(1);
    const [rem] = await t.db.select().from(reminders).where(and(eq(reminders.customerId, w.customerId), eq(reminders.businessDate, day)));
    const expected = (await loanDues(t.db, loanId, due)).due.reduce((a, d) => a + d.paise, 0n);
    expect(rem).toMatchObject({ kinds: ['BEFORE_DUE'], amountPaise: expected, language: 'ta', callInstead: false });
    expect(rem!.upiLink).toMatch(/^upi:\/\/pay\?pa=.+&am=\d+\.\d{2}&cu=INR/);
    expect(rem!.message).toContain(rem!.upiLink!);
    expect(rem!.message).toContain('அன்புள்ள Kumar Selvam');
    expect(rem!.message).toContain('Collector One');
    expect(rem!.message).not.toMatch(/[{}]/);
    expect(await buildReminders(t.db, at(day, '09:00'))).toMatchObject({ queued: 0 });
  });
  it('the collector sees their own queue; only today\'s can be sent', async () => {
    const q = await reminderQueue(t.db, col.actor, { date: day }, at(day));
    expect(q.upiMissing).toBe(false);
    expect(q.rows.map((r) => r.customerName).sort()).toEqual(['Kumar Selvam', 'Opted Out']);
    const mine = q.rows.find((r) => r.customerName === 'Kumar Selvam')!;
    await expect(markReminderSent(t.db, col.actor, mine.id, at(day, '10:00'))).rejects.toBeInstanceOf(ConflictError); // not today (test clock)
  });
  it('unsent reminders carry to tomorrow and the next build brings them back first', async () => {
    expect(await carryReminders(t.db, at(day, '23:55'))).toEqual({ carried: 2 });
    await buildReminders(t.db, at(addDays(day, 1)));
    const next = await t.db.select().from(reminders).where(eq(reminders.businessDate, addDays(day, 1)));
    expect(next.map((r) => r.carriedFrom)).toEqual([day, day]);
  });
});
