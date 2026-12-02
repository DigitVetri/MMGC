// Stage 4 contracts (migrations 0020 + 0021): the custody guards at the database, as the table owner. The app user's
// grants on the new append-only tables are tested in apps/worker/src/ops/app-db-user.test.ts (catalogue-derived, 42501).
// The kernel (@mmgc/custody core.ts) is the only app writer; these tests write raw rows to prove the backstops.
import { randomBytes, createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { createTestDb, insertTestGoldLot, insertTestScheme, moveTestGoldLot, type TestDb } from './testing';
import type { DbOrTx, Tx } from './client';
import {
  appraisals, branches, concerns, counters, custodyEvents, custodyHandovers, custodyLocations, custodyOfflineActions, customers, goldLotChanges,
  goldLotFreezes, goldLotOpeningLines, goldLotOpenings, goldLotUnfreezeRequests, goldLots, importBatches, insurancePolicies, jewels, lockerAuditItems,
  lockerAudits, loans, requests, staff, staffRoles,
} from './schema';
import { isCheckViolation, isRaisedException, isUniqueViolation } from './errors';

let t: TestDb;
let branchId: string;
let branch2: string;
let counterId: string;
let lockerId: string;
let customerId: string;
let concernId: string;
let appraiser: string;
let locker1: string;
let locker2: string;
let runner: string;
let oh: string;
let oh2: string;
let md: string;
let compliance: string;
let scheme: { schemeId: string; schemeVersion: number };
let lotN = 800_000;
let hoN = 900_000; // clear of the custody.handover counter used by moveTestGoldLot
const DEV_A = 'device-aaaaaaaaaaaaaaaa';
const DEV_B = 'device-bbbbbbbbbbbbbbbb';
const PHOTO = ['vault/gold-lots/x/custody/y/1.jpg'];

const mkStaff = async (mobile: string, roles: string[], b = branchId) => {
  const [s] = await t.db.insert(staff).values({ name: `S${mobile}`, mobile, pinHash: 'x', branchId: b, department: 'OPERATIONS' }).returning();
  if (roles.length) await t.db.insert(staffRoles).values(roles.map((role) => ({ staffId: s!.id, role: role as 'OH' })));
  return s!.id;
};

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await t.db.insert(branches).values({ code: 'HO', name: 'Head Office' }).returning())[0]!.id;
  branch2 = (await t.db.insert(branches).values({ code: 'B2', name: 'Tiruppur' }).returning())[0]!.id;
  concernId = (await t.db.insert(concerns).values({ code: 'GRC', name: 'GRC' }).returning())[0]!.id;
  appraiser = await mkStaff('9000000301', ['APPRAISER']);
  locker1 = await mkStaff('9000000302', ['LOCKER']);
  locker2 = await mkStaff('9000000303', ['LOCKER']);
  runner = await mkStaff('9000000304', ['FIELD_RUNNER']);
  oh = await mkStaff('9000000305', ['OH']);
  oh2 = await mkStaff('9000000306', ['OH']);
  md = await mkStaff('9000000307', ['MD']);
  compliance = await mkStaff('9000000308', ['COMPLIANCE']);
  customerId = (await t.db.insert(customers).values({ cid: 'CID0001', branchId, fullName: 'Kumar', nameNormalised: 'kumar' }).returning())[0]!.id;
  counterId = (await t.db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, branchId), eq(custodyLocations.kind, 'COUNTER'))))[0]!.id;
  lockerId = (await t.db.insert(custodyLocations).values({ branchId, kind: 'LOCKER', code: 'L1', name: 'Locker 1', createdBy: md }).returning())[0]!.id;
  scheme = await insertTestScheme(t.db, concernId);
});
afterAll(async () => { await t.drop(); });

const newLot = (ref = { gross: 10_250, net: 10_000 }) =>
  insertTestGoldLot(t.db, { lotNo: `LOT${++lotN}`, ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: ref.gross, referenceNetMg: ref.net },
    { holderStaffId: appraiser });
const lotRow = async (id: string) => (await t.db.select().from(goldLots).where(eq(goldLots.id, id)))[0]!;

type Side = { kind: 'LOCATION' | 'STAFF'; locationId?: string | null; staffId: string | null };
/** A raw custody event + the lot moved to its to-side (what the kernel does), in `tx`. */
async function move(tx: Tx, lotId: string, from: Side, to: Side, o: {
  kind?: 'HANDOVER' | 'AUDIT_WEIGH' | 'VERIFICATION_WEIGH'; weighed?: number; handoverId?: string; auditItemId?: string; recordedBy?: string;
  device?: string; tolerance?: number; photoMismatch?: boolean; skipLotUpdate?: boolean;
} = {}) {
  const l = (await tx.select().from(goldLots).where(eq(goldLots.id, lotId)))[0]!;
  const weighed = o.weighed ?? l.referenceGrossMg;
  const tol = o.tolerance ?? 0;
  // A HANDOVER event is always the receipt of a hand-over (CHECK custody_events_links): start one when none is given.
  let handoverId = o.handoverId ?? null;
  const autoHandover = (o.kind ?? 'HANDOVER') === 'HANDOVER' && !handoverId;
  if (autoHandover) {
    const [h] = await tx.insert(custodyHandovers).values({
      ref: `HO${String(++hoN).padStart(6, '0')}`, lotId, purpose: 'TRANSFER', fromKind: from.kind, fromLocationId: from.locationId ?? null, fromStaffId: from.staffId!,
      toKind: to.kind, toLocationId: to.locationId ?? null, toStaffId: to.staffId, giverDeviceId: DEV_A, referenceGrossMg: l.referenceGrossMg, referenceNetMg: l.referenceNetMg,
    }).returning();
    handoverId = h!.id;
  }
  const [e] = await tx.insert(custodyEvents).values({
    lotId, seq: l.lastEventSeq + 1, kind: o.kind ?? 'HANDOVER', handoverId, auditItemId: o.auditItemId ?? null,
    fromKind: from.kind, fromLocationId: from.locationId ?? null, fromStaffId: from.staffId, toKind: to.kind, toLocationId: to.locationId ?? null, toStaffId: to.staffId,
    weighedGrossMg: weighed, weightSource: 'SCALE', referenceGrossMg: l.referenceGrossMg, referenceNetMg: l.referenceNetMg, differenceMg: weighed - l.referenceGrossMg,
    toleranceMg: tol, withinTolerance: Math.abs(weighed - l.referenceGrossMg) <= tol, photoKeys: PHOTO, photoMismatch: o.photoMismatch ?? false,
    photoMismatchNote: o.photoMismatch ? 'Clasp differs' : null, deviceId: o.device ?? DEV_B, recordedBy: o.recordedBy ?? to.staffId ?? appraiser,
  }).returning();
  if (!o.skipLotUpdate) {
    const loc = to.kind === 'LOCATION' ? (await tx.select().from(custodyLocations).where(eq(custodyLocations.id, to.locationId!)))[0]!.kind : 'STAFF';
    await tx.update(goldLots).set({ location: loc as 'LOCKER', locationId: to.kind === 'LOCATION' ? to.locationId! : null, holderStaffId: to.staffId, lastEventSeq: e!.seq })
      .where(eq(goldLots.id, lotId));
  }
  if (autoHandover) {
    await tx.update(custodyHandovers).set({
      status: e!.withinTolerance && !e!.photoMismatch ? 'RECEIVED' : 'RECEIVED_FROZEN', receivedBy: e!.recordedBy, receivedDeviceId: e!.deviceId,
      receivedAt: new Date(), receiveEventId: e!.id,
    }).where(eq(custodyHandovers.id, handoverId!));
  }
  return e!;
}
const atCounter = (staffId: string | null = appraiser): Side => ({ kind: 'LOCATION', locationId: counterId, staffId });
const atLocker = (staffId: string | null = locker1): Side => ({ kind: 'LOCATION', locationId: lockerId, staffId });
const person = (staffId: string): Side => ({ kind: 'STAFF', staffId });

