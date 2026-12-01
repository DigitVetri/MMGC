// Track B: running a surprise audit through the kernel (real DB) — AUDIT_WEIGH never moves the lot, a mismatch beyond
// the tolerance (0 mg while unset) freezes it (AUDIT_MISMATCH), a lot not found freezes at once (AUDIT_MISSING) with the
// OH and MD items, two taps on one lot record it once, the second person countersigns on their own phone, and the
// completed report reveals the seed from which anyone re-derives the sample.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, custodyEvents, eq, goldLotFreezes, goldLots, isNull, lockerAuditItems, lockerAudits, settings } from '@mmgc/db';
import { createTestDb, insertTestGoldLot, moveTestGoldLot, type TestDb } from '@mmgc/db/testing';
import { auditSeedHash, custodyPhotoS3Key, type AuditSetting } from '@mmgc/domain';
import { ConflictError, ForbiddenError, type Actor } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  completeAudit, countersignAudit, getAudit, markAuditLotMissing, rederiveAuditSample, scheduleAuditsWith, startAudit, weighAuditLot,
  type AuditSampleSnapshot,
} from './audits';
import { custodyConsistencyViolations } from './core';
import { createLocation } from './locations';

let t: TestDb;
let md: TestStaff;
let oh: TestStaff;
let compliance: TestStaff;
let locker: TestStaff;
let branchId: string;
let lockerId: string;
let lotSeq = 720_000;
const dev = (s: TestStaff, d: string): Actor => ({ ...s.actor, deviceId: `device-${d}-0000000000000000` });
/** Every lot of each locker: LOTS_PER_LOCKER 50 (more than the locker holds) → n = min(lots, max(50, 0)) = all. */
const SETTING: AuditSetting = {
  frequency: 'WEEKLY', sample: { kind: 'LOTS_PER_LOCKER', value: 50, minimumLots: 0 }, startWindow: { from: '09:00', to: '18:00' },
  completeWithinHours: 8, secondPersonRoles: ['COMPLIANCE'],
};
const photo = (lotId: string, itemId: string) => [custodyPhotoS3Key(lotId, itemId, randomUUID(), 'image/jpeg')];

async function lotInLocker() {
  const lot = await insertTestGoldLot(t.db, { lotNo: `LOT${++lotSeq}`, ownerKind: 'STOCK', branchId, referenceGrossMg: 10_250, referenceNetMg: 10_000 },
    { holderStaffId: md.id });
  await moveTestGoldLot(t.db, lot.id, { locationId: lockerId, staffId: locker.id }, { giverStaffId: md.id });
  return lot.id;
}
async function startedAudit(weekStartUtc: string, idSuffix: number) {
  const auditId = `00000000-0000-4000-8000-${String(idSuffix).padStart(12, '0')}`;
  const r = await scheduleAuditsWith(t.db, new Date(weekStartUtc), { randomInt: () => 0, newAuditId: () => auditId });
  expect(r.created).toBe(1);
  const d = await startAudit(t.db, dev(locker, 'lk'), { auditId });
  return d;
}
const itemFor = (d: Awaited<ReturnType<typeof startedAudit>>, lotId: string) => d.items!.find((i) => i.lotId === lotId)!;

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db, 'HO')).id;
  md = await makeStaff(t.db, { roles: ['MD'] });
  oh = await makeStaff(t.db, { roles: ['OH'] });
  compliance = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
  locker = await makeStaff(t.db, { roles: ['LOCKER'] });
  lockerId = (await createLocation(t.db, md.actor, { branchId, code: 'L1', name: 'Locker 1' })).locationId;
  await t.db.insert(settings).values({ key: 'custody.audit', version: 1, value: SETTING });
});
afterAll(async () => { await t.drop(); });

