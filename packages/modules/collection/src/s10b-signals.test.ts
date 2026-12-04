// Stage 10 · B — risk signals: off until the MD turns them on; a finding stored once; routed (Collection does not see a
// Compliance signal, MDs see all); dismissed once with a reason. Plus the pure rules (odd hours, call-early score).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerPhones, riskSignals } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { callEarlyScore, isOddHour } from '@mmgc/domain';
import { bookedLoan, seedCustomer, setupPaymentsWorld, type PaymentsWorld } from '@mmgc/lending/testing/payments-world';
import { ConflictError, ForbiddenError, lookupHash, updateSetting } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { dismissRiskSignal, listRiskSignals, scanRiskSignals } from './risk-signals';

let t: TestDb; let w: PaymentsWorld; let md: TestStaff; let comp: TestStaff; let coll: TestStaff;

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPaymentsWorld(t.db);
  [md, comp, coll] = await Promise.all([makeStaff(t.db, { roles: ['MD'] }), makeStaff(t.db, { roles: ['COMPLIANCE'] }), makeStaff(t.db, { roles: ['COLLECTION'] })]);
  await bookedLoan(t.db, w, { daysAgo: 20 });
  const other = (await seedCustomer(t.db, w.branchId, 'Selvi Murugan')).id;
  const phone = '9876501234';
  await t.db.insert(customerPhones).values([w.customerId, other].map((customerId) => ({ customerId, phone, phoneHash: lookupHash('PHONE', phone) })));
});
afterAll(async () => { await t.drop(); });

describe('Stage 10 · B — risk signals', () => {
  it('pure rules', () => {
    expect([isOddHour('22:10', '21:00', '07:00'), isOddHour('06:59', '21:00', '07:00'), isOddHour('07:00', '21:00', '07:00'), isOddHour('13:00', '12:00', '14:00')]).toEqual([true, true, false, true]);
    expect(callEarlyScore({ BROKEN_PROMISE: true })).toEqual({ score: 1, factors: ['BROKEN_PROMISE'], list: false });
    expect(callEarlyScore({ BROKEN_PROMISE: true, RISK_BAND: true }).list).toBe(true);
  });

  it('off until on; stored once; routed; dismissed once', async () => {
    expect(await scanRiskSignals(t.db)).toEqual({ enabled: false, added: 0 });
    await updateSetting(t.db, md.actor, 'ai.riskSignals', { enabled: true });
    const r = await scanRiskSignals(t.db);
    expect(r.enabled).toBe(true);
    expect((await scanRiskSignals(t.db)).added).toBe(0);
    const phone = (await listRiskSignals(t.db, comp.actor)).find((s) => s.kind === 'SHARED_PHONE')!;
    expect(phone.details).toMatchObject({ customers: expect.arrayContaining([expect.stringMatching(/^CID/)]) });
    expect((await listRiskSignals(t.db, coll.actor)).some((s) => s.kind === 'SHARED_PHONE')).toBe(false);
    expect((await listRiskSignals(t.db, md.actor)).length).toBe((await t.db.select().from(riskSignals)).length);
    await expect(dismissRiskSignal(t.db, coll.actor, { id: phone.id, reason: 'Husband and wife' })).rejects.toBeInstanceOf(ForbiddenError);
    await dismissRiskSignal(t.db, comp.actor, { id: phone.id, reason: 'Husband and wife' });
    await expect(dismissRiskSignal(t.db, md.actor, { id: phone.id, reason: 'Husband and wife' })).rejects.toBeInstanceOf(ConflictError);
    expect((await listRiskSignals(t.db, comp.actor, { status: 'DISMISSED' })).map((s) => s.dismissReason)).toEqual(['Husband and wife']);
    await expect(t.db.delete(riskSignals)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never changes/) } });
  });
});