async function freeze(tx: Tx, lotId: string, eventId: string, diff: number) {
  const [f] = await tx.insert(goldLotFreezes).values({ lotId, cause: 'WEIGHT_MISMATCH', eventId, differenceMg: diff, note: null }).returning();
  await tx.update(goldLots).set({ frozen: true, frozenReason: `Weight differs by ${diff} mg`, frozenAt: new Date() }).where(eq(goldLots.id, lotId));
  return f!;
}
const startHandover = (db: DbOrTx, lotId: string, from: Side, to: Side & { role?: 'LOCKER' }, over: Partial<typeof custodyHandovers.$inferInsert> = {}) =>
  db.transaction(async (tx) => {
    const l = (await tx.select().from(goldLots).where(eq(goldLots.id, lotId)))[0]!;
    const [h] = await tx.insert(custodyHandovers).values({
      ref: `HO${String(++hoN).padStart(6, '0')}`, lotId, purpose: 'TRANSFER', fromKind: from.kind, fromLocationId: from.locationId ?? null, fromStaffId: from.staffId!,
      toKind: to.kind, toLocationId: to.locationId ?? null, toStaffId: to.staffId, toRole: to.role ?? null, giverDeviceId: DEV_A,
      referenceGrossMg: l.referenceGrossMg, referenceNetMg: l.referenceNetMg, ...over,
    }).returning();
    return h!;
  });

describe('seeds', () => {
  it('every branch has its one COUNTER (existing and new), and the HO / AUD counters exist', async () => {
    const all = await t.db.select().from(custodyLocations).where(eq(custodyLocations.kind, 'COUNTER'));
    expect(all.map((c) => c.branchId).sort()).toEqual([branchId, branch2].sort());
    await expect(t.db.insert(custodyLocations).values({ branchId, kind: 'COUNTER', code: 'C2', name: 'Second counter' })).rejects.toSatisfy(isUniqueViolation);
    const c = await t.db.select().from(counters).where(sql`${counters.name} IN ('custody.handover', 'custody.audit')`);
    expect(c.map((r) => r.name).sort()).toEqual(['custody.audit', 'custody.handover']);
  });
});

describe('locations', () => {
  it('institutions wait for Stage 7; branch / kind / code never change; a counter is never switched off', async () => {
    await expect(t.db.insert(custodyLocations).values({ branchId, kind: 'INSTITUTION', code: 'BANK1', name: 'Bank' })).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(custodyLocations).set({ code: 'L9' }).where(eq(custodyLocations.id, lockerId))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(custodyLocations).set({ active: false }).where(eq(custodyLocations.id, counterId))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(custodyLocations).where(eq(custodyLocations.id, lockerId))).rejects.toSatisfy(isRaisedException);
    await t.db.update(custodyLocations).set({ name: 'Strong room' }).where(eq(custodyLocations.id, lockerId));
  });
  it('a locker with gold in it cannot be switched off', async () => {
    const [l2] = await t.db.insert(custodyLocations).values({ branchId, kind: 'LOCKER', code: 'L2', name: 'Locker 2' }).returning();
    const lot = await newLot();
    await t.db.transaction((tx) => move(tx, lot.id, atCounter(), { kind: 'LOCATION', locationId: l2!.id, staffId: locker1 }));
    await expect(t.db.update(custodyLocations).set({ active: false }).where(eq(custodyLocations.id, l2!.id))).rejects.toSatisfy(isRaisedException);
  });
});

