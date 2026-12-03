// Stage 4 contracts part 2: the custody kernel against a real database. Weigh → compare → freeze is one piece of code;
// these tests pin its boundaries (both signs, tolerance 0 and a set value, every weighing kind), its side effects and
// its refusals. Property tests: core.property.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import {
  actionItems, and, appraisals, auditLog, createDb, custodyEvents, custodyHandovers, customers, desc, eq, goldLotFreezes,
  goldLotOpeningLines, goldLotOpenings, goldLots, importBatches, jewels, loans, requests, sql,
} from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { HANDOVER_PURPOSES } from '@mmgc/domain';
import { ConflictError, NotFoundError, ValidationError } from '@mmgc/platform';
import { seedConcern } from '@mmgc/platform/testing';
import {
  assertLotMovable, assertLotReleasable, custodyConsistencyViolations, custodyReleaseGate, freezeLotInTx, lockLot, lockLots, lotPurityBreakdown, lotPurityBreakdowns,
  partyAtLot, recordCustodyEventInTx, recordOpeningInTx,
} from './core';
import {
  atLocation, lotAtCounter, markReceived, setTolerance, setupCustodyWorld, startRawHandover, startedAuditItem, withPerson, type CustodyWorld,
} from './test-support/world';

let t: TestDb;
let w: CustodyWorld;
const PHOTO = ['vault/gold-lots/x/custody/y/1.jpg'];
const NO_GEO = { status: 'NOT_REQUIRED' as const };

beforeAll(async () => {
  t = await createTestDb();
  w = await setupCustodyWorld(t.db);
});
afterAll(async () => { await t.drop(); });

const lotRow = async (id: string) => (await t.db.select().from(goldLots).where(eq(goldLots.id, id)))[0]!;

/** Counter → locker1 by hand-over, received by locker1 with `weighed` mg (the kernel), in one transaction. */
async function receiveAtLocker(lotId: string, weighed: number) {
  return t.db.transaction(async (tx) => {
    const from = atLocation(w.counterId, w.appraiser.id);
    const to = atLocation(w.locker1Id, w.locker1.id);
    const h = await startRawHandover(tx, lotId, from, to, w.appraiser);
    const r = await recordCustodyEventInTx(tx, w.locker1.actor, { lotId, kind: 'HANDOVER', from, to, weighedGrossMg: weighed, photoKeys: PHOTO, handoverId: h, geo: NO_GEO });
    await markReceived(tx, h, w.locker1, r.eventId, !r.withinTolerance);
    return r;
  });
}
/** Counter → the OH (a person) by hand-over, weighed `weighed`. */
async function receiveByOh(lotId: string, weighed: number) {
  return t.db.transaction(async (tx) => {
    const from = atLocation(w.counterId, w.appraiser.id);
    const to = withPerson(w.oh.id);
    const h = await startRawHandover(tx, lotId, from, to, w.appraiser);
    const r = await recordCustodyEventInTx(tx, w.oh.actor, { lotId, kind: 'HANDOVER', from, to, weighedGrossMg: weighed, photoKeys: PHOTO, handoverId: h, geo: NO_GEO });
    await markReceived(tx, h, w.oh, r.eventId, !r.withinTolerance);
    return r;
  });
}

const MISSING = '00000000-0000-4000-8000-000000000000';
/** Owner-only fixture: writes that a later stage makes (a release) while the triggers are bypassed (3b does them for real). */
const asOwnerBypassingTriggers = (fn: (tx: Parameters<Parameters<typeof t.db.transaction>[0]>[0]) => Promise<unknown>) =>
  t.db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await fn(tx);
  });

