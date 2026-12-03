// Stage 5 · E — smoke test (lean mode): an opening takeover recorded by Accounts, refused for the recorder, confirmed by
// the OH → takeover PAID (is_opening), money at risk from the real payment date, receivable posted once; intelligence
// counts it; export audited; others refused.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog, customers, eq, goldLots, moneyAtRisk, sql, takeovers } from '@mmgc/db';
import { custodyConsistencyViolations, ensureCounterLocation } from '@mmgc/custody';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, custodyPhotoS3Key, todayIST } from '@mmgc/domain';
import { ForbiddenError, ValidationError, newDeviceId } from '@mmgc/platform';
import { makeStaff, seedConcern, saveStage5TestSettings, type TestStaff } from '@mmgc/platform/testing';
import { addLender, approveLender } from './lenders';
import { confirmOpeningTakeover, listOpeningTakeovers, recordOpeningTakeover, rejectOpeningTakeover } from './openings';
import { intelligenceTakeovers, takeoverIntelligence } from './intelligence';
import { exportTakeoverIntelligence } from './intelligence-export';
import './index';

let t: TestDb;
let ops: TestStaff; let oh: TestStaff; let md: TestStaff; let acc1: TestStaff;
let concernId: string; let lenderId: string;

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  acc1 = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  concernId = (await seedConcern(t.db, 'GRC')).id;
  await saveStage5TestSettings(t.db, md.id);
  ({ lenderId } = await addLender(t.db, ops.actor, { kind: 'BANK', name: 'Old Bank', branchName: 'Main', town: 'Salem', contactPhone: null, isSource: true, isNewLender: false, usualReleaseHours: 2 }));
  await approveLender(t.db, oh.actor, { lenderId, version: 1 });
});
afterAll(async () => { await t.drop(); });

const customer = async (n: string) => (await t.db.insert(customers).values({ cid: `CID5${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`, branchId: ops.actor.branchId, fullName: n, nameNormalised: n.toLowerCase(), riskFlags: [] }).returning())[0]!.id;