describe('an audit run', () => {
  let a: Awaited<ReturnType<typeof startedAudit>>;
  let lot1: string;
  let lot2: string;
  beforeAll(async () => {
    lot1 = await lotInLocker();
    lot2 = await lotInLocker();
    a = await startedAudit('2026-11-10T04:30:00Z', 1); // Tue 10 Nov 2026, 10:00 IST (2026-W46)
  });

  it('a matching weigh is an AUDIT_WEIGH that does not move the lot (tolerance unset → 0 mg)', async () => {
    const r = await weighAuditLot(t.db, dev(locker, 'lk'), { auditItemId: itemFor(a, lot1).id, weighedGrossGrams: '10.250', photoKeys: photo(lot1, itemFor(a, lot1).id) });
    expect(r).toMatchObject({ differenceMg: 0, withinTolerance: true, frozen: false, freezeId: null, seq: 3 });
    const [ev] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.id, r.eventId));
    expect(ev).toMatchObject({ kind: 'AUDIT_WEIGH', auditItemId: itemFor(a, lot1).id, fromLocationId: lockerId, toLocationId: lockerId, recordedBy: locker.id });
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, lot1));
    expect(lot).toMatchObject({ location: 'LOCKER', locationId: lockerId, holderStaffId: locker.id, lastEventSeq: 3, frozen: false });
    const [item] = await t.db.select().from(lockerAuditItems).where(eq(lockerAuditItems.id, itemFor(a, lot1).id));
    expect(item).toMatchObject({ result: 'MATCH', eventId: r.eventId, recordedBy: locker.id });
  });

  it('only the auditor, on the phone the audit was started on, records lots; a photo key of another scope is refused', async () => {
    const it2 = itemFor(a, lot2);
    await expect(weighAuditLot(t.db, dev(oh, 'oh'), { auditItemId: it2.id, weighedGrossGrams: '10.250', photoKeys: photo(lot2, it2.id) })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(weighAuditLot(t.db, dev(locker, 'other'), { auditItemId: it2.id, weighedGrossGrams: '10.250', photoKeys: photo(lot2, it2.id) }))
      .rejects.toThrow(/phone you started the audit on/);
    await expect(weighAuditLot(t.db, dev(locker, 'lk'), { auditItemId: it2.id, weighedGrossGrams: '10.250', photoKeys: photo(lot2, itemFor(a, lot1).id) }))
      .rejects.toThrow(/Take the photos again/);
  });

  it('50 mg light → MISMATCH and the lot freezes in the same transaction (AUDIT_MISMATCH, OH + MD told); two taps record it once', async () => {
    const it2 = itemFor(a, lot2);
    // 10.200 g weighed − 10.250 g reference = −50 mg; |−50| > 0 mg tolerance → freeze.
    const body = { auditItemId: it2.id, weighedGrossGrams: '10.200', photoKeys: photo(lot2, it2.id) };
    const [x, y] = await Promise.allSettled([weighAuditLot(t.db, dev(locker, 'lk'), body), weighAuditLot(t.db, dev(locker, 'lk'), body)]);
    const ok = [x, y].filter((p) => p.status === 'fulfilled');
    const no = [x, y].filter((p) => p.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(no[0]!.reason).toBeInstanceOf(ConflictError);
    const r = (ok[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof weighAuditLot>>>).value;
    expect(r).toMatchObject({ differenceMg: -50, withinTolerance: false, frozen: true, freezeId: expect.any(String) });
    const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot2));
    expect(f).toMatchObject({ cause: 'AUDIT_MISMATCH', auditItemId: it2.id, eventId: r.eventId, differenceMg: -50 });
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, lot2));
    expect(lot).toMatchObject({ frozen: true, location: 'LOCKER', locationId: lockerId });
    const frozenItems = await t.db.select().from(actionItems).where(eq(actionItems.kind, 'custody.lotFrozen'));
    expect(frozenItems.map((i) => i.assigneeRole).sort()).toEqual(['MD', 'OH']);
    const [item] = await t.db.select().from(lockerAuditItems).where(eq(lockerAuditItems.id, it2.id));
    expect(item!.result).toBe('MISMATCH');
  });

  it('the last lot moves the audit to AWAITING_COUNTERSIGN and tells the chosen second person (Compliance)', async () => {
    const [row] = await t.db.select().from(lockerAudits).where(eq(lockerAudits.id, a.id));
    expect(row!.status).toBe('AWAITING_COUNTERSIGN');
    const items = await t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'custody.auditToCountersign'), isNull(actionItems.doneAt)));
    expect(items.map((i) => i.assigneeRole)).toEqual(['COMPLIANCE']);
    await expect(completeAudit(t.db, compliance.actor, { auditId: a.id })).rejects.toThrow(/must countersign/);
  });

  it('countersign: only the MD-chosen role (Compliance here, not the OH), on their own phone; then complete reveals the seed', async () => {
    await expect(countersignAudit(t.db, dev(oh, 'oh'), { auditId: a.id })).rejects.toThrow(/Compliance/);
    await expect(countersignAudit(t.db, { ...compliance.actor, deviceId: 'device-lk-0000000000000000' }, { auditId: a.id })).rejects.toThrow(/your own phone/);
    await countersignAudit(t.db, dev(compliance, 'cp'), { auditId: a.id });
    const d = await completeAudit(t.db, dev(compliance, 'cp'), { auditId: a.id });
    expect(d).toMatchObject({ status: 'COMPLETED', secondPersonName: expect.any(String) });
    expect(d.items!.every((i) => i.countersigned)).toBe(true);
    expect(d.items!.map((i) => [i.lotId, i.result, i.differenceMg]).sort()).toEqual([[lot1, 'MATCH', 0], [lot2, 'MISMATCH', -50]].sort());
    expect(auditSeedHash(d.seed!)).toBe(d.seedHash);
    const [row] = await t.db.select().from(lockerAudits).where(eq(lockerAudits.id, a.id));
    expect(rederiveAuditSample(row!.sampleRule as AuditSampleSnapshot, d.seed!).sort()).toEqual([lot1, lot2].sort());
    const [report] = await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.auditReport:${a.id}`));
    expect(report).toMatchObject({ kind: 'custody.auditReport', assigneeRole: 'MD' });
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'custody.auditToCountersign'), isNull(actionItems.doneAt)))).toHaveLength(0);
    expect((await getAudit(t.db, locker.actor, a.id)).seed).toBe(d.seed);
  });
});

describe('a lot not found', () => {
  it('MISSING: the lot freezes at once (AUDIT_MISSING), the OH and the MDs are told; a frozen lot can still be audit-weighed', async () => {
    const lot3 = await lotInLocker();
    const frozenBefore = (await t.db.select().from(goldLots).where(eq(goldLots.frozen, true))).map((l) => l.id);
    const a = await startedAudit('2026-11-17T04:30:00Z', 2); // 2026-W47
    const missing = itemFor(a, lot3);
    await expect(markAuditLotMissing(t.db, dev(locker, 'lk'), { auditItemId: missing.id, note: '' }))
      .rejects.toMatchObject({ fieldErrors: { note: expect.stringMatching(/Say where you looked/) } });
    const r = await markAuditLotMissing(t.db, dev(locker, 'lk'), { auditItemId: missing.id, note: 'Not in locker 1 or the strong room' });
    const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.id, r.freezeId));
    expect(f).toMatchObject({ lotId: lot3, cause: 'AUDIT_MISSING', auditItemId: missing.id, eventId: null });
    const items = await t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'custody.lotFrozen'), eq(actionItems.entityId, lot3)));
    expect(items.map((i) => i.assigneeRole).sort()).toEqual(['MD', 'OH']);
    const [item] = await t.db.select().from(lockerAuditItems).where(eq(lockerAuditItems.id, missing.id));
    expect(item).toMatchObject({ result: 'MISSING', note: 'Not in locker 1 or the strong room', eventId: null });
    // The lot frozen by the last audit is weighed again (AUDIT_WEIGH is allowed on a frozen lot); still light → MISMATCH, no second freeze.
    const again = itemFor(a, frozenBefore[0]!);
    const w = await weighAuditLot(t.db, dev(locker, 'lk'), { auditItemId: again.id, weighedGrossGrams: '10.200', photoKeys: photo(frozenBefore[0]!, again.id) });
    expect(w).toMatchObject({ frozen: true, freezeId: null, differenceMg: -50 });
    expect(await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, frozenBefore[0]!))).toHaveLength(1);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});