describe('lockLot / lockLots', () => {
  it('hold the rows until the transaction ends (another connection cannot take them), ascending id order, each once', async () => {
    const a = await lotAtCounter(t.db, w);
    const b = await lotAtCounter(t.db, w);
    const sorted = [a.id, b.id].sort();
    const other = new pg.Client({ connectionString: t.url });
    await other.connect();
    const tryLock = (id: string) => other.query('SELECT 1 FROM gold_lots WHERE id = $1 FOR UPDATE NOWAIT', [id]);
    try {
      await t.db.transaction(async (tx) => {
        const rows = await lockLots(tx, [sorted[1]!, sorted[0]!, sorted[1]!]);
        expect(rows.map((r) => r.id)).toEqual(sorted);
        expect(rows.find((r) => r.id === a.id)).toMatchObject({ lotNo: a.lotNo, location: 'COUNTER', locationId: w.counterId, holderStaffId: w.appraiser.id, lastEventSeq: 1, frozen: false });
        for (const id of sorted) await expect(tryLock(id)).rejects.toMatchObject({ code: '55P03' }); // lock_not_available
        expect(await lockLot(tx, a.id)).toMatchObject({ id: a.id }); // again in the same transaction: fine
      });
      await expect(tryLock(a.id)).resolves.toBeDefined(); // released at commit
      await t.db.transaction(async (tx) => {
        await lockLot(tx, b.id);
        await expect(tryLock(b.id)).rejects.toMatchObject({ code: '55P03' });
        await expect(tryLock(a.id)).resolves.toBeDefined(); // only the lot asked for
      });
    } finally {
      await other.end();
    }
  });
  it('a missing lot → NotFoundError (alone or among others); no ids → nothing locked', async () => {
    const a = await lotAtCounter(t.db, w);
    await expect(t.db.transaction((tx) => lockLot(tx, MISSING))).rejects.toBeInstanceOf(NotFoundError);
    await expect(t.db.transaction((tx) => lockLots(tx, [a.id, MISSING]))).rejects.toBeInstanceOf(NotFoundError);
    expect(await t.db.transaction((tx) => lockLots(tx, []))).toEqual([]);
  });
});

describe('partyAtLot (the from-side of the next event)', () => {
  const lot = { id: 'x', lotNo: 'LOT1', branchId: 'b', customerId: null, ownerKind: 'LOAN' as const, status: 'UNDER_LOAN' as const, referenceGrossMg: 1, referenceNetMg: 1, referencePhotoKeys: [], frozen: false, lastEventSeq: 1, version: 1 };
  it('a counter / locker with the person giving there; a person on the move; a customer', () => {
    expect(partyAtLot({ ...lot, location: 'LOCKER', locationId: 'L', holderStaffId: 'h' }, 'g')).toEqual({ kind: 'LOCATION', locationId: 'L', staffId: 'g' });
    expect(partyAtLot({ ...lot, location: 'COUNTER', locationId: 'C', holderStaffId: 'h' }, null)).toEqual({ kind: 'LOCATION', locationId: 'C', staffId: null });
    expect(partyAtLot({ ...lot, location: 'STAFF', locationId: null, holderStaffId: 'h' }, 'g')).toEqual({ kind: 'STAFF', locationId: null, staffId: 'h' });
    expect(partyAtLot({ ...lot, location: 'CUSTOMER', locationId: null, holderStaffId: null }, 'g')).toEqual({ kind: 'CUSTOMER', locationId: null, staffId: null });
  });
});

