// Stage 4 contracts part 2 — property tests of the custody kernel against a real database (fast-check, smaller N):
// 1. any sequence of kernel calls (hand-overs between counter / lockers / people with random weights, verification
//    weighs, unfreezes) leaves the DB equal to custodyReplay(events), the consistency query empty, and
//    Σ reference weight by place = Σ lots held;
// 2. frozen lots move only by VERIFICATION (a HANDOVER is refused and changes nothing);
// 3. every weighing kind freezes iff |difference| > tolerance (both signs; tolerance 0 and a set value), and the freeze
//    is written in the same transaction as the weighing.
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, custodyEvents, custodyLocations, eq, goldLotFreezes, goldLotUnfreezeRequests, goldLots, inArray, isNull, type Tx } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { HANDOVER_PURPOSES, custodyReplay, placeKey, positionTotals, type CustodyParty } from '@mmgc/domain';
import { ConflictError } from '@mmgc/platform';
import { assertLotMovable, custodyConsistencyViolations, lockLot, partyAtLot, recordCustodyEventInTx } from './core';
import {
  atLocation, lotAtCounter, markReceived, setTolerance, setupCustodyWorld, startRawHandover, startedAuditItem, withPerson, type CustodyWorld, type Person,
} from './test-support/world';

const RUNS = Number(process.env.FC_DB_RUNS ?? 12);
let t: TestDb;
let w: CustodyWorld;
const PHOTO = ['vault/gold-lots/p/custody/q/1.jpg'];
const NO_GEO = { status: 'NOT_REQUIRED' as const };

beforeAll(async () => {
  t = await createTestDb();
  w = await setupCustodyWorld(t.db);
});
afterAll(async () => { await t.drop(); });

type Dest = 'COUNTER' | 'LOCKER1' | 'LOCKER2' | 'RUNNER' | 'OH';
const people = () => [w.appraiser, w.locker1, w.locker2, w.runner, w.oh, w.oh2, w.md];
const personById = (id: string): Person => people().find((p) => p.id === id)!;
/** The person who gives from a counter / locker (anyone there; the world uses one per place). */
const personAt = (locationId: string): Person => (locationId === w.counterId ? w.appraiser : locationId === w.locker1Id ? w.locker1 : w.locker2);
const destParty = (d: Dest): { party: CustodyParty; receiver: Person } => {
  switch (d) {
    case 'COUNTER': return { party: atLocation(w.counterId, w.appraiser.id), receiver: w.appraiser };
    case 'LOCKER1': return { party: atLocation(w.locker1Id, w.locker1.id), receiver: w.locker1 };
    case 'LOCKER2': return { party: atLocation(w.locker2Id, w.locker2.id), receiver: w.locker2 };
    case 'RUNNER': return { party: withPerson(w.runner.id), receiver: w.runner };
    default: return { party: withPerson(w.oh.id), receiver: w.oh };
  }
};

/** A hand-over of the lot to `dest`, received through the kernel with `weighed`; returns false when not applicable. */
async function handOver(lotId: string, dest: Dest, diff: number): Promise<'moved' | 'skipped' | 'refused'> {
  const { party: to, receiver } = destParty(dest);
  try {
    return await t.db.transaction(async (tx) => {
      const lot = await lockLot(tx, lotId);
      const giver = lot.location === 'STAFF' ? personById(lot.holderStaffId!) : personAt(lot.locationId!);
      if (giver.id === receiver.id) return 'skipped';
      const from = partyAtLot(lot, giver.id);
      if (lot.frozen) {
        // Property 2: every purpose but VERIFICATION is refused by the service check and the DB refuses the hand-over row
        // (savepoint); then the kernel refuses the weighing itself (no hand-over row needed to prove it).
        for (const p of HANDOVER_PURPOSES.filter((x) => x !== 'VERIFICATION')) {
          await expect(assertLotMovable(tx, lot, p), p).rejects.toThrow();
        }
        await expect(tx.transaction((sp) => startRawHandover(sp, lotId, from, to, giver))).rejects.toThrow();
        await recordCustodyEventInTx(tx, receiver.actor, { lotId, kind: 'HANDOVER', from, to, weighedGrossMg: lot.referenceGrossMg + diff, photoKeys: PHOTO, geo: NO_GEO });
        return 'moved';
      }
      const h = await startRawHandover(tx, lotId, from, to, giver);
      const r = await recordCustodyEventInTx(tx, receiver.actor, { lotId, kind: 'HANDOVER', from, to, weighedGrossMg: lot.referenceGrossMg + diff, photoKeys: PHOTO, handoverId: h, geo: NO_GEO });
      await markReceived(tx, h, receiver, r.eventId, !r.withinTolerance);
      return 'moved';
    });
  } catch (e) {
    if (e instanceof ConflictError) return 'refused';
    throw e;
  }
}

