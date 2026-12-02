// Track B: running a surprise audit through the kernel (real DB) — AUDIT_WEIGH never moves the lot, a mismatch beyond
// the tolerance (0 mg while unset) freezes it (AUDIT_MISMATCH), a lot not found freezes at once (AUDIT_MISSING) with the
// OH and MD items, two taps on one lot record it once, the second person countersigns on their own phone, and the
// completed report reveals the seed from which anyone re-derives the sample.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, auditLog, custodyEvents, custodyLocations, eq, goldLotFreezes, goldLots, isNull, lockerAuditItems, lockerAudits, settings } from '@mmgc/db';
import { createTestDb, insertTestGoldLot, moveTestGoldLot, type TestDb } from '@mmgc/db/testing';
import { auditSeedHash, custodyPhotoS3Key, type AuditSetting } from '@mmgc/domain';
import { ConflictError, ForbiddenError, createActionItem, type Actor } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  auditMovedLots, cancelAudit, completeAudit, countersignAudit, getAudit, markAuditLotMissing, markAuditLotMoved, rederiveAuditSample, scheduleAuditsWith, startAudit, weighAuditLot,
  type AuditSampleSnapshot,
} from './audits';
import { DEFAULT_AUDIT_REPORT_LABELS, auditPopulation, auditReportSheets, auditRunSheet, istDayLabel } from './b-audit-report';
import { custodyConsistencyViolations, freezeLotInTx } from './core';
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