describe('every weighing kind freezes iff |difference| > tolerance — both signs, tolerance 0 and 10 mg, same transaction', () => {
  // Reference 10.250 g gross. Tolerance 0 (unset → 0, decision 28 Nov): −1 / +1 mg freeze, 0 does not.
  // Tolerance 10 mg: ±10 mg within (no freeze), ±11 mg beyond (freeze).
  const CASES: { tol: number; diffs: [number, boolean][] }[] = [
    { tol: 0, diffs: [[0, false], [1, true], [-1, true]] },
    { tol: 10, diffs: [[10, false], [-10, false], [11, true], [-11, true]] },
  ];
  for (const { tol, diffs } of CASES) {
    describe(`tolerance ${tol} mg`, () => {
      beforeEach(async () => { await setTolerance(t.db, tol); });
      for (const [d, freezes] of diffs) {
        it(`HANDOVER ${d > 0 ? '+' : ''}${d} mg → ${freezes ? 'frozen' : 'not frozen'}`, async () => {
          const lot = await lotAtCounter(t.db, w);
          const r = await receiveAtLocker(lot.id, 10_250 + d);
          expect(r).toMatchObject({ differenceMg: d, toleranceMg: tol, withinTolerance: !freezes, frozen: freezes });
          const row = await lotRow(lot.id);
          // The gold is with the receiver either way (it physically is), frozen or not.
          expect(row).toMatchObject({ frozen: freezes, location: 'LOCKER', locationId: w.locker1Id, holderStaffId: w.locker1.id, lastEventSeq: 2 });
          const fz = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot.id));
          expect(fz.map((f) => [f.cause, f.differenceMg, f.eventId])).toEqual(freezes ? [['WEIGHT_MISMATCH', d, r.eventId]] : []);
        });
        it(`AUDIT_WEIGH ${d > 0 ? '+' : ''}${d} mg → ${freezes ? 'frozen (AUDIT_MISMATCH), no move' : 'no freeze, no move'}`, async () => {
          const lot = await lotAtCounter(t.db, w);
          await receiveAtLocker(lot.id, 10_250);
          const item = await startedAuditItem(t.db, w, lot.id, w.locker1);
          const here = atLocation(w.locker1Id, w.locker1.id);
          const r = await t.db.transaction((tx) =>
            recordCustodyEventInTx(tx, w.locker1.actor, { lotId: lot.id, kind: 'AUDIT_WEIGH', from: here, to: here, weighedGrossMg: 10_250 + d, photoKeys: PHOTO, auditItemId: item, geo: NO_GEO }));
          expect(r).toMatchObject({ differenceMg: d, withinTolerance: !freezes, frozen: freezes });
          expect(await lotRow(lot.id)).toMatchObject({ frozen: freezes, location: 'LOCKER', holderStaffId: w.locker1.id, lastEventSeq: 3 });
          const fz = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot.id));
          expect(fz.map((f) => f.cause)).toEqual(freezes ? ['AUDIT_MISMATCH'] : []);
        });
        it(`VERIFICATION_WEIGH ${d > 0 ? '+' : ''}${d} mg on a frozen lot → stays frozen, ${freezes ? 'out of' : 'within'} tolerance recorded`, async () => {
          const lot = await lotAtCounter(t.db, w);
          await receiveByOh(lot.id, 10_250 + tol + 1); // beyond tolerance: frozen, with the OH
          const here = withPerson(w.oh.id);
          const r = await t.db.transaction((tx) =>
            recordCustodyEventInTx(tx, w.oh.actor, { lotId: lot.id, kind: 'VERIFICATION_WEIGH', from: here, to: here, weighedGrossMg: 10_250 + d, photoKeys: PHOTO, geo: NO_GEO }));
          expect(r).toMatchObject({ differenceMg: d, withinTolerance: !freezes, frozen: true, freezeId: null });
          expect(await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot.id))).toHaveLength(1); // one open freeze
        });
      }
    });
  }
  it('a photo-mismatch flag freezes even within tolerance (PHOTO_MISMATCH, raised by the receiver)', async () => {
    await setTolerance(t.db, 10);
    const lot = await lotAtCounter(t.db, w);
    const r = await t.db.transaction(async (tx) => {
      const from = atLocation(w.counterId, w.appraiser.id);
      const to = atLocation(w.locker1Id, w.locker1.id);
      const h = await startRawHandover(tx, lot.id, from, to, w.appraiser);
      const e = await recordCustodyEventInTx(tx, w.locker1.actor, {
        lotId: lot.id, kind: 'HANDOVER', from, to, weighedGrossMg: 10_250, photoKeys: PHOTO, handoverId: h, photoMismatchNote: 'Pendant missing from the chain', geo: NO_GEO,
      });
      await markReceived(tx, h, w.locker1, e.eventId, true);
      return e;
    });
    expect(r).toMatchObject({ withinTolerance: true, frozen: true });
    const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot.id));
    expect(f).toMatchObject({ cause: 'PHOTO_MISMATCH', raisedBy: w.locker1.id, note: 'Pendant missing from the chain' });
  });
});

