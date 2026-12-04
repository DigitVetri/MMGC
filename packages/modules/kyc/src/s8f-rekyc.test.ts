// Stage 8 · F on a real database: re-KYC needs the MD's refresh periods; risk set by Compliance with a reason gives the next
// due date (last KYC + months); the job raises one item 30 days before; recording the re-KYC moves the date on and closes it.
// A death is reported by front staff and confirmed by the OH (another person); then no re-KYC items. Rows never change.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, customerKycReviews, customers, eq } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, addMonthsIso, todayIST } from '@mmgc/domain';
import { ForbiddenError, TwoPersonViolation, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { confirmCustomerDeath, isCustomerDeceased, recordRekyc, rekycList, reportCustomerDeath, runRekycDue, setCustomerRisk } from './index';

let t: TestDb;
let comp: TestStaff; let ops: TestStaff; let oh: TestStaff; let md: TestStaff;
let a: string; let b: string;
const today = todayIST();

beforeAll(async () => {
  t = await createTestDb();
  const branchId = (await seedBranch(t.db)).id;
  [comp, ops, oh, md] = await Promise.all([
    makeStaff(t.db, { roles: ['COMPLIANCE'], name: 'Compliance One' }), makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops One' }),
    makeStaff(t.db, { roles: ['OH', 'OPERATIONS'], name: 'OH One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD One' }),
  ]);
  const old = new Date(Date.parse(`${addDays(addMonthsIso(today, -23), -5)}T06:00:00Z`)); // KYC'd 23 months and 5 days ago
  [a, b] = (await t.db.insert(customers).values([
    { cid: 'CID99900001', branchId, fullName: 'Customer A', nameNormalised: 'customer a', createdAt: old },
    { cid: 'CID99900002', branchId, fullName: 'Customer B', nameNormalised: 'customer b', createdAt: old },
  ] as never).returning()).map((c) => c.id) as [string, string];
}, 120_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 8 · F — re-KYC and deceased borrowers', () => {
  it('months add to the calendar (31st → the month\'s last day)', () => {
    expect([addMonthsIso('2026-01-31', 1), addMonthsIso('2024-02-29', 12), addMonthsIso('2026-11-15', 24)]).toEqual(['2026-02-28', '2025-02-28', '2028-11-15']);
  });

  it('risk needs the MD\'s periods; Compliance only; the due date counts from the last KYC; the job raises one item', async () => {
    await expect(setCustomerRisk(t.db, comp.actor, { customerId: a, level: 'HIGH', reason: 'Cash heavy' })).rejects.toThrow(/An MD must set how often/);
    await updateSetting(t.db, md.actor, 'kyc.refresh', { monthsByRisk: { LOW: 120, MEDIUM: 96, HIGH: 24 } });
    await expect(setCustomerRisk(t.db, ops.actor, { customerId: a, level: 'HIGH', reason: 'Cash heavy' })).rejects.toBeInstanceOf(ForbiddenError);
    const r = await setCustomerRisk(t.db, comp.actor, { customerId: a, level: 'HIGH', reason: 'Large cash repayments' });
    expect(r.nextDueDate).toBe(addMonthsIso(addDays(addMonthsIso(today, -23), -5), 24)); // within 30 days
    await setCustomerRisk(t.db, comp.actor, { customerId: b, level: 'LOW', reason: 'Salaried, small loans' });
    expect(await runRekycDue(t.db, today)).toEqual({ items: 1 });
    expect(await runRekycDue(t.db, today)).toEqual({ items: 0 });
    const list = await rekycList(t.db, md.actor);
    expect(list.rows.map((x) => x.cid)).toEqual(['CID99900001', 'CID99900002']);
    expect(list.withoutRisk).toBe(0);
  });

  it('recording the re-KYC moves the date on by the level\'s months and closes the item; reviews never change', async () => {
    const r = await recordRekyc(t.db, comp.actor, { customerId: a, note: 'Self-declaration and fresh photo collected' });
    expect(r.nextDueDate).toBe(addMonthsIso(today, 24));
    const items = await t.db.select().from(actionItems).where(eq(actionItems.kind, 'compliance.rekycDue'));
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.doneAt !== null)).toBe(true);
    await expect(t.db.delete(customerKycReviews).where(eq(customerKycReviews.customerId, a))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never changed/) } });
  });

  it('a death: reported by front staff, confirmed by the OH (not the reporter); then no re-KYC item', async () => {
    await expect(reportCustomerDeath(t.db, md.actor, { customerId: b, diedOn: addDays(today, -3), note: 'Son informed at the counter' })).rejects.toBeInstanceOf(ForbiddenError);
    const { deathId } = await reportCustomerDeath(t.db, oh.actor, { customerId: b, diedOn: addDays(today, -3), note: 'Son informed at the counter' });
    await expect(reportCustomerDeath(t.db, ops.actor, { customerId: b, diedOn: addDays(today, -3), note: 'again' })).rejects.toThrow(/already recorded/);
    await expect(confirmCustomerDeath(t.db, oh.actor, { deathId })).rejects.toBeInstanceOf(TwoPersonViolation);
    expect(await isCustomerDeceased(t.db, b)).toBe(false);
    const oh2 = await makeStaff(t.db, { roles: ['OH'], name: 'OH Two' });
    await confirmCustomerDeath(t.db, oh2.actor, { deathId });
    expect(await isCustomerDeceased(t.db, b)).toBe(true);
    await setCustomerRisk(t.db, comp.actor, { customerId: b, level: 'HIGH', reason: 'Re-check estate' });
    expect(await runRekycDue(t.db, addDays(today, 40 * 30))).toEqual({ items: 1 }); // only A, years ahead; B is deceased
  });
});