/** The OH verifies a frozen lot: designation, then a VERIFICATION hand-over to the OH, or a weigh in place when held. */
async function verify(lotId: string, diff: number): Promise<void> {
  await t.db.transaction(async (tx) => {
    const lot = await lockLot(tx, lotId);
    if (!lot.frozen) return;
    const [f] = await tx.select().from(goldLotFreezes).where(and(eq(goldLotFreezes.lotId, lotId), isNull(goldLotFreezes.unfrozenAt)));
    if (!f!.verificationDesignatedBy) {
      await tx.update(goldLotFreezes).set({ verificationDesignatedBy: w.oh.id, verificationDesignatedAt: new Date() }).where(eq(goldLotFreezes.id, f!.id));
    }
    const here = withPerson(w.oh.id);
    if (lot.location === 'STAFF' && lot.holderStaffId === w.oh.id) {
      await recordCustodyEventInTx(tx, w.oh.actor, { lotId, kind: 'VERIFICATION_WEIGH', from: here, to: here, weighedGrossMg: lot.referenceGrossMg + diff, photoKeys: PHOTO, geo: NO_GEO });
      return;
    }
    const giver = lot.location === 'STAFF' ? personById(lot.holderStaffId!) : personAt(lot.locationId!);
    const from = partyAtLot(lot, giver.id);
    const h = await startRawHandover(tx, lotId, from, here, giver, 'VERIFICATION');
    const r = await recordCustodyEventInTx(tx, w.oh.actor, { lotId, kind: 'VERIFICATION_WEIGH', from, to: here, weighedGrossMg: lot.referenceGrossMg + diff, photoKeys: PHOTO, handoverId: h, geo: NO_GEO });
    await markReceived(tx, h, w.oh, r.eventId, !r.withinTolerance);
  });
}

/** OH proposes, a different MD approves and the freeze is lifted in one transaction (what A's decideUnfreeze does). */
async function unfreeze(lotId: string): Promise<void> {
  const [f] = await t.db.select().from(goldLotFreezes).where(and(eq(goldLotFreezes.lotId, lotId), isNull(goldLotFreezes.unfrozenAt)));
  if (!f) return;
  const [v] = await t.db.select().from(custodyEvents)
    .where(and(eq(custodyEvents.lotId, lotId), eq(custodyEvents.kind, 'VERIFICATION_WEIGH'))).orderBy(asc(custodyEvents.seq));
  if (!v || v.createdAt < f.raisedAt) return;
  const [req] = await t.db.insert(goldLotUnfreezeRequests).values({ freezeId: f.id, proposedBy: w.oh.id, investigationNote: 'Scale checked; weight explained', verificationEventId: v.id }).returning();
  await t.db.transaction(async (tx: Tx) => {
    await lockLot(tx, lotId);
    await tx.update(goldLotUnfreezeRequests).set({ decision: 'APPROVE', decidedBy: w.md.id, decidedAt: new Date() }).where(eq(goldLotUnfreezeRequests.id, req!.id));
    await tx.update(goldLotFreezes).set({ unfrozenByRequestId: req!.id, unfrozenAt: new Date() }).where(eq(goldLotFreezes.id, f.id));
    await tx.update(goldLots).set({ frozen: false, frozenReason: null, frozenAt: null, frozenBy: null }).where(eq(goldLots.id, lotId));
  });
}