describe('freezeLotInTx', () => {
  beforeAll(async () => { await setTolerance(t.db, 0); });
  it('alerts the branch OH and every MD (deduped per freeze), sets the flag, audits last; a second freeze is a no-op', async () => {
    const lot = await lotAtCounter(t.db, w);
    const r = await receiveAtLocker(lot.id, 10_130); // −120 mg
    const items = await t.db.select().from(actionItems).where(eq(actionItems.entityId, lot.id));
    expect(items.map((i) => [i.kind, i.assigneeRole, i.branchId, i.href]).sort()).toEqual([
      ['custody.lotFrozen', 'MD', null, `/custody/freezes/${r.freezeId}`],
      ['custody.lotFrozen', 'OH', w.branchId, `/custody/freezes/${r.freezeId}`],
    ]);
    expect(await lotRow(lot.id)).toMatchObject({ frozen: true, frozenReason: 'Weight differs from the reference (-120 mg)', frozenBy: null });
    const [last] = await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
    expect(last).toMatchObject({ action: 'custody.lot_frozen', entityId: lot.id, actorStaffId: null });
    expect(await t.db.transaction((tx) => freezeLotInTx(tx, w.oh.actor, { lotId: lot.id, cause: 'STAFF_FLAG', note: 'Looks different' })))
      .toEqual({ freezeId: r.freezeId, alreadyFrozen: true });
  });
  it('a staff flag needs the person and a note of at least 3 characters (as the domain schemas)', async () => {
    const lot = await lotAtCounter(t.db, w);
    await expect(t.db.transaction((tx) => freezeLotInTx(tx, null, { lotId: lot.id, cause: 'STAFF_FLAG', note: 'Seal cut' }))).rejects.toBeInstanceOf(ValidationError);
    await expect(t.db.transaction((tx) => freezeLotInTx(tx, w.locker1.actor, { lotId: lot.id, cause: 'STAFF_FLAG', note: ' ab ' }))).rejects.toThrow('at least 3 characters');
    await expect(t.db.transaction((tx) => freezeLotInTx(tx, w.locker1.actor, { lotId: lot.id, cause: 'STAFF_FLAG', note: null }))).rejects.toThrow('at least 3 characters');
    expect(await lotRow(lot.id)).toMatchObject({ frozen: false });
    const f = await t.db.transaction((tx) => freezeLotInTx(tx, w.locker1.actor, { lotId: lot.id, cause: 'STAFF_FLAG', note: 'Seal of the bag looks cut' }));
    expect(f.alreadyFrozen).toBe(false);
    expect(await lotRow(lot.id)).toMatchObject({ frozen: true, frozenBy: w.locker1.id });
  });
});

