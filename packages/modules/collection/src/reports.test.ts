// Stage 6 · F — reports on a real database: ageing puts each unpaid month in its own group (engine amounts); a collector sees
// only their own loans; performance credits a payment to the collector at payment time; targets; the export is audited.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog, eq } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { AGEING_BUCKETS, addDays, todayIST } from '@mmgc/domain';
import { overdueItems, takePayment } from '@mmgc/lending';
import { bookedLoan, confirmedPayment, seedCustomer, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ForbiddenError } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { assignCustomers } from './lists';
import { collectorPerformance, exportCollectionReport, overdueAgeing, setTarget } from './reports';

let t: TestDb;
let w: PaymentsWorld;
let c1: TestStaff;
let c2: TestStaff;
let loanId: string;
let otherLoan: string;
const today = todayIST();

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  [c1, c2] = await Promise.all([makeStaff(t.db, { roles: ['COLLECTION'], name: 'Anbu' }), makeStaff(t.db, { roles: ['COLLECTION'], name: 'Bala' })]);
  ({ loanId } = await bookedLoan(t.db, w, { daysAgo: 100 }));
  const oc = (await seedCustomer(t.db, w.branchId, 'Selvi Murugan')).id;
  otherLoan = (await bookedLoan(t.db, w, { daysAgo: 100, customerId: oc })).loanId;
  await assignCustomers(t.db, w.oh.actor, { customerIds: [w.customerId], collectorStaffId: c1.id });
  await assignCustomers(t.db, w.oh.actor, { customerIds: [oc], collectorStaffId: c2.id });
});
afterAll(async () => { await t.drop(); });

describe('overdue ageing', () => {
  it('each unpaid month sits in its own age group; totals add up; amounts are the engine\'s', async () => {
    const r = await overdueAgeing(t.db, w.md.actor);
    const row = r.rows.find((x) => x.loanId === loanId)!;
    const items = (await overdueItems(t.db, loanId, today)).items;
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect(row.totalPaise).toBe(items.reduce((a, i) => a + i.unpaidPaise, 0n));
    expect(AGEING_BUCKETS.filter((b) => row.buckets[b] > 0n).length).toBeGreaterThanOrEqual(3);
    expect(r.totals.total).toBe(r.rows.reduce((a, x) => a + x.totalPaise, 0n));
  });
  it('a collector sees only their own; filters by collector', async () => {
    expect((await overdueAgeing(t.db, c1.actor)).rows.map((x) => x.loanId)).toEqual([loanId]);
    expect((await overdueAgeing(t.db, w.md.actor, { collectorStaffId: c2.id })).rows.map((x) => x.loanId)).toEqual([otherLoan]);
    await expect(overdueAgeing(t.db, w.ops.actor)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('collector performance', () => {
  it('a payment counts for the collector at payment time; due = arrears at start + fell due; target shown', async () => {
    await takePayment(t.db, w.ops.actor, await confirmedPayment(t.db, w, w.ops.actor, loanId, 300_000n));
    await assignCustomers(t.db, w.oh.actor, { customerIds: [w.customerId], collectorStaffId: c2.id }); // moved after the payment
    const month = today.slice(0, 7);
    await setTarget(t.db, w.oh.actor, { collectorStaffId: c1.id, month, amountPaise: '1000000' });
    const r = await collectorPerformance(t.db, w.md.actor, { from: `${month}-01`, to: today });
    const a = r.rows.find((x) => x.collectorName === 'Anbu')!;
    expect(a).toMatchObject({ collectedPaise: 300_000n, targetPaise: 1_000_000n });
    expect(r.rows.find((x) => x.collectorName === 'Bala')!.duePaise).toBeGreaterThan(0n);
    expect((await collectorPerformance(t.db, c1.actor, { from: `${month}-01`, to: today })).rows.map((x) => x.collectorName)).toEqual(['Anbu']);
  });
  it('exports are audited and scoped', async () => {
    const labels = { sheet: 'Ageing', columns: {}, buckets: { D0_30: '0–30', D31_60: '31–60', D61_90: '61–90', D90_PLUS: '90+' }, total: 'Total' };
    const x = await exportCollectionReport(t.db, c1.actor, { kind: 'AGEING', labels });
    expect(x.fileName).toBe(`overdue-ageing-${today}.xlsx`);
    expect(x.bytes.byteLength).toBeGreaterThan(1000);
    const p = await exportCollectionReport(t.db, w.md.actor, { kind: 'PERFORMANCE', from: addDays(today, -6), to: today, labels });
    expect(p.fileName).toContain('collector-performance');
    expect((await t.db.select().from(auditLog).where(eq(auditLog.action, 'collection.reportExported'))).map((a) => a.actorStaffId).sort()).toEqual([c1.id, w.md.id].sort());
  });
});