describe('track E', () => {
  it('opening: Accounts record, the OH confirms → takeover PAID, money at risk from the paid date, receivable once', async () => {
    const customerId = await customer('Open One');
    const paidOn = addDays(todayIST(), -10);
    const { openingId } = await recordOpeningTakeover(t.db, acc1.actor, {
      customerId, branchId: ops.actor.branchId, concernId, paidOn, goldPlace: 'AT_LENDER',
      lines: [{ lenderId, lenderLoanNo: 'OB-1', paidPaise: '3000000', grossMg: 9_000 }, { lenderId, lenderLoanNo: 'OB-2', paidPaise: '2000000', grossMg: null }],
    });
    await expect(recordOpeningTakeover(t.db, acc1.actor, { customerId, branchId: ops.actor.branchId, concernId, paidOn, goldPlace: 'AT_LENDER', lines: [{ lenderId, lenderLoanNo: 'X', paidPaise: '100', grossMg: null }] })).rejects.toThrow('already');
    await expect(confirmOpeningTakeover(t.db, ops.actor, { openingId, version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    const { takeoverId } = await confirmOpeningTakeover(t.db, oh.actor, { openingId, version: 1 });
    expect((await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId)))[0]).toMatchObject({ status: 'PAID', isOpening: true });
    const [m] = await t.db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, takeoverId));
    expect(m).toMatchObject({ status: 'OPEN', amountPaise: 5_000_000n });
    expect(todayIST(m!.openedAt)).toBe(paidOn);
    const rec = await t.db.execute(sql`SELECT takeover_receivable_paise(${takeoverId}) AS b`);
    expect(String((rec.rows[0] as { b: string }).b)).toBe('5000000');
    expect((await listOpeningTakeovers(t.db, oh.actor)).find((r) => r.id === openingId)?.status).toBe('CONFIRMED');
  });
  it('opening: the OH rejects with a reason; gold with MMGC but without the gross weights is refused at confirm', async () => {
    const { openingId } = await recordOpeningTakeover(t.db, acc1.actor, { customerId: await customer('Open Two'), branchId: ops.actor.branchId, concernId, paidOn: todayIST(), goldPlace: 'WITH_MMGC', lines: [{ lenderId, lenderLoanNo: 'OB-3', paidPaise: '100000', grossMg: null }] });
    await expect(confirmOpeningTakeover(t.db, oh.actor, { openingId, version: 1 })).rejects.toBeInstanceOf(ValidationError);
    await rejectOpeningTakeover(t.db, oh.actor, { openingId, version: 1, reason: 'Keep it on paper' });
    expect((await listOpeningTakeovers(t.db, acc1.actor)).find((r) => r.id === openingId)?.status).toBe('REJECTED');
  });
  it('intelligence counts the opening takeover; export audited; Operations refused', async () => {
    const r = await takeoverIntelligence(t.db, md.actor, {});
    // One takeover (the confirmed opening): 2 lines of Old Bank, ₹30,000 + ₹20,000; per gram only on the line with both
    // weight and closing: 3 000 000 × 1000 / 9 000 = 333 333 paise.
    expect(r.byLender).toEqual([expect.objectContaining({ lenderName: 'Old Bank', takeovers: 1, amountPaise: 5_000_000n, loanPerGramPaise: 333_333n })]);
    expect(r.takeoverToLoanBps).toBe(0);
    expect(r.enquiryToTakeoverBps).toBe(10_000);
    // Drill-down: the takeovers behind the lender's count (and nothing for an unknown key or another month).
    const drilled = await intelligenceTakeovers(t.db, md.actor, {}, { by: 'LENDER', key: lenderId });
    expect(drilled).toEqual([expect.objectContaining({ amountPaise: 5_000_000n, customerName: 'Open One' })]);
    expect(await intelligenceTakeovers(t.db, md.actor, {}, { by: 'MONTH', key: '1999-01' })).toEqual([]);
    expect(await intelligenceTakeovers(t.db, md.actor, {}, { by: 'BRANCH', key: 'not-a-uuid' })).toEqual([]);
    await expect(takeoverIntelligence(t.db, ops.actor, {})).rejects.toBeInstanceOf(ForbiddenError);
    const x = await exportTakeoverIntelligence(t.db, md.actor, {});
    expect(x.bytes.byteLength).toBeGreaterThan(1000);
    expect((await t.db.select().from(auditLog).where(eq(auditLog.action, 'takeover.intelligence_exported')))).toHaveLength(1);
  });
  it('opening, gold already WITH_MMGC: the confirming OH registers its takeover lot (place, photos) → COLLECTED, waiting for re-appraisal', async () => {
    const customerId = await customer('Open Three');
    const { openingId } = await recordOpeningTakeover(t.db, acc1.actor, { customerId, branchId: ops.actor.branchId, concernId, paidOn: addDays(todayIST(), -3), goldPlace: 'WITH_MMGC', lines: [{ lenderId, lenderLoanNo: 'OB-4', paidPaise: '400000', grossMg: 12_000 }] });
    const ohDevice = { ...oh.actor, deviceId: newDeviceId() };
    await expect(confirmOpeningTakeover(t.db, ohDevice, { openingId, version: 1 })).rejects.toThrow('where the gold is kept');
    const counter = await ensureCounterLocation(t.db, ops.actor.branchId);
    const plannedLot = crypto.randomUUID();
    const photoKeys = [custodyPhotoS3Key(plannedLot, openingId, crypto.randomUUID(), 'image/jpeg')];
    const { takeoverId } = await confirmOpeningTakeover(t.db, ohDevice, { openingId, version: 1, locationId: counter.id, photoKeys });
    const [tk] = await t.db.select().from(takeovers).where(eq(takeovers.id, takeoverId));
    expect(tk).toMatchObject({ status: 'COLLECTED', goldLotId: plannedLot, isOpening: true });
    expect((await t.db.select().from(goldLots).where(eq(goldLots.id, plannedLot)))[0]).toMatchObject({ ownerKind: 'TAKEOVER', location: 'COUNTER', referenceGrossMg: 12_000, customerId });
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});