describe('refusals', () => {
  it('a frozen lot does not move (service), and the DB refuses it too', async () => {
    const lot = await lotAtCounter(t.db, w);
    await receiveAtLocker(lot.id, 10_000);
    const from = atLocation(w.locker1Id, w.locker1.id);
    await expect(t.db.transaction((tx) => recordCustodyEventInTx(tx, w.runner.actor, { lotId: lot.id, kind: 'HANDOVER', from, to: withPerson(w.runner.id), weighedGrossMg: 10_000, photoKeys: PHOTO, geo: NO_GEO })))
      .rejects.toBeInstanceOf(ConflictError);
    await expect(t.db.transaction(async (tx) => assertLotMovable(tx, await lockLot(tx, lot.id), 'TRANSFER'))).rejects.toBeInstanceOf(ConflictError);
    await expect(t.db.transaction(async (tx) => assertLotMovable(tx, await lockLot(tx, lot.id), 'VERIFICATION'))).resolves.toBeUndefined();
    await expect(t.db.transaction((tx) => assertLotReleasable(tx, lot.id))).rejects.toBeInstanceOf(ConflictError);
    await expect(t.db.update(goldLots).set({ location: 'COUNTER', locationId: w.counterId }).where(eq(goldLots.id, lot.id))).rejects.toThrow();
  });
  it('later stages\' purposes are refused until their release gate exists; VERIFICATION needs a frozen lot; one open hand-over per lot', async () => {
    const lot = await lotAtCounter(t.db, w);
    const check = (purpose: Parameters<typeof assertLotMovable>[2]) => t.db.transaction(async (tx) => assertLotMovable(tx, await lockLot(tx, lot.id), purpose));
    await expect(check('RETURN_TO_CUSTOMER')).rejects.toThrow('This comes with Stage 3b.');
    await expect(check('PLEDGE_DELIVERY')).rejects.toThrow('This comes with Stage 7.');
    await expect(check('TAKEOVER_COLLECTION')).rejects.toThrow('This comes with Stage 5.');
    await expect(check('VERIFICATION')).rejects.toBeInstanceOf(ValidationError);
    await expect(check('TRANSFER')).resolves.toBeUndefined();
    await startRawHandover(t.db, lot.id, atLocation(w.counterId, w.appraiser.id), atLocation(w.locker1Id, w.locker1.id), w.appraiser);
    await expect(check('TRANSFER')).rejects.toThrow(/already has hand-over HO\d+ waiting/);
    for (const purpose of HANDOVER_PURPOSES) {
      expect(await t.db.transaction((tx) => custodyReleaseGate(tx, { lotId: lot.id, purpose, jewelIds: null })), purpose).toBeNull(); // Stage 4 authorises nothing
    }
  });
  it('a released lot neither moves nor releases again', async () => {
    const lot = await lotAtCounter(t.db, w);
    await asOwnerBypassingTriggers((tx) => tx.update(goldLots).set({ status: 'RELEASED' }).where(eq(goldLots.id, lot.id)));
    await expect(t.db.transaction(async (tx) => assertLotMovable(tx, await lockLot(tx, lot.id), 'TRANSFER'))).rejects.toThrow(/released/);
    await expect(t.db.transaction((tx) => assertLotReleasable(tx, lot.id))).rejects.toThrow(/already been released/);
  });
  it('no device id on the session → sign in again; no photo → refused', async () => {
    const lot = await lotAtCounter(t.db, w);
    const from = atLocation(w.counterId, w.appraiser.id);
    const to = atLocation(w.locker1Id, w.locker1.id);
    await expect(t.db.transaction((tx) => recordCustodyEventInTx(tx, { ...w.locker1.actor, deviceId: null }, { lotId: lot.id, kind: 'HANDOVER', from, to, weighedGrossMg: 10_250, photoKeys: PHOTO, geo: NO_GEO })))
      .rejects.toThrow(/sign in again/);
    await expect(t.db.transaction((tx) => recordCustodyEventInTx(tx, w.locker1.actor, { lotId: lot.id, kind: 'HANDOVER', from, to, weighedGrossMg: 10_250, photoKeys: [], geo: NO_GEO })))
      .rejects.toThrow(/photo/);
  });
  it('the DB rejects a kernel call the hand-over does not allow (the giver receiving on the giver\'s phone)', async () => {
    const lot = await lotAtCounter(t.db, w);
    await expect(t.db.transaction(async (tx) => {
      const from = atLocation(w.counterId, w.appraiser.id);
      const to = atLocation(w.locker1Id, w.locker1.id);
      const h = await startRawHandover(tx, lot.id, from, to, w.appraiser);
      await recordCustodyEventInTx(tx, { ...w.locker1.actor, deviceId: w.appraiser.actor.deviceId }, { lotId: lot.id, kind: 'HANDOVER', from, to, weighedGrossMg: 10_250, photoKeys: PHOTO, handoverId: h, geo: NO_GEO });
    })).rejects.toThrow();
  });
});