/** DB state = custodyReplay(events) for these lots; the consistency query is empty; Σ by place = Σ held. */
async function checkInvariants(lotIds: string[]): Promise<void> {
  const events = await t.db
    .select({ e: custodyEvents, kind: custodyLocations.kind })
    .from(custodyEvents).leftJoin(custodyLocations, eq(custodyLocations.id, custodyEvents.toLocationId))
    .where(inArray(custodyEvents.lotId, lotIds));
  const replay = custodyReplay(events.map(({ e, kind }) => ({
    lotId: e.lotId, seq: e.seq, kind: e.kind, to: { kind: e.toKind, locationId: e.toLocationId, staffId: e.toStaffId }, toLocationKind: kind,
  })));
  const lots = await t.db.select().from(goldLots).where(inArray(goldLots.id, lotIds));
  for (const l of lots) {
    expect(replay.get(l.id)).toEqual({ lastSeq: l.lastEventSeq, place: { location: l.location, locationId: l.locationId, holderStaffId: l.holderStaffId } });
  }
  expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  const totals = positionTotals(lots.map((l) => ({
    lotId: l.id, location: l.location, locationId: l.locationId, holderStaffId: l.holderStaffId, status: l.status, frozen: l.frozen,
    referenceGrossMg: l.referenceGrossMg, referenceNetMg: l.referenceNetMg,
  })));
  // Σ reference weight by place, from the event trail (replay) = Σ of the lots each place holds (DB), and every lot counted once.
  const fromEvents = new Map<string, { count: number; grossMg: number; netMg: number }>();
  for (const l of lots) {
    const k = placeKey(replay.get(l.id)!.place);
    const b = fromEvents.get(k) ?? { count: 0, grossMg: 0, netMg: 0 };
    fromEvents.set(k, { count: b.count + 1, grossMg: b.grossMg + l.referenceGrossMg, netMg: b.netMg + l.referenceNetMg });
  }
  expect(totals.byPlace).toEqual(fromEvents);
  const sum = (k: 'count' | 'grossMg' | 'netMg') => [...totals.byPlace.values()].reduce((s, x) => s + x[k], 0);
  expect({ count: sum('count'), grossMg: sum('grossMg'), netMg: sum('netMg') }).toEqual({
    count: lots.length, grossMg: lots.reduce((s, l) => s + l.referenceGrossMg, 0), netMg: lots.reduce((s, l) => s + l.referenceNetMg, 0),
  });
  expect(totals.total).toEqual({ count: lots.length, grossMg: sum('grossMg'), netMg: sum('netMg') });
}

const arbCommand = fc.oneof(
  fc.record({ op: fc.constant('move' as const), lot: fc.nat(1), dest: fc.constantFrom<Dest>('COUNTER', 'LOCKER1', 'LOCKER2', 'RUNNER', 'OH'), diff: fc.integer({ min: -12, max: 12 }) }),
  fc.record({ op: fc.constant('verify' as const), lot: fc.nat(1), diff: fc.integer({ min: -3, max: 3 }) }),
  fc.record({ op: fc.constant('unfreeze' as const), lot: fc.nat(1) }),
);