describe('review fixes: moved lots, missing frozen lots, heavy side, cancel in progress', () => {
  let otherBranchLocker: string;
  beforeAll(async () => {
    const b2 = await seedBranch(t.db, 'RV2');
    otherBranchLocker = (await createLocation(t.db, md.actor, { branchId: b2.id, code: 'RL', name: 'Other branch locker' })).locationId;
  });

  it('I1: a sampled lot now in another branch\'s locker, or with a runner, is never audit-weighed here (nothing recorded; record it as moved)', async () => {
    const away = await lotInLocker();
    const runner = await lotInLocker();
    const a = await startedAudit('2026-10-06T04:30:00Z', 11); // 2026-W41
    await moveTestGoldLot(t.db, away, { locationId: otherBranchLocker, staffId: md.id }, { giverStaffId: locker.id });
    await moveTestGoldLot(t.db, runner, { staffId: oh.id }, { giverStaffId: locker.id });
    for (const lotId of [away, runner]) {
      const it1 = itemFor(a, lotId);
      await expect(weighAuditLot(t.db, dev(locker, 'lk'), { auditItemId: it1.id, weighedGrossGrams: '10.250', photoKeys: photo(lotId, it1.id) }))
        .rejects.toThrow(/has moved since the audit was planned .*record it as moved/);
      const [item] = await t.db.select().from(lockerAuditItems).where(eq(lockerAuditItems.id, it1.id));
      expect(item!.result).toBeNull();
      expect(await t.db.select().from(custodyEvents).where(and(eq(custodyEvents.lotId, lotId), eq(custodyEvents.kind, 'AUDIT_WEIGH')))).toHaveLength(0);
    }
    // Back to this branch's locker, so the later audits here sample one branch only (the test seam gives one audit id).
    await moveTestGoldLot(t.db, away, { locationId: lockerId, staffId: locker.id }, { giverStaffId: md.id });
  });

  it('MOVED (decision 1 Dec): a lot that left since planning is recorded MOVED with its last custody event — no freeze, the OH checks it', async () => {
    const away = await lotInLocker();
    const here = await lotInLocker();
    const a = await startedAudit('2026-09-29T04:30:00Z', 15); // 2026-W40
    await moveTestGoldLot(t.db, away, { staffId: oh.id }, { giverStaffId: locker.id }); // handed to a runner (the OH here)
    const itAway = itemFor(a, away);
    const itHere = itemFor(a, here);
    // "Not found" is for a lot whose record says it is here; MOVED for one recorded elsewhere — each refuses the other.
    await expect(markAuditLotMissing(t.db, dev(locker, 'lk'), { auditItemId: itAway.id, note: 'Looked everywhere' })).rejects.toThrow(/record it as moved/);
    await expect(markAuditLotMoved(t.db, dev(locker, 'lk'), { auditItemId: itHere.id })).rejects.toThrow(/in this branch by its record/);
    await expect(markAuditLotMoved(t.db, dev(oh, 'oh'), { auditItemId: itAway.id })).rejects.toBeInstanceOf(ForbiddenError);
    const r = await markAuditLotMoved(t.db, dev(locker, 'lk'), { auditItemId: itAway.id });
    const [lot] = await t.db.select().from(goldLots).where(eq(goldLots.id, away));
    const [last] = await t.db.select().from(custodyEvents).where(and(eq(custodyEvents.lotId, away), eq(custodyEvents.seq, lot!.lastEventSeq)));
    expect(r.movedEventId).toBe(last!.id);
    expect(last).toMatchObject({ toKind: 'STAFF', toStaffId: oh.id });
    const [item] = await t.db.select().from(lockerAuditItems).where(eq(lockerAuditItems.id, itAway.id));
    expect(item).toMatchObject({ result: 'MOVED', movedEventId: last!.id, eventId: null, recordedBy: locker.id });
    expect(lot!.frozen).toBe(false);
    expect(await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, away))).toHaveLength(0);
    const [check] = await t.db.select().from(actionItems).where(eq(actionItems.dedupeKey, `custody.auditLotMoved:${itAway.id}`));
    expect(check).toMatchObject({ kind: 'custody.auditLotMoved', assigneeRole: 'OH', branchId, href: `/custody/audits/${a.id}`, params: { lotNo: lot!.lotNo, ref: a.ref } });
    const [row] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'custody.audit_lot_moved'), eq(auditLog.entityId, a.id)));
    expect(row!.after).toMatchObject({ movedEventId: last!.id, toKind: 'STAFF', toStaffId: oh.id });
    // A second tap: already recorded.
    await expect(markAuditLotMoved(t.db, dev(locker, 'lk'), { auditItemId: itAway.id })).rejects.toBeInstanceOf(ConflictError);
    // The DB refuses a MOVED that does not name the lot's last event, or a lot that is still here.
    const raw = await t.db.update(lockerAuditItems).set({ result: 'MOVED', movedEventId: last!.id, recordedBy: locker.id, recordedAt: new Date() })
      .where(eq(lockerAuditItems.id, itHere.id)).then(() => '', (e: { cause?: Error }) => e.cause?.message ?? '');
    expect(raw).toMatch(/MOVED names the lot's last custody event/);
    // The rest of the sample is weighed; MOVED counts as recorded; the report lists the moved lot in its own section.
    for (const x of a.items!.filter((i) => i.id !== itAway.id)) {
      const [cur] = await t.db.select().from(lockerAuditItems).where(eq(lockerAuditItems.id, x.id));
      if (cur!.result) continue;
      const [g] = await t.db.select().from(goldLots).where(eq(goldLots.id, x.lotId));
      if (g!.location === 'LOCKER') await weighAuditLot(t.db, dev(locker, 'lk'), { auditItemId: x.id, weighedGrossGrams: '10.250', photoKeys: photo(x.lotId, x.id) });
      else await markAuditLotMoved(t.db, dev(locker, 'lk'), { auditItemId: x.id });
    }
    const [aw] = await t.db.select().from(lockerAudits).where(eq(lockerAudits.id, a.id));
    expect(aw!.status).toBe('AWAITING_COUNTERSIGN');
    await countersignAudit(t.db, dev(compliance, 'cp'), { auditId: a.id });
    const done = await completeAudit(t.db, dev(compliance, 'cp'), { auditId: a.id });
    expect(done.status).toBe('COMPLETED');
    const moved = await auditMovedLots(t.db, md.actor, a.id);
    const mine = moved.find((m) => m.itemId === itAway.id)!;
    expect(mine).toMatchObject({ lotNo: lot!.lotNo, sampledAt: 'Locker 1', toKind: 'STAFF', toLocationName: null, toStaffName: expect.any(String) });
    const sheets = auditReportSheets(done, await auditPopulation(t.db, md.actor, a.id), DEFAULT_AUDIT_REPORT_LABELS, moved);
    const cells = sheets[0]!.data.map((r) => r.map((c) => (c && typeof c === 'object' && 'value' in c ? String(c.value) : '')).join('|'));
    expect(cells).toContain('Moved since the audit was planned');
    // N1: the date is the lot's last custody event (it may be a later weigh, not the move), and is labelled so.
    expect(cells).toContain('Lot|Sampled in|Where it is now (custody record)|Last custody event');
    expect(cells.some((c) => c.startsWith(`${lot!.lotNo}|Locker 1|With `))).toBe(true);
    expect(cells.some((c) => c.startsWith(`${lot!.lotNo}|Locker 1|Moved since planned`))).toBe(true);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('I2: "Not found" on a lot that is already frozen records MISSING and alerts the OH and the MDs (not passed off as a new freeze)', async () => {
    const lot = await lotInLocker();
    const earlier = await t.db.transaction((tx) => freezeLotInTx(tx, md.actor, { lotId: lot, cause: 'STAFF_FLAG', note: 'Clasp looks different' }));
    const a = await startedAudit('2026-10-13T04:30:00Z', 12); // 2026-W42
    const it1 = itemFor(a, lot);
    const r = await markAuditLotMissing(t.db, dev(locker, 'lk'), { auditItemId: it1.id, note: 'Not in the locker or the strong room' });
    expect(r).toEqual({ freezeId: earlier.freezeId, alreadyFrozen: true });
    const [item] = await t.db.select().from(lockerAuditItems).where(eq(lockerAuditItems.id, it1.id));
    expect(item!.result).toBe('MISSING');
    const alerts = await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, lot), eq(actionItems.href, `/custody/audits/${a.id}`)));
    expect(alerts.map((x) => [x.kind, x.assigneeRole, x.dedupeKey]).sort()).toEqual([
      ['custody.lotFrozen', 'MD', `custody.auditMissing:${it1.id}:MD`], ['custody.lotFrozen', 'OH', `custody.auditMissing:${it1.id}:OH`],
    ]);
    const [row] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'custody.audit_lot_missing'), eq(auditLog.entityId, a.id)));
    expect(row!.after).toMatchObject({ freezeId: earlier.freezeId, alreadyFrozen: true });
    expect(await t.db.select().from(goldLotFreezes).where(and(eq(goldLotFreezes.lotId, lot), isNull(goldLotFreezes.unfrozenAt)))).toHaveLength(1);
  });

  it('heavy side: 10.300 g on a 10.250 g reference (+50 mg) is a MISMATCH and freezes, like the light side', async () => {
    const lot = await lotInLocker();
    const a = await startedAudit('2026-10-20T04:30:00Z', 13); // 2026-W43
    const it1 = itemFor(a, lot);
    // 10.300 g − 10.250 g = +50 mg; |+50| > 0 mg tolerance → AUDIT_MISMATCH freeze.
    const r = await weighAuditLot(t.db, dev(locker, 'lk'), { auditItemId: it1.id, weighedGrossGrams: '10.300', photoKeys: photo(lot, it1.id) });
    expect(r).toMatchObject({ differenceMg: 50, withinTolerance: false, frozen: true, freezeId: expect.any(String) });
    const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.id, r.freezeId!));
    expect(f).toMatchObject({ cause: 'AUDIT_MISMATCH', differenceMg: 50, auditItemId: it1.id });
  });

  it('cancelling an audit in progress closes its open items; lots it froze stay frozen', async () => {
    const lot = await lotInLocker();
    const a = await startedAudit('2026-10-27T04:30:00Z', 14); // 2026-W44
    const it1 = itemFor(a, lot);
    const w = await weighAuditLot(t.db, dev(locker, 'lk'), { auditItemId: it1.id, weighedGrossGrams: '10.200', photoKeys: photo(lot, it1.id) });
    await createActionItem(t.db, {
      kind: 'custody.auditOverdue', assigneeRole: 'OH', branchId, entityType: 'locker_audit', entityId: a.id, href: `/custody/audits/${a.id}`,
      params: { ref: a.ref }, dedupeKey: `custody.auditOverdue:${a.id}`,
    });
    await cancelAudit(t.db, md.actor, { auditId: a.id, reason: 'Auditor fell ill; a new audit will be run' });
    const open = await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, a.id), isNull(actionItems.doneAt)));
    expect(open).toHaveLength(0);
    const [l] = await t.db.select().from(goldLots).where(eq(goldLots.id, lot));
    expect(l!.frozen).toBe(true);
    expect(await t.db.select().from(goldLotFreezes).where(and(eq(goldLotFreezes.id, w.freezeId!), isNull(goldLotFreezes.unfrozenAt)))).toHaveLength(1);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('R1: a sampled lot moved within the branch (to the counter) since planning: the run sheet says where its record puts it now, and it is weighed there', async () => {
    const lotId = await lotInLocker();
    const a = await startedAudit('2026-09-22T04:30:00Z', 16); // 2026-W39
    const [counter] = await t.db.select({ id: custodyLocations.id, name: custodyLocations.name }).from(custodyLocations)
      .where(and(eq(custodyLocations.branchId, branchId), eq(custodyLocations.kind, 'COUNTER')));
    await moveTestGoldLot(t.db, lotId, { locationId: counter!.id, staffId: md.id }, { giverStaffId: locker.id }); // to the counter after planning
    const it1 = itemFor(a, lotId);
    expect(it1.locationName).toBe('Locker 1'); // the item keeps the sampled locker
    const sheet = await auditRunSheet(t.db, dev(locker, 'lk'), a.id);
    const row = sheet!.lots.find((l) => l.itemId === it1.id)!;
    // Still in this branch, so not MOVED — but the runner must not send the auditor to Locker 1.
    expect(row).toMatchObject({ movedTo: null, nowAt: { kind: 'COUNTER', locationName: counter!.name } });
    // Every other sampled lot is still where it was sampled: no nowAt.
    expect(sheet!.lots.filter((l) => l.nowAt !== null).map((l) => l.itemId)).toEqual([it1.id]);
    const r = await weighAuditLot(t.db, dev(locker, 'lk'), { auditItemId: it1.id, weighedGrossGrams: '10.250', photoKeys: photo(lotId, it1.id) });
    expect(r).toMatchObject({ differenceMg: 0, frozen: false });
    const [ev] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.id, r.eventId));
    expect(ev).toMatchObject({ kind: 'AUDIT_WEIGH', fromLocationId: counter!.id, toLocationId: counter!.id });
  });
});

describe('report dates', () => {
  it('istDayLabel uses the month names passed in (the route passes them from messages); IST day: 1 Dec 20:00 UTC = 2 Dec 01:30 IST', () => {
    const at = new Date('2026-12-01T20:00:00Z');
    expect(istDayLabel(at)).toBe('2 Dec 2026');
    expect(istDayLabel(at, ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'M11', 'M12'])).toBe('2 M12 2026');
  });
});