describe('lotPurityBreakdown, recordOpeningInTx (Q14) and assertLotReleasable', () => {
  it('per purity: the jewels still in the lot; released jewels drop out; an opening lot uses its lines', async () => {
    // A lot with three jewels (two 916, one 750).
    const [c] = await t.db.insert(customers).values({ cid: 'CID9990', branchId: w.branchId, fullName: 'K', nameNormalised: 'k' }).returning();
    const [ap] = await t.db.insert(appraisals).values({ customerId: c!.id, branchId: w.branchId, appraiserStaffId: w.appraiser.id }).returning();
    const js = await t.db.insert(jewels).values([
      { appraisalId: ap!.id, lineNo: 1, description: 'Chain', category: 'CHAIN', grossMg: 10_250, stoneMg: 250, netMg: 10_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: w.appraiser.id },
      { appraisalId: ap!.id, lineNo: 2, description: 'Ring', category: 'RING', grossMg: 3_000, stoneMg: 0, netMg: 3_000, testedPurityPpt: 916, purityPpt: 916, testMethod: 'XRF', createdBy: w.appraiser.id },
      { appraisalId: ap!.id, lineNo: 3, description: 'Coin', category: 'COIN', grossMg: 2_000, stoneMg: 0, netMg: 2_000, testedPurityPpt: 750, purityPpt: 750, testMethod: 'XRF', createdBy: w.appraiser.id },
    ]).returning();
    await t.db.update(appraisals).set({ status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 15_000, metalValuePaise: 1n }).where(eq(appraisals.id, ap!.id));
    await t.db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, ap!.id));
    const lot = await lotAtCounter(t.db, w, { gross: 15_250, net: 15_000 });
    await t.db.update(jewels).set({ goldLotId: lot.id }).where(eq(jewels.appraisalId, ap!.id));
    // 916: 10.250 + 3.000 = 13.250 g gross, 10.000 + 3.000 = 13.000 g net, 2 jewels; 750: 2.000 / 2.000, 1 jewel.
    expect(await lotPurityBreakdown(t.db, lot.id)).toEqual([
      { purityPpt: 916, grossMg: 13_250, netMg: 13_000, jewelCount: 2 },
      { purityPpt: 750, grossMg: 2_000, netMg: 2_000, jewelCount: 1 },
    ]);
    await expect(t.db.transaction((tx) => assertLotReleasable(tx, lot.id, [js[0]!.id, js[2]!.id]))).resolves.toBeUndefined();
    await expect(t.db.transaction((tx) => assertLotReleasable(tx, lot.id, [MISSING]))).rejects.toBeInstanceOf(ValidationError);
    // The ring is released (3b's part release; here as the owner): it drops out of the 916 line and cannot be released again.
    const [req] = await t.db.insert(requests).values({
      ref: `REQ${randomBytes(4).readUInt32BE() % 900_000 + 100_000}`, type: 'GOLD_LOAN', chainVersion: 2, customerId: c!.id, branchId: w.branchId, status: 'CANCELLED',
      amountPaise: 1n, raisedBy: w.oh.id, closedAt: new Date(),
    }).returning();
    await asOwnerBypassingTriggers((tx) => tx.update(jewels).set({ releasedAt: new Date(), releasedByRequestId: req!.id }).where(eq(jewels.id, js[1]!.id)));
    expect(await lotPurityBreakdown(t.db, lot.id)).toEqual([
      { purityPpt: 916, grossMg: 10_250, netMg: 10_000, jewelCount: 1 },
      { purityPpt: 750, grossMg: 2_000, netMg: 2_000, jewelCount: 1 },
    ]);
    await expect(t.db.transaction((tx) => assertLotReleasable(tx, lot.id, [js[0]!.id, js[1]!.id]))).rejects.toThrow(/released already/);
    await expect(t.db.transaction((tx) => assertLotReleasable(tx, lot.id, [js[0]!.id]))).resolves.toBeUndefined();
  });
  it('an opening lot: the lot at a locker with its OPENING event (confirmer\'s device), its lines are its purities, the loan points at it', async () => {
    const grc = await seedConcern(t.db, 'GRC');
    const [c] = await t.db.insert(customers).values({ cid: 'CID9991', branchId: w.branchId, fullName: 'Imported', nameNormalised: 'imported' }).returning();
    const [b] = await t.db.insert(importBatches).values({
      fileName: 'g.xlsx', fileSha256: randomBytes(32).toString('hex'), s3Key: 'imports/g', mime: 'application/octet-stream', sizeBytes: 1, status: 'COMMITTED',
      uploadedBy: w.md.id, acceptedBy: w.md.id, acceptedAt: new Date(), committedBy: w.md.id, committedAt: new Date(),
    }).returning();
    const [loan] = await t.db.insert(loans).values({ customerId: c!.id, concernId: grc.id, type: 'GOLD', subHead: 'GRC 5970', principalPaise: 100n, source: 'IMPORT', importBatchId: b!.id }).returning();
    const [o] = await t.db.transaction(async (tx) => {
      const rows = await tx.insert(goldLotOpenings).values({
        loanId: loan!.id, branchId: w.branchId, grossMg: 12_000, netMg: 11_500, jewelCount: 3, photoKeys: PHOTO, registeredBy: w.locker1.id, registeredDeviceId: w.locker1.actor.deviceId,
      }).returning();
      await tx.insert(goldLotOpeningLines).values([
        { openingId: rows[0]!.id, lineNo: 1, purityPpt: 916, grossMg: 9_000, netMg: 8_500, jewelCount: 2, description: 'Chains' },
        { openingId: rows[0]!.id, lineNo: 2, purityPpt: 750, grossMg: 3_000, netMg: 3_000, jewelCount: 1, description: 'Bangle' },
      ]);
      return rows;
    });
    const lotId = await t.db.transaction(async (tx) => {
      const [lot] = await tx.insert(goldLots).values({
        lotNo: 'LOT990001', ownerKind: 'LOAN', customerId: c!.id, branchId: w.branchId, referenceGrossMg: 12_000, referenceNetMg: 11_500, referencePhotoKeys: PHOTO,
        location: 'LOCKER', locationId: w.locker1Id, holderStaffId: w.locker1.id,
      }).returning();
      const e = await recordOpeningInTx(tx, w.oh.actor, { lotId: lot!.id, locationId: w.locker1Id, holderStaffId: w.locker1.id, photoKeys: PHOTO });
      expect(e).toMatchObject({ seq: 1, differenceMg: 0, withinTolerance: true });
      await tx.update(loans).set({ goldLotId: lot!.id }).where(eq(loans.id, loan!.id));
      await tx.update(goldLotOpenings).set({ status: 'CONFIRMED', decidedBy: w.oh.id, decidedDeviceId: w.oh.actor.deviceId, decidedAt: new Date(), lotId: lot!.id })
        .where(eq(goldLotOpenings.id, o!.id));
      return lot!.id;
    });
    expect(await lotRow(lotId)).toMatchObject({ location: 'LOCKER', holderStaffId: w.locker1.id, lastEventSeq: 1 });
    const [ev] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.lotId, lotId));
    expect(ev).toMatchObject({ kind: 'OPENING', weightSource: 'SCALE', recordedBy: w.oh.id, deviceId: w.oh.actor.deviceId });
    expect(await lotPurityBreakdown(t.db, lotId)).toEqual([
      { purityPpt: 916, grossMg: 9_000, netMg: 8_500, jewelCount: 2 },
      { purityPpt: 750, grossMg: 3_000, netMg: 3_000, jewelCount: 1 },
    ]);
  });
});