describe('custody kernel — properties (real DB)', () => {
  it('any sequence of kernel calls keeps the DB equal to the replay of its events; frozen lots move only by VERIFICATION', async () => {
    await fc.assert(fc.asyncProperty(fc.constantFrom(0, 5), fc.array(arbCommand, { minLength: 1, maxLength: 8 }), async (tol, cmds) => {
      await setTolerance(t.db, tol);
      const lots = [await lotAtCounter(t.db, w), await lotAtCounter(t.db, w)];
      const ids = lots.map((l) => l.id);
      for (const c of cmds) {
        const lotId = ids[c.lot]!;
        if (c.op === 'move') {
          const before = (await t.db.select().from(goldLots).where(eq(goldLots.id, lotId)))[0]!;
          const r = await handOver(lotId, c.dest, c.diff);
          if (before.frozen) {
            expect(r === 'refused' || r === 'skipped').toBe(true);
            const after = (await t.db.select().from(goldLots).where(eq(goldLots.id, lotId)))[0]!;
            expect({ ...after, updatedAt: null }).toEqual({ ...before, updatedAt: null });
          } else if (r === 'moved') {
            const after = (await t.db.select().from(goldLots).where(eq(goldLots.id, lotId)))[0]!;
            expect(after.frozen).toBe(Math.abs(c.diff) > tol); // the freeze rule, inside the sequence too
          }
        } else if (c.op === 'verify') {
          await verify(lotId, c.diff);
        } else {
          await unfreeze(lotId);
        }
        await checkInvariants(ids);
      }
    }), { numRuns: RUNS });
  });

  it('every weighing kind freezes iff |difference| > tolerance, in the same transaction (both signs; tolerance 0 and a set value)', async () => {
    await fc.assert(fc.asyncProperty(
      fc.constantFrom('HANDOVER' as const, 'AUDIT_WEIGH' as const, 'VERIFICATION_WEIGH' as const),
      fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 50 })),
      fc.integer({ min: -60, max: 60 }),
      async (kind, tol, diff) => {
        await setTolerance(t.db, tol);
        const lot = await lotAtCounter(t.db, w);
        let eventId: string;
        let frozenBefore = false;
        if (kind === 'HANDOVER') {
          const res = await t.db.transaction(async (tx) => {
            const from = atLocation(w.counterId, w.appraiser.id);
            const to = atLocation(w.locker1Id, w.locker1.id);
            const h = await startRawHandover(tx, lot.id, from, to, w.appraiser);
            const r = await recordCustodyEventInTx(tx, w.locker1.actor, { lotId: lot.id, kind, from, to, weighedGrossMg: 10_250 + diff, photoKeys: PHOTO, handoverId: h, geo: NO_GEO });
            await markReceived(tx, h, w.locker1, r.eventId, !r.withinTolerance);
            return r;
          });
          eventId = res.eventId;
        } else if (kind === 'AUDIT_WEIGH') {
          expect(await handOver(lot.id, 'LOCKER1', 0)).toBe('moved');
          const item = await startedAuditItem(t.db, w, lot.id, w.locker1);
          const here = atLocation(w.locker1Id, w.locker1.id);
          eventId = (await t.db.transaction((tx) => recordCustodyEventInTx(tx, w.locker1.actor, { lotId: lot.id, kind, from: here, to: here, weighedGrossMg: 10_250 + diff, photoKeys: PHOTO, auditItemId: item, geo: NO_GEO }))).eventId;
        } else {
          expect(await handOver(lot.id, 'OH', tol + 1)).toBe('moved'); // frozen beyond tolerance, with the OH
          frozenBefore = true;
          const here = withPerson(w.oh.id);
          eventId = (await t.db.transaction((tx) => recordCustodyEventInTx(tx, w.oh.actor, { lotId: lot.id, kind, from: here, to: here, weighedGrossMg: 10_250 + diff, photoKeys: PHOTO, geo: NO_GEO }))).eventId;
        }
        const [e] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.id, eventId));
        expect(e).toMatchObject({ differenceMg: diff, toleranceMg: tol, withinTolerance: Math.abs(diff) <= tol });
        const [l] = await t.db.select().from(goldLots).where(eq(goldLots.id, lot.id));
        expect(l!.frozen).toBe(frozenBefore || Math.abs(diff) > tol);
        if (!frozenBefore && Math.abs(diff) > tol) {
          const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot.id));
          expect(f).toMatchObject({ eventId, differenceMg: diff, createdTxid: e!.createdTxid }); // the same transaction
        }
      },
    ), { numRuns: RUNS * 2 });
  });
});