describe('every gram traceable (deferred checks at commit)', () => {
  it('a lot cannot exist without an INTAKE / OPENING / COLLECTION event in its transaction', async () => {
    await expect(t.db.insert(goldLots).values({ lotNo: `LOT${++lotN}`, ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 10, referenceNetMg: 10, location: 'COUNTER', locationId: counterId }))
      .rejects.toSatisfy(isRaisedException);
    await expect(t.db.insert(goldLots).values({ lotNo: `LOT${++lotN}`, ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 10, referenceNetMg: 10, location: 'COUNTER', locationId: counterId, lastEventSeq: 1 }))
      .rejects.toSatisfy(isRaisedException);
    const lot = await newLot();
    expect(lot.lastEventSeq).toBe(1);
  });
  it('an event without the lot moved to its to-side is refused at commit; a move without an event is refused at once', async () => {
    const lot = await newLot();
    await expect(t.db.transaction((tx) => move(tx, lot.id, atCounter(), atLocker(), { skipLotUpdate: true }))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(goldLots).set({ location: 'LOCKER', locationId: lockerId }).where(eq(goldLots.id, lot.id))).rejects.toSatisfy(isRaisedException);
    await t.db.transaction((tx) => move(tx, lot.id, atCounter(), atLocker()));
    expect(await lotRow(lot.id)).toMatchObject({ location: 'LOCKER', locationId: lockerId, holderStaffId: locker1, lastEventSeq: 2 });
  });
  it('seq has no gaps, the reference is the lot\'s, and the gold comes from where it is', async () => {
    const lot = await newLot();
    await expect(t.db.transaction(async (tx) => {
      await tx.insert(custodyEvents).values({
        lotId: lot.id, seq: 3, kind: 'HANDOVER', fromKind: 'LOCATION', fromLocationId: counterId, fromStaffId: appraiser, toKind: 'STAFF', toStaffId: runner,
        weighedGrossMg: 10_250, weightSource: 'SCALE', referenceGrossMg: 10_250, referenceNetMg: 10_000, differenceMg: 0, toleranceMg: 0, withinTolerance: true,
        photoKeys: PHOTO, deviceId: DEV_B, recordedBy: runner,
      });
    })).rejects.toSatisfy(isRaisedException);
    await expect(t.db.transaction((tx) => move(tx, lot.id, atLocker(), person(runner)))).rejects.toSatisfy(isRaisedException); // it is at the counter
    await expect(t.db.transaction((tx) => move(tx, lot.id, person(oh), person(runner)))).rejects.toSatisfy(isRaisedException);
  });
  it('the difference and tolerance CHECKs hold; at least one photo; INTAKE only first', async () => {
    const lot = await newLot();
    const base = {
      lotId: lot.id, seq: 2, kind: 'HANDOVER' as const, fromKind: 'LOCATION' as const, fromLocationId: counterId, fromStaffId: appraiser, toKind: 'STAFF' as const,
      toStaffId: runner, weighedGrossMg: 10_130, weightSource: 'SCALE' as const, referenceGrossMg: 10_250, referenceNetMg: 10_000, differenceMg: -120,
      toleranceMg: 0, withinTolerance: false, photoKeys: PHOTO, deviceId: DEV_B, recordedBy: runner,
    };
    await expect(t.db.insert(custodyEvents).values({ ...base, differenceMg: 120 })).rejects.toSatisfy(isCheckViolation);
    await expect(t.db.insert(custodyEvents).values({ ...base, withinTolerance: true })).rejects.toSatisfy(isCheckViolation);
    await expect(t.db.insert(custodyEvents).values({ ...base, photoKeys: [] })).rejects.toSatisfy(isCheckViolation);
    await expect(t.db.insert(custodyEvents).values({ ...base, kind: 'INTAKE', weightSource: 'APPRAISAL' })).rejects.toSatisfy(isCheckViolation);
  });
  it('custody events are append-only', async () => {
    const lot = await newLot();
    await expect(t.db.update(custodyEvents).set({ weighedGrossMg: 1 }).where(eq(custodyEvents.lotId, lot.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(custodyEvents).where(eq(custodyEvents.lotId, lot.id))).rejects.toSatisfy(isRaisedException);
  });
});

describe('freeze: same transaction as the weighing; hard block while frozen; unfreeze is OH + MD', () => {
  it('a freeze needs this transaction\'s out-of-tolerance weighing; the frozen flag needs the freeze row', async () => {
    const lot = await newLot();
    const e = await t.db.transaction((tx) => move(tx, lot.id, atCounter(), atLocker(), { weighed: 10_250 }));
    await expect(t.db.insert(goldLotFreezes).values({ lotId: lot.id, cause: 'WEIGHT_MISMATCH', eventId: e.id, differenceMg: 1 })).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(goldLots).set({ frozen: true, frozenReason: 'x', frozenAt: new Date() }).where(eq(goldLots.id, lot.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.transaction(async (tx) => {
      const w = await move(tx, lot.id, atLocker(), person(runner), { weighed: 10_250 }); // within tolerance → no freeze allowed
      await freeze(tx, lot.id, w.id, 0);
    })).rejects.toSatisfy((x: unknown) => isRaisedException(x) || isCheckViolation(x));
  });
  it('final review minor 4 (0023): an out-of-tolerance or photo-flagged weighing leaves the lot frozen at commit, or the transaction is refused', async () => {
    const lot = await newLot();
    await t.db.transaction((tx) => move(tx, lot.id, atCounter(), atLocker(), { weighed: 10_250 }));
    // 100 mg light at tolerance 0, the lot left unfrozen: refused at commit.
    await expect(t.db.transaction((tx) => move(tx, lot.id, atLocker(), person(runner), { weighed: 10_150 }))).rejects.toSatisfy(isRaisedException);
    // A photo mismatch within tolerance, unfrozen: refused too.
    await expect(t.db.transaction((tx) => move(tx, lot.id, atLocker(), person(runner), { weighed: 10_250, photoMismatch: true }))).rejects.toSatisfy(isRaisedException);
    expect((await lotRow(lot.id)).lastEventSeq).toBe(2);
    // With its freeze in the same transaction: accepted.
    await t.db.transaction(async (tx) => {
      const e = await move(tx, lot.id, atLocker(), person(runner), { weighed: 10_150 });
      await freeze(tx, lot.id, e.id, -100);
    });
    expect(await lotRow(lot.id)).toMatchObject({ frozen: true, lastEventSeq: 3 });
  });
  it('a frozen lot: no hand-over, no move, no release / pledge / sale, no owner change, no jewel release; only the OH it was designated to', async () => {
    const lot = await newLot();
    const f = await t.db.transaction(async (tx) => {
      const e = await move(tx, lot.id, atCounter(), atLocker(), { weighed: 10_130 }); // −120 mg at tolerance 0
      return freeze(tx, lot.id, e.id, -120);
    });
    expect(await lotRow(lot.id)).toMatchObject({ frozen: true, location: 'LOCKER' });
    await expect(t.db.transaction((tx) => move(tx, lot.id, atLocker(), person(runner)))).rejects.toSatisfy(isRaisedException);
    await expect(startHandover(t.db, lot.id, atLocker(), person(runner))).rejects.toSatisfy(isRaisedException);
    await expect(startHandover(t.db, lot.id, atLocker(), person(oh), { purpose: 'VERIFICATION' })).rejects.toSatisfy(isRaisedException); // not designated yet
    await expect(t.db.transaction(async (tx) => {
      await tx.insert(goldLotChanges).values({ lotId: lot.id, kind: 'CLOSURE_RELEASE', statusBefore: 'UNDER_LOAN', statusAfter: 'RELEASED', reason: 'x', recordedBy: oh });
      await tx.update(goldLots).set({ status: 'RELEASED' }).where(eq(goldLots.id, lot.id));
    })).rejects.toSatisfy(isRaisedException);
    await expect(t.db.transaction(async (tx) => {
      await tx.insert(goldLotChanges).values({ lotId: lot.id, kind: 'TO_STOCK', ownerKindBefore: 'LOAN', ownerKindAfter: 'STOCK', reason: 'x', recordedBy: oh });
      await tx.update(goldLots).set({ ownerKind: 'STOCK' }).where(eq(goldLots.id, lot.id));
    })).rejects.toSatisfy(isRaisedException);
    // Designation: an OH, once.
    await expect(t.db.update(goldLotFreezes).set({ verificationDesignatedBy: runner, verificationDesignatedAt: new Date() }).where(eq(goldLotFreezes.id, f.id)))
      .rejects.toSatisfy(isRaisedException);
    await t.db.update(goldLotFreezes).set({ verificationDesignatedBy: oh, verificationDesignatedAt: new Date() }).where(eq(goldLotFreezes.id, f.id));
    await expect(t.db.update(goldLotFreezes).set({ verificationDesignatedBy: oh2 }).where(eq(goldLotFreezes.id, f.id))).rejects.toSatisfy(isRaisedException);
    await expect(startHandover(t.db, lot.id, atLocker(), person(oh2), { purpose: 'VERIFICATION' })).rejects.toSatisfy(isRaisedException);
    const h = await startHandover(t.db, lot.id, atLocker(), person(oh), { purpose: 'VERIFICATION' });
    // The OH receives it: a VERIFICATION_WEIGH (the only move a frozen lot may make).
    await t.db.transaction(async (tx) => {
      const e = await move(tx, lot.id, atLocker(), person(oh), { kind: 'VERIFICATION_WEIGH', handoverId: h.id, recordedBy: oh, weighed: 10_130 });
      await tx.update(custodyHandovers).set({ status: 'RECEIVED_FROZEN', receivedBy: oh, receivedDeviceId: DEV_B, receivedAt: new Date(), receiveEventId: e.id })
        .where(eq(custodyHandovers.id, h.id));
    });
    expect(await lotRow(lot.id)).toMatchObject({ frozen: true, location: 'STAFF', holderStaffId: oh });
  });
  it('a jewel of a frozen lot is never released', async () => {
    const [a] = await t.db.insert(appraisals).values({ customerId, branchId, appraiserStaffId: appraiser }).returning();
    const [j] = await t.db.insert(jewels).values({
      appraisalId: a!.id, lineNo: 1, description: 'Ring', category: 'RING', grossMg: 5000, stoneMg: 0, netMg: 5000, testedPurityPpt: 916, purityPpt: 916,
      testMethod: 'XRF', createdBy: appraiser,
    }).returning();
    await t.db.update(appraisals).set({ status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 1, metalValuePaise: 1n })
      .where(eq(appraisals.id, a!.id));
    await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
    const lot = await newLot({ gross: 5000, net: 5000 });
    await t.db.update(jewels).set({ goldLotId: lot.id }).where(eq(jewels.id, j!.id));
    await t.db.transaction(async (tx) => {
      const e = await move(tx, lot.id, atCounter(), atLocker(), { weighed: 4_990 });
      await freeze(tx, lot.id, e.id, -10);
    });
    const [r] = await t.db.insert(requests).values({
      ref: 'REQ900001', type: 'GOLD_LOAN', chainVersion: 2, customerId, branchId, status: 'CANCELLED', amountPaise: 1n, raisedBy: oh, closedAt: new Date(),
    }).returning();
    await expect(t.db.update(jewels).set({ releasedAt: new Date(), releasedByRequestId: r!.id }).where(eq(jewels.id, j!.id))).rejects.toSatisfy(isRaisedException);
  });
  it('unfreeze: OH proposes with a verification weigh after the freeze; a different MD approves once, in the same transaction as the lift', async () => {
    const lot = await newLot();
    const f = await t.db.transaction(async (tx) => {
      const e = await move(tx, lot.id, atCounter(), person(oh), { weighed: 10_370, recordedBy: oh }); // +120 mg
      return freeze(tx, lot.id, e.id, 120);
    });
    // Without a verification weigh → refused; the OH holding it weighs it for verification (no move).
    await expect(t.db.insert(goldLotUnfreezeRequests).values({ freezeId: f.id, proposedBy: oh, investigationNote: 'Scale 2 was off by 0.120 g', verificationEventId: f.eventId! }))
      .rejects.toSatisfy(isRaisedException);
    await expect(t.db.transaction((tx) => move(tx, lot.id, person(oh), person(oh), { kind: 'VERIFICATION_WEIGH', recordedBy: md, weighed: 10_250 })))
      .rejects.toSatisfy(isRaisedException); // only the OH holding it
    const v = await t.db.transaction((tx) => move(tx, lot.id, person(oh), person(oh), { kind: 'VERIFICATION_WEIGH', recordedBy: oh, weighed: 10_250 }));
    await expect(t.db.insert(goldLotUnfreezeRequests).values({ freezeId: f.id, proposedBy: md, investigationNote: 'Scale 2 was off by 0.120 g', verificationEventId: v.id }))
      .rejects.toSatisfy(isRaisedException); // an OH proposes
    const [req] = await t.db.insert(goldLotUnfreezeRequests).values({ freezeId: f.id, proposedBy: oh, investigationNote: 'Scale 2 was off by 0.120 g', verificationEventId: v.id }).returning();
    // The flag cannot be lifted without the decision in the same transaction.
    await expect(t.db.update(goldLots).set({ frozen: false, frozenReason: null, frozenAt: null }).where(eq(goldLots.id, lot.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(goldLotUnfreezeRequests).set({ decision: 'APPROVE', decidedBy: oh, decidedAt: new Date() }).where(eq(goldLotUnfreezeRequests.id, req!.id)))
      .rejects.toSatisfy((x: unknown) => isRaisedException(x) || isCheckViolation(x));
    await expect(t.db.update(goldLotUnfreezeRequests).set({ decision: 'APPROVE', decidedBy: compliance, decidedAt: new Date() }).where(eq(goldLotUnfreezeRequests.id, req!.id)))
      .rejects.toSatisfy(isRaisedException); // an MD decides
    // Deciding without lifting the freeze in the same transaction leaves the lot frozen ⇔ open freeze: fine; lift it now.
    await t.db.transaction(async (tx) => {
      await tx.update(goldLotUnfreezeRequests).set({ decision: 'APPROVE', decidedBy: md, decidedAt: new Date() }).where(eq(goldLotUnfreezeRequests.id, req!.id));
      await tx.update(goldLotFreezes).set({ unfrozenByRequestId: req!.id, unfrozenAt: new Date() }).where(eq(goldLotFreezes.id, f.id));
      await tx.update(goldLots).set({ frozen: false, frozenReason: null, frozenAt: null }).where(eq(goldLots.id, lot.id));
    });
    expect((await lotRow(lot.id)).frozen).toBe(false);
    await expect(t.db.update(goldLotUnfreezeRequests).set({ decisionNote: 'changed my mind' }).where(eq(goldLotUnfreezeRequests.id, req!.id))).rejects.toSatisfy(isRaisedException);
  });
  it('a reference correction is exactly the approved proposal, recorded by the OH and confirmed by the MD', async () => {
    const lot = await newLot();
    const f = await t.db.transaction(async (tx) => freeze(tx, lot.id, (await move(tx, lot.id, atCounter(), person(oh), { weighed: 10_130, recordedBy: oh })).id, -120));
    const v = await t.db.transaction((tx) => move(tx, lot.id, person(oh), person(oh), { kind: 'VERIFICATION_WEIGH', recordedBy: oh, weighed: 10_130 }));
    await expect(t.db.insert(goldLotUnfreezeRequests).values({
      freezeId: f.id, proposedBy: oh, investigationNote: 'The booking weighing was wrong', verificationEventId: v.id, proposedReferenceGrossMg: 10_130,
      proposedReferenceNetMg: 9_880, proposedReferencePhotoKeys: PHOTO,
    })).rejects.toSatisfy(isCheckViolation); // a correction needs a reason
    const [req] = await t.db.insert(goldLotUnfreezeRequests).values({
      freezeId: f.id, proposedBy: oh, investigationNote: 'The booking weighing was wrong', verificationEventId: v.id, proposedReferenceGrossMg: 10_130,
      proposedReferenceNetMg: 9_880, proposedReferencePhotoKeys: PHOTO, referenceCorrectionReason: 'Counter scale read 0.120 g high on 28 Nov',
    }).returning();
    const decide = (tx: Tx, note: string | null) =>
      tx.update(goldLotUnfreezeRequests).set({ decision: 'APPROVE', decidedBy: md, decidedAt: new Date(), decisionNote: note }).where(eq(goldLotUnfreezeRequests.id, req!.id));
    await expect(t.db.transaction((tx) => decide(tx, null))).rejects.toSatisfy(isCheckViolation); // Q7(c): the MD's written reason
    await expect(t.db.transaction(async (tx) => {
      await decide(tx, 'Agreed: counter scale fault');
      await tx.insert(goldLotChanges).values({ lotId: lot.id, kind: 'REFERENCE_CORRECTION', referenceGrossBeforeMg: 10_250, referenceGrossAfterMg: 10_100,
        referenceNetBeforeMg: 10_000, referenceNetAfterMg: 9_850, referencePhotoKeysAfter: PHOTO, unfreezeRequestId: req!.id, reason: 'x', recordedBy: oh, confirmedBy: md });
    })).rejects.toSatisfy(isRaisedException); // not the proposal
    await t.db.transaction(async (tx) => {
      await decide(tx, 'Agreed: counter scale fault');
      await tx.insert(goldLotChanges).values({ lotId: lot.id, kind: 'REFERENCE_CORRECTION', referenceGrossBeforeMg: 10_250, referenceGrossAfterMg: 10_130,
        referenceNetBeforeMg: 10_000, referenceNetAfterMg: 9_880, referencePhotoKeysAfter: PHOTO, unfreezeRequestId: req!.id, reason: 'Counter scale fault', recordedBy: oh, confirmedBy: md });
      await tx.update(goldLotFreezes).set({ unfrozenByRequestId: req!.id, unfrozenAt: new Date() }).where(eq(goldLotFreezes.id, f.id));
      await tx.update(goldLots).set({ frozen: false, frozenReason: null, frozenAt: null, referenceGrossMg: 10_130, referenceNetMg: 9_880, referencePhotoKeys: PHOTO })
        .where(eq(goldLots.id, lot.id));
    });
    expect(await lotRow(lot.id)).toMatchObject({ frozen: false, referenceGrossMg: 10_130, referenceNetMg: 9_880 });
    // The reference never changes without a change row.
    await expect(t.db.update(goldLots).set({ referenceGrossMg: 10_000 }).where(eq(goldLots.id, lot.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(goldLotChanges).set({ reason: 'y' }).where(eq(goldLotChanges.lotId, lot.id))).rejects.toSatisfy(isRaisedException);
  });
});

describe('hand-overs: two people, two devices, one open per lot, set once', () => {
  it('giver ≠ receiver and one device cannot be both; one PENDING_RECEIPT per lot', async () => {
    const lot = await newLot();
    await expect(startHandover(t.db, lot.id, atCounter(), atLocker(appraiser))).rejects.toSatisfy(isCheckViolation);
    const h = await startHandover(t.db, lot.id, atCounter(), { kind: 'LOCATION', locationId: lockerId, staffId: null, role: 'LOCKER' });
    await expect(startHandover(t.db, lot.id, atCounter(), atLocker())).rejects.toSatisfy(isUniqueViolation);
    // The receipt: the giver cannot receive; the giver's device cannot be used.
    await expect(t.db.transaction(async (tx) => {
      const e = await move(tx, lot.id, atCounter(), atLocker(locker1), { handoverId: h.id, device: DEV_A });
      await tx.update(custodyHandovers).set({ status: 'RECEIVED', receivedBy: locker1, receivedDeviceId: DEV_A, receivedAt: new Date(), receiveEventId: e.id }).where(eq(custodyHandovers.id, h.id));
    })).rejects.toSatisfy((x: unknown) => isRaisedException(x) || isCheckViolation(x));
    await expect(t.db.transaction(async (tx) => {
      const e = await move(tx, lot.id, atCounter(), atLocker(appraiser), { handoverId: h.id });
      await tx.update(custodyHandovers).set({ status: 'RECEIVED', receivedBy: appraiser, receivedDeviceId: DEV_B, receivedAt: new Date(), receiveEventId: e.id }).where(eq(custodyHandovers.id, h.id));
    })).rejects.toSatisfy((x: unknown) => isRaisedException(x) || isCheckViolation(x));
    await t.db.transaction(async (tx) => {
      const e = await move(tx, lot.id, atCounter(), atLocker(locker1), { handoverId: h.id, weighed: 10_250 });
      await tx.update(custodyHandovers).set({ status: 'RECEIVED', receivedBy: locker1, receivedDeviceId: DEV_B, receivedAt: new Date(), receiveEventId: e.id }).where(eq(custodyHandovers.id, h.id));
    });
    await expect(t.db.update(custodyHandovers).set({ status: 'CANCELLED', cancelledBy: appraiser, cancelledAt: new Date(), cancelReason: 'x' }).where(eq(custodyHandovers.id, h.id)))
      .rejects.toSatisfy((x: unknown) => isRaisedException(x) || isCheckViolation(x));
    expect(await lotRow(lot.id)).toMatchObject({ location: 'LOCKER', holderStaffId: locker1 });
  });
  it('RECEIVED_FROZEN is exactly a mismatched receipt; a cancelled hand-over never changes; nothing else changes', async () => {
    const lot = await newLot();
    const h = await startHandover(t.db, lot.id, atCounter(), atLocker(locker1));
    await expect(t.db.update(custodyHandovers).set({ toStaffId: locker2 }).where(eq(custodyHandovers.id, h.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.transaction(async (tx) => {
      const e = await move(tx, lot.id, atCounter(), atLocker(locker1), { handoverId: h.id, weighed: 10_250 });
      await tx.update(custodyHandovers).set({ status: 'RECEIVED_FROZEN', receivedBy: locker1, receivedDeviceId: DEV_B, receivedAt: new Date(), receiveEventId: e.id }).where(eq(custodyHandovers.id, h.id));
    })).rejects.toSatisfy(isRaisedException);
    await t.db.update(custodyHandovers).set({ status: 'CANCELLED', cancelledBy: appraiser, cancelledAt: new Date(), cancelReason: 'Locker closed' }).where(eq(custodyHandovers.id, h.id));
    await expect(t.db.update(custodyHandovers).set({ cancelReason: 'other' }).where(eq(custodyHandovers.id, h.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(custodyHandovers).where(eq(custodyHandovers.id, h.id))).rejects.toSatisfy(isRaisedException);
  });
  it('a verification hand-over is only for a frozen lot', async () => {
    const lot = await newLot();
    await expect(startHandover(t.db, lot.id, atCounter(), person(oh), { purpose: 'VERIFICATION' })).rejects.toSatisfy(isRaisedException);
  });
});

describe('loans.gold_lot_id', () => {
  it('is set with the lot\'s INTAKE in the same transaction, never cleared, re-pointed only by a renewal change', async () => {
    const lot = await newLot();
    const mk = (db: DbOrTx, n: string, lotId: string | null) =>
      db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead: `GRC G${n}`, principalPaise: 100n, source: 'NATIVE', goldLotId: lotId, ...scheme }).returning();
    await expect(mk(t.db, '1', lot.id)).rejects.toSatisfy(isRaisedException); // INTAKE was another transaction
    const [loan] = await mk(t.db, '2', null);
    await expect(t.db.update(loans).set({ goldLotId: lot.id }).where(eq(loans.id, loan!.id))).rejects.toSatisfy(isRaisedException);
    let withLot = '';
    await insertTestGoldLot(t.db, { lotNo: `LOT${++lotN}`, ownerKind: 'LOAN', customerId, branchId, referenceGrossMg: 10, referenceNetMg: 10 },
      { holderStaffId: appraiser, alsoInTx: async (tx, l) => { withLot = (await mk(tx, '3', l.id))[0]!.id; } });
    await expect(t.db.update(loans).set({ goldLotId: null }).where(eq(loans.id, withLot))).rejects.toSatisfy(isRaisedException);
  });
});

describe('surprise audits', () => {
  it('the revealed seed must hash to the committed one; a sample is drawn from the branch\'s lockers; the countersigner is not the auditor', async () => {
    const lot = await newLot();
    await t.db.transaction((tx) => move(tx, lot.id, atCounter(), atLocker()));
    const seed = randomBytes(16).toString('hex');
    const hash = createHash('sha256').update(seed, 'utf8').digest('hex');
    const now = Date.now();
    const [a] = await t.db.insert(lockerAudits).values({
      ref: 'AUD000001', branchId, periodKey: '2026-W49', sampleRule: { frequency: 'WEEKLY' }, seedHash: hash, lotsInScope: 1, sampleSize: 1,
      windowFrom: new Date(now), windowTo: new Date(now + 3_600_000), dueAt: new Date(now + 8 * 3_600_000),
    }).returning();
    await expect(t.db.insert(lockerAudits).values({ ...a!, id: undefined, ref: 'AUD000002' })).rejects.toSatisfy(isUniqueViolation); // one per branch and period
    const counterLot = await newLot();
    await expect(t.db.insert(lockerAuditItems).values({ auditId: a!.id, lotId: counterLot.id, locationId: counterId })).rejects.toSatisfy(isRaisedException);
    const [item] = await t.db.insert(lockerAuditItems).values({ auditId: a!.id, lotId: lot.id, locationId: lockerId }).returning();
    await t.db.update(lockerAudits).set({ status: 'IN_PROGRESS', startedBy: locker1, startedAt: new Date(), startedDeviceId: DEV_A }).where(eq(lockerAudits.id, a!.id));
    await expect(t.db.update(lockerAudits).set({ status: 'AWAITING_COUNTERSIGN' }).where(eq(lockerAudits.id, a!.id))).rejects.toSatisfy(isRaisedException);
    await t.db.transaction(async (tx) => {
      const e = await move(tx, lot.id, atLocker(), atLocker(), { kind: 'AUDIT_WEIGH', auditItemId: item!.id, recordedBy: locker1, weighed: 10_250 });
      await tx.update(lockerAuditItems).set({ result: 'MATCH', eventId: e.id, recordedBy: locker1, recordedAt: new Date() }).where(eq(lockerAuditItems.id, item!.id));
    });
    await t.db.update(lockerAudits).set({ status: 'AWAITING_COUNTERSIGN' }).where(eq(lockerAudits.id, a!.id));
    await expect(t.db.update(lockerAuditItems).set({ countersignedBy: locker1, countersignedAt: new Date() }).where(eq(lockerAuditItems.id, item!.id)))
      .rejects.toSatisfy((x: unknown) => isRaisedException(x) || isCheckViolation(x));
    await expect(t.db.update(lockerAuditItems).set({ countersignedBy: locker2, countersignedAt: new Date() }).where(eq(lockerAuditItems.id, item!.id)))
      .rejects.toSatisfy(isRaisedException); // OH or Compliance
    await t.db.update(lockerAuditItems).set({ countersignedBy: compliance, countersignedAt: new Date() }).where(eq(lockerAuditItems.id, item!.id));
    const done = { status: 'COMPLETED' as const, secondPersonId: compliance, secondPersonDeviceId: DEV_B, countersignedAt: new Date(), completedAt: new Date() };
    await expect(t.db.update(lockerAudits).set({ ...done, seed: `${seed}x` }).where(eq(lockerAudits.id, a!.id))).rejects.toSatisfy(isRaisedException);
    await t.db.update(lockerAudits).set({ ...done, seed }).where(eq(lockerAudits.id, a!.id));
    await expect(t.db.update(lockerAudits).set({ cancelReason: 'x' }).where(eq(lockerAudits.id, a!.id))).rejects.toSatisfy(isRaisedException);
  });
});

describe('surprise audits — MOVED (decision 1 Dec, contract amendment 0022)', () => {
  it('MOVED names the lot\'s last event and only for a lot that left the branch\'s counters / lockers; "Not found" only for a lot that is here; MOVED counts as recorded', async () => {
    // Three lots in the locker when the audit is planned; after planning, A and C go to the runner, B stays.
    const [lotA, lotB, lotC] = [await newLot(), await newLot(), await newLot()];
    for (const l of [lotA, lotB, lotC]) await t.db.transaction((tx) => move(tx, l.id, atCounter(), atLocker()));
    const seed = randomBytes(16).toString('hex');
    const now = Date.now();
    const [a] = await t.db.insert(lockerAudits).values({
      ref: 'AUD000010', branchId, periodKey: '2026-W50', sampleRule: { frequency: 'WEEKLY' }, seedHash: createHash('sha256').update(seed, 'utf8').digest('hex'),
      lotsInScope: 3, sampleSize: 3, windowFrom: new Date(now), windowTo: new Date(now + 3_600_000), dueAt: new Date(now + 8 * 3_600_000),
    }).returning();
    const items = new Map<string, string>();
    for (const l of [lotA, lotB, lotC]) {
      const [i] = await t.db.insert(lockerAuditItems).values({ auditId: a!.id, lotId: l.id, locationId: lockerId }).returning();
      items.set(l.id, i!.id);
    }
    await t.db.update(lockerAudits).set({ status: 'IN_PROGRESS', startedBy: locker1, startedAt: new Date(), startedDeviceId: DEV_A }).where(eq(lockerAudits.id, a!.id));
    const intakeA = (await t.db.select().from(custodyEvents).where(and(eq(custodyEvents.lotId, lotA.id), eq(custodyEvents.seq, 1))))[0]!;
    const outA = await t.db.transaction((tx) => move(tx, lotA.id, atLocker(), person(runner)));
    const outC = await t.db.transaction((tx) => move(tx, lotC.id, atLocker(), person(runner)));
    const lastB = (await t.db.select().from(custodyEvents).where(and(eq(custodyEvents.lotId, lotB.id), eq(custodyEvents.seq, (await lotRow(lotB.id)).lastEventSeq))))[0]!;
    const record = (lotId: string, v: Partial<typeof lockerAuditItems.$inferInsert>) =>
      t.db.update(lockerAuditItems).set({ recordedBy: locker1, recordedAt: new Date(), ...v }).where(eq(lockerAuditItems.id, items.get(lotId)!));

    // CHECK: MOVED ⇔ moved_event_id.
    await expect(record(lotA.id, { result: 'MOVED' })).rejects.toSatisfy(isCheckViolation);
    await expect(record(lotA.id, { result: 'MISSING', note: 'Not in the tray', movedEventId: outA.id }))
      .rejects.toSatisfy((x: unknown) => isCheckViolation(x) || isRaisedException(x)); // the guard's MISSING rule fires before the CHECK
    // Guard: the lot's LAST event, not an earlier one; a lot still here is never MOVED; only the auditor records it.
    await expect(record(lotA.id, { result: 'MOVED', movedEventId: intakeA.id })).rejects.toSatisfy(isRaisedException);
    await expect(record(lotA.id, { result: 'MOVED', movedEventId: outC.id })).rejects.toSatisfy(isRaisedException); // another lot's event
    await expect(record(lotB.id, { result: 'MOVED', movedEventId: lastB.id })).rejects.toSatisfy(isRaisedException);
    await expect(record(lotA.id, { result: 'MOVED', movedEventId: outA.id, recordedBy: locker2 })).rejects.toSatisfy(isRaisedException);
    // "Not found" is for a lot whose record says it is here: refused for a lot the record puts with the runner.
    await expect(record(lotC.id, { result: 'MISSING', note: 'Not in the tray' })).rejects.toSatisfy(isRaisedException);

    await record(lotA.id, { result: 'MOVED', movedEventId: outA.id });
    await record(lotC.id, { result: 'MOVED', movedEventId: outC.id });
    await record(lotB.id, { result: 'MISSING', note: 'Not in the tray' });
    await expect(t.db.update(lockerAuditItems).set({ movedEventId: outC.id }).where(eq(lockerAuditItems.id, items.get(lotA.id)!))).rejects.toSatisfy(isRaisedException); // once
    expect((await t.db.select().from(lockerAuditItems).where(eq(lockerAuditItems.id, items.get(lotA.id)!)))[0]).toMatchObject({ result: 'MOVED', movedEventId: outA.id, eventId: null });
    expect(await lotRow(lotA.id)).toMatchObject({ frozen: false, location: 'STAFF', holderStaffId: runner }); // no freeze
    // Every item recorded (MOVED counts): the audit may go to the countersign step.
    await t.db.update(lockerAudits).set({ status: 'AWAITING_COUNTERSIGN' }).where(eq(lockerAudits.id, a!.id));
  });
});

describe('surprise audits — a weighed result is at the audit\'s branch (N2, integration migration 0023)', () => {
  it('MATCH / MISMATCH names an AUDIT_WEIGH at a counter or locker of the audit\'s branch; one weighed at another branch is refused', async () => {
    const [b2Locker] = await t.db.insert(custodyLocations).values({ branchId: branch2, kind: 'LOCKER', code: 'N2', name: 'B2 locker', createdBy: md }).returning();
    const atB2 = (staffId: string | null = locker2): Side => ({ kind: 'LOCATION', locationId: b2Locker!.id, staffId });
    const [here, away] = [await newLot(), await newLot()];
    for (const l of [here, away]) await t.db.transaction((tx) => move(tx, l.id, atCounter(), atLocker()));
    const seed = randomBytes(16).toString('hex');
    const now = Date.now();
    const [a] = await t.db.insert(lockerAudits).values({
      ref: 'AUD000020', branchId, periodKey: '2026-W51', sampleRule: { frequency: 'WEEKLY' }, seedHash: createHash('sha256').update(seed, 'utf8').digest('hex'),
      lotsInScope: 2, sampleSize: 2, windowFrom: new Date(now), windowTo: new Date(now + 3_600_000), dueAt: new Date(now + 8 * 3_600_000),
    }).returning();
    const items = new Map<string, string>();
    for (const l of [here, away]) {
      const [i] = await t.db.insert(lockerAuditItems).values({ auditId: a!.id, lotId: l.id, locationId: lockerId }).returning();
      items.set(l.id, i!.id);
    }
    await t.db.update(lockerAudits).set({ status: 'IN_PROGRESS', startedBy: locker1, startedAt: new Date(), startedDeviceId: DEV_A }).where(eq(lockerAudits.id, a!.id));
    // After planning, `away` goes by a runner to the B2 locker.
    await t.db.transaction((tx) => move(tx, away.id, atLocker(), person(runner)));
    await t.db.transaction((tx) => move(tx, away.id, person(runner), atB2()));
    // Its weighing at the other branch cannot be this audit's result (the service refuses it too: MOVED is the answer).
    await expect(t.db.transaction(async (tx) => {
      const e = await move(tx, away.id, atB2(locker1), atB2(locker1), { kind: 'AUDIT_WEIGH', auditItemId: items.get(away.id)!, recordedBy: locker1 });
      await tx.update(lockerAuditItems).set({ result: 'MATCH', eventId: e.id, recordedBy: locker1, recordedAt: new Date() }).where(eq(lockerAuditItems.id, items.get(away.id)!));
    })).rejects.toSatisfy(isRaisedException);
    // The lot still in the audit branch's locker is weighed as usual.
    await t.db.transaction(async (tx) => {
      const e = await move(tx, here.id, atLocker(), atLocker(), { kind: 'AUDIT_WEIGH', auditItemId: items.get(here.id)!, recordedBy: locker1 });
      await tx.update(lockerAuditItems).set({ result: 'MATCH', eventId: e.id, recordedBy: locker1, recordedAt: new Date() }).where(eq(lockerAuditItems.id, items.get(here.id)!));
    });
    expect((await t.db.select().from(lockerAuditItems).where(eq(lockerAuditItems.id, items.get(here.id)!)))[0]).toMatchObject({ result: 'MATCH' });
  });
});

describe('Q14 opening lots', () => {
  it('only for an imported open gold loan with no lot; the lines add up; registrar ≠ confirmer on another device', async () => {
    const [batch] = await t.db.insert(importBatches).values({ fileName: 'x.xlsx', fileSha256: 'a'.repeat(64), s3Key: 'vault/imports/x.xlsx', mime: 'application/vnd.ms-excel', sizeBytes: 1, status: 'COMMITTED', uploadedBy: md, acceptedBy: md, acceptedAt: new Date(), committedBy: md, committedAt: new Date() }).returning();
    const [loan] = await t.db.insert(loans).values({ customerId, concernId, type: 'GOLD', subHead: 'GRC 5970', principalPaise: 100n, source: 'IMPORT', importBatchId: batch!.id }).returning();
    const reg = (lines: { gross: number; net: number }[]) => t.db.transaction(async (tx) => {
      const [o] = await tx.insert(goldLotOpenings).values({
        loanId: loan!.id, branchId, grossMg: 10_250, netMg: 10_000, jewelCount: 2, photoKeys: PHOTO, registeredBy: locker1, registeredDeviceId: DEV_A,
      }).returning();
      let n = 0;
      for (const l of lines) await tx.insert(goldLotOpeningLines).values({ openingId: o!.id, lineNo: ++n, purityPpt: n === 1 ? 916 : 750, grossMg: l.gross, netMg: l.net, jewelCount: 1, description: 'Chain' });
      return o!;
    });
    await expect(reg([{ gross: 10_000, net: 10_000 }])).rejects.toSatisfy(isRaisedException);
    const o = await reg([{ gross: 6_250, net: 6_000 }, { gross: 4_000, net: 4_000 }]);
    await expect(reg([{ gross: 6_250, net: 6_000 }, { gross: 4_000, net: 4_000 }])).rejects.toSatisfy(isUniqueViolation); // one live per loan
    await expect(t.db.update(goldLotOpenings).set({ status: 'REJECTED', decidedBy: locker1, decidedDeviceId: DEV_B, decidedAt: new Date(), decisionNote: 'x' })
      .where(eq(goldLotOpenings.id, o.id))).rejects.toSatisfy(isCheckViolation);
    await expect(t.db.update(goldLotOpenings).set({ status: 'CONFIRMED', decidedBy: oh, decidedDeviceId: DEV_B, decidedAt: new Date(), lotId: (await newLot()).id })
      .where(eq(goldLotOpenings.id, o.id))).rejects.toSatisfy(isRaisedException); // not a lot made from it in this transaction
  });
});

describe('insurance policies', () => {
  it('withdrawn once with a reason; nothing else changes', async () => {
    const [p] = await t.db.insert(insurancePolicies).values({
      insurer: 'United India', policyNo: 'P-1', coverPaise: 100_000_000n, scope: 'LOCATIONS', locationIds: [lockerId], validFrom: '2026-12-01', validTo: '2027-11-30', createdBy: md,
    }).returning();
    await expect(t.db.update(insurancePolicies).set({ coverPaise: 1n }).where(eq(insurancePolicies.id, p!.id))).rejects.toSatisfy(isRaisedException);
    await expect(t.db.update(insurancePolicies).set({ status: 'WITHDRAWN' }).where(eq(insurancePolicies.id, p!.id))).rejects.toSatisfy(isCheckViolation);
    await t.db.update(insurancePolicies).set({ status: 'WITHDRAWN', withdrawnBy: md, withdrawnAt: new Date(), withdrawReason: 'Renewed' }).where(eq(insurancePolicies.id, p!.id));
    await expect(t.db.update(insurancePolicies).set({ withdrawReason: 'x' }).where(eq(insurancePolicies.id, p!.id))).rejects.toSatisfy(isRaisedException);
  });
});

describe('offline actions are append-only and a conflict names its reason', () => {
  it('CONFLICT ⇔ reason; no update', async () => {
    const lot = await newLot();
    const base = { id: crypto.randomUUID(), staffId: runner, deviceId: DEV_A, kind: 'RECEIVE_HANDOVER' as const, lotId: lot.id, payload: {}, deviceRecordedAt: new Date() };
    await expect(t.db.insert(custodyOfflineActions).values({ ...base, result: 'CONFLICT' })).rejects.toSatisfy(isCheckViolation);
    await t.db.insert(custodyOfflineActions).values({ ...base, result: 'CONFLICT', conflictReason: 'LOT_MOVED' });
    await expect(t.db.insert(custodyOfflineActions).values({ ...base, result: 'CONFLICT', conflictReason: 'LOT_MOVED' })).rejects.toSatisfy(isUniqueViolation); // replay = no-op
    await expect(t.db.update(custodyOfflineActions).set({ conflictReason: 'x' }).where(eq(custodyOfflineActions.id, base.id))).rejects.toSatisfy(isRaisedException);
  });
});

describe('test helpers (seeds)', () => {
  it('moveTestGoldLot writes a received hand-over and its event: counter → locker → runner → locker', async () => {
    const lot = await newLot();
    await moveTestGoldLot(t.db, lot.id, { locationId: lockerId, staffId: locker1 }, { giverStaffId: appraiser });
    await moveTestGoldLot(t.db, lot.id, { staffId: runner }, { giverStaffId: locker2 });
    expect(await lotRow(lot.id)).toMatchObject({ location: 'STAFF', holderStaffId: runner, lastEventSeq: 3 });
    await moveTestGoldLot(t.db, lot.id, { locationId: lockerId, staffId: locker2 }, { giverStaffId: runner });
    expect(await lotRow(lot.id)).toMatchObject({ location: 'LOCKER', locationId: lockerId, holderStaffId: locker2, lastEventSeq: 4 });
  });
});