describe('lotPurityBreakdowns (bulk, integration E for track D\'s position — I4b)', () => {
  it('equals lotPurityBreakdown for every lot (jewel lots, a released jewel, an opening lot, a lot with no jewels) and gives an empty list for an unknown id', async () => {
    const ids = (await t.db.select({ id: goldLots.id }).from(goldLots)).map((r) => r.id);
    expect(ids.length).toBeGreaterThan(3);
    const bulk = await lotPurityBreakdowns(t.db, [...ids, MISSING]);
    for (const id of ids) expect(bulk.get(id), id).toEqual(await lotPurityBreakdown(t.db, id));
    expect(bulk.get(MISSING)).toEqual([]);
    expect((await lotPurityBreakdowns(t.db, [])).size).toBe(0);
  });
});

describe('custodyConsistencyViolations', () => {
  it('is empty after kernel work and names a lot whose cache was tampered with (triggers bypassed as the owner)', async () => {
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
    const lot = await lotAtCounter(t.db, w);
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.update(goldLots).set({ holderStaffId: w.runner.id }).where(eq(goldLots.id, lot.id));
    });
    expect(await custodyConsistencyViolations(t.db)).toEqual([{ lotId: lot.id, lotNo: lot.lotNo, problem: 'PLACE' }]);
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.update(goldLots).set({ holderStaffId: w.appraiser.id, frozen: true, frozenReason: 'x', frozenAt: new Date() }).where(eq(goldLots.id, lot.id));
    });
    expect(await custodyConsistencyViolations(t.db)).toEqual([{ lotId: lot.id, lotNo: lot.lotNo, problem: 'FROZEN_FLAG' }]);
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.update(goldLots).set({ frozen: false, frozenReason: null, frozenAt: null }).where(eq(goldLots.id, lot.id));
    });
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});

describe('as the app user (the grants hold for the kernel)', () => {
  const USER = `mmgc_cust_t${randomBytes(4).toString('hex')}`;
  const PASS = randomBytes(18).toString('hex');
  let app: ReturnType<typeof createDb>;
  beforeAll(async () => {
    const owner = new pg.Client({ connectionString: t.url });
    await owner.connect();
    await owner.query(`CREATE ROLE ${USER} LOGIN PASSWORD '${PASS}' IN ROLE mmgc_app`);
    // As ensureAppDbUser does (catalogue-derived): no UPDATE / DELETE / TRUNCATE where forbid_mutation forbids it.
    const g = await owner.query(`SELECT c.relname AS t, bool_or((tg.tgtype::int & 16) <> 0) AS u, bool_or((tg.tgtype::int & 8) <> 0) AS d
      FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_proc p ON p.oid = tg.tgfoid WHERE p.proname = 'forbid_mutation' GROUP BY c.relname`);
    for (const r of g.rows as { t: string; u: boolean; d: boolean }[]) {
      const privs = [r.u && 'UPDATE', r.d && 'DELETE', 'TRUNCATE'].filter(Boolean).join(', ');
      await owner.query(`REVOKE ${privs} ON public."${r.t}" FROM mmgc_app, ${USER}`);
    }
    await owner.end();
    const u = new URL(t.url);
    u.username = USER;
    u.password = PASS;
    app = createDb(u.toString(), { max: 2 });
  });
  afterAll(async () => {
    await app.pool.end();
    const admin = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
    await admin.connect();
    await admin.query(`DROP OWNED BY ${USER}`).catch(() => undefined);
    await admin.query(`DROP ROLE IF EXISTS ${USER}`).catch(() => undefined);
    await admin.end();
  });
  it('the kernel weighs, moves and freezes as the app user; the app user cannot move a lot by hand or rewrite an event', async () => {
    const lot = await lotAtCounter(t.db, w);
    const r = await app.db.transaction(async (tx) => {
      const from = atLocation(w.counterId, w.appraiser.id);
      const to = atLocation(w.locker1Id, w.locker1.id);
      const h = await startRawHandover(tx, lot.id, from, to, w.appraiser);
      const e = await recordCustodyEventInTx(tx, w.locker1.actor, { lotId: lot.id, kind: 'HANDOVER', from, to, weighedGrossMg: 10_200, photoKeys: PHOTO, handoverId: h, geo: NO_GEO });
      await markReceived(tx, h, w.locker1, e.eventId, !e.withinTolerance);
      return e;
    });
    expect(r.frozen).toBe(true);
    await expect(app.db.update(goldLots).set({ frozen: false, frozenReason: null, frozenAt: null }).where(eq(goldLots.id, lot.id))).rejects.toMatchObject({ cause: { code: 'P0001' } });
    await expect(app.db.update(custodyEvents).set({ weighedGrossMg: 10_250 }).where(eq(custodyEvents.lotId, lot.id))).rejects.toMatchObject({ cause: { code: '42501' } });
    await expect(app.db.delete(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot.id))).rejects.toMatchObject({ cause: { code: '42501' } });
    const [h] = await t.db.select().from(custodyHandovers).where(and(eq(custodyHandovers.lotId, lot.id)));
    expect(h!.status).toBe('RECEIVED_FROZEN');
  });
});
