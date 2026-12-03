// Stage 4 · A — freeze, verification and the two-person unfreeze against a real database: a staff flag, the OH's
// designation and verification weighing, the OH's proposal (Q7a), the excluded people (Q7b), the reference correction
// (Q7c), the MD's decision (proposer ≠ confirmer, service and DB), the unset-setting refusal and a race of two MDs.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  actionItems, and, auditLog, createDb, custodyEvents, desc, eq, goldLotChanges, goldLotFreezes, goldLotUnfreezeRequests, goldLots, isNull, lockerAuditItems, settings, sql, staff,
} from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { custodyPhotoS3Key } from '@mmgc/domain';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, createActionItem } from '@mmgc/platform';
import { makeStaff } from '@mmgc/platform/testing';
import { getFreezePage } from './a-pages';
import { custodyConsistencyViolations } from './core';
import { decideUnfreeze, designateVerification, flagLot, proposeUnfreeze, weighForVerification } from './freeze';
import { receiveHandover, startHandover } from './handover';
import { lotAtCounter, setTolerance, setupCustodyWorld, startedAuditItem, type CustodyWorld } from './test-support/world';

let t: TestDb;
let w: CustodyWorld;
const NO_GEO = { status: 'NOT_REQUIRED' as const };
const HERE = { status: 'OK' as const, lat: 13.08, lng: 80.27, accuracyM: 10 };

async function saveSetting(db: TestDb, key: string, value: unknown) {
  const rows = await db.db.select({ v: settings.version }).from(settings).where(eq(settings.key, key));
  await db.db.insert(settings).values({ key, version: Math.max(0, ...rows.map((r) => r.v)) + 1, value });
}
const UNFREEZE_STRICT = { excludeInvolvedStaff: true, allowReferenceCorrection: true };

beforeAll(async () => {
  t = await createTestDb();
  w = await setupCustodyWorld(t.db);
  await setTolerance(t.db, 0);
  await saveSetting(t, 'custody.runnerLocation', { whenUnavailable: 'REFUSE' });
  await saveSetting(t, 'custody.unfreeze', UNFREEZE_STRICT);
});
afterAll(async () => { await t.drop(); });

const lotRow = async (id: string) => (await t.db.select().from(goldLots).where(eq(goldLots.id, id)))[0]!;
const photo = (lotId: string, scopeId: string) => custodyPhotoS3Key(lotId, scopeId, randomUUID(), 'image/jpeg');
const openItems = (dedupeKey: string) => t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, dedupeKey), isNull(actionItems.doneAt)));
const nameOf = async (id: string) => (await t.db.select({ name: staff.name }).from(staff).where(eq(staff.id, id)))[0]!.name;
const lastAudit = async () => (await t.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1))[0]!;

/** A lot frozen in the OH's hands: counter → locker1 (exact) → OH, received 120 mg light (the E2E story). */
async function frozenWithOh() {
  const lot = await lotAtCounter(t.db, w);
  const a = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
  await receiveHandover(t.db, w.locker1.actor, { handoverId: a.handoverId, weighedGrossGrams: '10.250', photoKeys: [photo(lot.id, a.handoverId)], geo: NO_GEO });
  const b = await startHandover(t.db, w.locker1.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'STAFF', staffId: w.oh.id }, geo: HERE });
  const r = await receiveHandover(t.db, w.oh.actor, { handoverId: b.handoverId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, b.handoverId)], geo: HERE });
  expect(r.status).toBe('RECEIVED_FROZEN');
  return { lot, freezeId: r.freezeId!, handoverId: b.handoverId };
}

/** A lot frozen in locker1 (received 50 mg light from the counter), then handed to oh2 for verification. */
async function frozenInLocker() {
  const lot = await lotAtCounter(t.db, w);
  const a = await startHandover(t.db, w.appraiser.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: NO_GEO });
  const r = await receiveHandover(t.db, w.locker1.actor, { handoverId: a.handoverId, weighedGrossGrams: '10.200', photoKeys: [photo(lot.id, a.handoverId)], geo: NO_GEO });
  return { lot, freezeId: r.freezeId! };
}

describe('flagLot', () => {
  it('a person freezes a lot with a note (STAFF_FLAG): items for the OH and the MDs, audit last; a second flag adds no freeze but is recorded', async () => {
    const lot = await lotAtCounter(t.db, w);
    await expect(flagLot(t.db, w.locker1.actor, { lotId: lot.id, note: 'x' })).rejects.toBeInstanceOf(ValidationError);
    await expect(flagLot(t.db, w.locker1.actor, { lotId: lot.id, note: 'Seal of the pouch torn', photoKeys: [photo(lot.id, randomUUID())] }))
      .rejects.toThrow(/photos/);
    const r = await flagLot(t.db, w.locker1.actor, { lotId: lot.id, note: 'Seal of the pouch torn', photoKeys: [photo(lot.id, lot.id)] });
    expect(r.alreadyFrozen).toBe(false);
    const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.id, r.freezeId));
    expect(f).toMatchObject({ cause: 'STAFF_FLAG', raisedBy: w.locker1.id, note: 'Seal of the pouch torn', eventId: null });
    expect(await lotRow(lot.id)).toMatchObject({ frozen: true, frozenBy: w.locker1.id, frozenReason: 'Flagged by staff' });
    expect(await openItems(`custody.lotFrozen:${r.freezeId}:OH`)).toHaveLength(1);
    expect(await openItems(`custody.lotFrozen:${r.freezeId}:MD`)).toHaveLength(1);
    expect(await lastAudit()).toMatchObject({ action: 'custody.lot_flagged', entityId: lot.id });
    const again = await flagLot(t.db, w.oh.actor, { lotId: lot.id, note: 'Also looks odd' });
    expect(again).toEqual({ freezeId: r.freezeId, alreadyFrozen: true });
    expect(await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot.id))).toHaveLength(1);
    // R2: the second flag is a new fact — its note on the audit row, the OH and the MDs told, shown on the freeze page.
    expect(await lastAudit()).toMatchObject({ action: 'custody.lot_flagged', entityId: lot.id, actorStaffId: w.oh.id, reason: 'Also looks odd',
      after: { freezeId: r.freezeId, alreadyFrozen: true } });
    const flagged = await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, lot.id), sql`${actionItems.dedupeKey} LIKE 'custody.lotFlagged:%'`, isNull(actionItems.doneAt)));
    expect(flagged.map((i) => i.assigneeRole).sort()).toEqual(['MD', 'OH']);
    expect((await getFreezePage(t.db, w.md.actor, r.freezeId)).laterFlags).toMatchObject([{ byName: await nameOf(w.oh.id), note: 'Also looks odd' }]);
  });

  it('a field runner cannot flag a lot they neither hold nor are due to receive (not found)', async () => {
    const lot = await lotAtCounter(t.db, w);
    await expect(flagLot(t.db, w.runner.actor, { lotId: lot.id, note: 'looks wrong' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(flagLot(t.db, w.md.actor, { lotId: randomUUID(), note: 'looks wrong' })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('verification', () => {
  it('an OH designates once (another OH is refused; the same OH again is a no-op); the DB refuses a non-OH designation', async () => {
    const { freezeId } = await frozenInLocker();
    await expect(designateVerification(t.db, w.locker1.actor, { freezeId })).rejects.toBeInstanceOf(ForbiddenError);
    await designateVerification(t.db, w.oh2.actor, { freezeId });
    await designateVerification(t.db, w.oh2.actor, { freezeId });
    await expect(designateVerification(t.db, w.oh.actor, { freezeId })).rejects.toThrow(/Another OH/);
    const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.id, freezeId));
    expect(f!.verificationDesignatedBy).toBe(w.oh2.id);
    const other = await frozenInLocker();
    await expect(t.db.update(goldLotFreezes).set({ verificationDesignatedBy: w.locker1.id, verificationDesignatedAt: new Date() })
      .where(eq(goldLotFreezes.id, other.freezeId))).rejects.toMatchObject({ cause: { code: 'P0001' } });
  });

  it('the OH holding the frozen lot weighs it in place (VERIFICATION_WEIGH, no move) and becomes its verifier; others are refused', async () => {
    const { lot, freezeId } = await frozenWithOh();
    await expect(weighForVerification(t.db, w.oh2.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO }))
      .rejects.toThrow(/do not hold/);
    await expect(weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, randomUUID())], geo: NO_GEO }))
      .rejects.toThrow(/photos/);
    const r = await weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO });
    expect(r).toMatchObject({ differenceMg: -120, withinTolerance: false, frozen: true, freezeId: null });
    const [e] = await t.db.select().from(custodyEvents).where(eq(custodyEvents.id, r.eventId));
    expect(e).toMatchObject({ kind: 'VERIFICATION_WEIGH', handoverId: null, fromKind: 'STAFF', fromStaffId: w.oh.id, toStaffId: w.oh.id });
    expect(await lotRow(lot.id)).toMatchObject({ location: 'STAFF', holderStaffId: w.oh.id, frozen: true });
    const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.id, freezeId));
    expect(f!.verificationDesignatedBy).toBe(w.oh.id);
    expect(await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.lotId, lot.id))).toHaveLength(1);
  });
});

describe('proposeUnfreeze / decideUnfreeze', () => {
  it('refused while custody.unfreeze is unset (plain message), on its own database', async () => {
    const t2 = await createTestDb();
    try {
      const w2 = await setupCustodyWorld(t2.db);
      const lot = await lotAtCounter(t2.db, w2);
      const f = await flagLot(t2.db, w2.locker1.actor, { lotId: lot.id, note: 'Bag torn' });
      await expect(proposeUnfreeze(t2.db, w2.oh.actor, { freezeId: f.freezeId, investigationNote: 'Checked the CCTV, all fine', verificationEventId: randomUUID() }))
        .rejects.toThrow('An MD must set the unfreeze rules in Settings before a lot can be unfrozen.');
      await expect(decideUnfreeze(t2.db, w2.md.actor, { requestId: randomUUID(), decision: 'APPROVE' }))
        .rejects.toThrow('An MD must set the unfreeze rules in Settings before a lot can be unfrozen.');
    } finally {
      await t2.drop();
    }
  });

  it('the full story: frozen with the OH → verification weigh → a different OH proposes (the receiver is excluded) → the proposer cannot confirm → an MD approves → movable again', async () => {
    const { lot, freezeId } = await frozenWithOh();
    const note = 'Re-weighed on the branch scale and the calibration weight: the scale at intake read 120 mg high.';
    // No verification weighing after the freeze yet.
    const intake = (await t.db.select().from(custodyEvents).where(and(eq(custodyEvents.lotId, lot.id), eq(custodyEvents.seq, 1))))[0]!;
    await expect(proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: note, verificationEventId: intake.id })).rejects.toThrow(/Weigh the lot for verification/);
    const vw = await weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO });
    // Q7(b): the OH received the freezing hand-over → excluded from proposing.
    await expect(proposeUnfreeze(t.db, w.oh.actor, { freezeId, investigationNote: note, verificationEventId: vw.eventId })).rejects.toThrow(/part of the hand-over/);
    await expect(proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: 'too short', verificationEventId: vw.eventId })).rejects.toBeInstanceOf(ValidationError);
    const p = await proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: note, verificationEventId: vw.eventId });
    expect(await openItems(`custody.unfreezeToDecide:${p.requestId}`)).toHaveLength(1);
    await expect(proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: note, verificationEventId: vw.eventId })).rejects.toThrow(/already waiting/);
    // The proposer cannot confirm (no MD role → no permission); a person with both roles is refused as the proposer; the DB refuses it too.
    await expect(decideUnfreeze(t.db, w.oh2.actor, { requestId: p.requestId, decision: 'APPROVE' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decideUnfreeze(t.db, { ...w.oh2.actor, roles: ['OH', 'MD'] }, { requestId: p.requestId, decision: 'APPROVE' }))
      .rejects.toThrow(/different person/);
    await expect(t.db.update(goldLotUnfreezeRequests).set({ decidedBy: w.oh2.id, decision: 'APPROVE', decidedAt: new Date() })
      .where(eq(goldLotUnfreezeRequests.id, p.requestId))).rejects.toMatchObject({ cause: { code: expect.stringMatching(/^(23514|P0001)$/) } });
    const d = await decideUnfreeze(t.db, w.md.actor, { requestId: p.requestId, decision: 'APPROVE' });
    expect(d).toEqual({ requestId: p.requestId, decision: 'APPROVE', unfrozen: true, referenceCorrected: false });
    expect(await lotRow(lot.id)).toMatchObject({ frozen: false, frozenReason: null, referenceGrossMg: 10_250, location: 'STAFF', holderStaffId: w.oh.id });
    const [f] = await t.db.select().from(goldLotFreezes).where(eq(goldLotFreezes.id, freezeId));
    expect(f).toMatchObject({ unfrozenByRequestId: p.requestId });
    for (const k of [`custody.lotFrozen:${freezeId}:OH`, `custody.lotFrozen:${freezeId}:MD`, `custody.unfreezeToDecide:${p.requestId}`]) expect(await openItems(k)).toEqual([]);
    expect(await lastAudit()).toMatchObject({ action: 'custody.unfreeze_approved', entityId: lot.id });
    await expect(decideUnfreeze(t.db, w.md.actor, { requestId: p.requestId, decision: 'REJECT', note: 'again' })).rejects.toThrow(/no longer frozen|already decided/);
    // Movable again: the OH hands it back to the locker.
    const back = await startHandover(t.db, w.oh.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: HERE });
    const r = await receiveHandover(t.db, w.locker1.actor, { handoverId: back.handoverId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, back.handoverId)], geo: HERE });
    expect(r.status).toBe('RECEIVED_FROZEN'); // the reference was not corrected: 120 mg light freezes again
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('R2: a proposal whose verification weighing is no longer the latest fact cannot be approved — the MD rejects it, the OH proposes on the new weighing', async () => {
    const { lot, freezeId } = await frozenWithOh();
    const note = 'Re-weighed on the branch scale; checking the intake scale calibration.';
    const vw1 = await weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO });
    const p1 = await proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: note, verificationEventId: vw1.eventId });
    // A new fact after the proposal: the lot is weighed again (here 30 mg lighter still).
    const vw2 = await weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.100', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO });
    await expect(decideUnfreeze(t.db, w.md.actor, { requestId: p1.requestId, decision: 'APPROVE' })).rejects.toThrow(/weighed again after this verification.*Reject this request/s);
    // The freeze page tells the MD the same (only Reject is offered for a stale proposal).
    expect((await getFreezePage(t.db, w.md.actor, freezeId)).requests[0]).toMatchObject({ id: p1.requestId, stale: { kind: 'LATER_WEIGHING' } });
    expect(await lotRow(lot.id)).toMatchObject({ frozen: true });
    expect((await t.db.select().from(goldLotUnfreezeRequests).where(eq(goldLotUnfreezeRequests.id, p1.requestId)))[0]).toMatchObject({ decision: null });
    // The stale proposal is closed by the MD's reject; a new one must name the latest weighing.
    await decideUnfreeze(t.db, w.md.actor, { requestId: p1.requestId, decision: 'REJECT', note: 'Weighed again since: propose on the latest weighing.' });
    await expect(proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: note, verificationEventId: vw1.eventId })).rejects.toThrow(/weighed again after this verification/);
    const p2 = await proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: note, verificationEventId: vw2.eventId });
    expect(await decideUnfreeze(t.db, w.md.actor, { requestId: p2.requestId, decision: 'APPROVE' })).toMatchObject({ unfrozen: true });
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('R2: a frozen lot recorded "not found" in a surprise audit unfreezes only after it is found and weighed; the not-found alerts close on unfreeze', async () => {
    const { lot, freezeId } = await frozenInLocker();
    const itemId = await startedAuditItem(t.db, w, lot.id, w.locker2);
    // Track B's markAuditLotMissing on an already-frozen lot: the finding + the OH / MD alerts (no new freeze: one open freeze per lot).
    const missingAt = new Date();
    await t.db.update(lockerAuditItems).set({ result: 'MISSING', note: 'Not in locker 1', recordedBy: w.locker2.id, recordedAt: missingAt })
      .where(eq(lockerAuditItems.id, itemId));
    for (const role of ['OH', 'MD'] as const) {
      await createActionItem(t.db, {
        kind: 'custody.lotFrozen', entityType: 'gold_lot', entityId: lot.id, href: `/custody/lots/${lot.id}`, params: { lotNo: lot.lotNo },
        assigneeRole: role, ...(role === 'OH' ? { branchId: w.branchId } : {}), dedupeKey: `custody.auditMissing:${itemId}:${role}`,
      });
    }
    // Found: the Locker person hands it to the designated OH, who weighs it on receipt (a VERIFICATION_WEIGH after the "not found").
    await designateVerification(t.db, w.oh2.actor, { freezeId });
    const v = await startHandover(t.db, w.locker1.actor, { lotId: lot.id, purpose: 'VERIFICATION', to: { kind: 'STAFF', staffId: w.oh2.id }, geo: HERE });
    const r = await receiveHandover(t.db, w.oh2.actor, { handoverId: v.handoverId, weighedGrossGrams: '10.200', photoKeys: [photo(lot.id, v.handoverId)], geo: HERE });
    const p = await proposeUnfreeze(t.db, w.oh.actor, { freezeId, investigationNote: 'Found in locker 2 by mistake; weighed, 50 mg light as at receipt.', verificationEventId: r.eventId });
    // Still open before the decision; closed with the unfreeze.
    expect(await openItems(`custody.auditMissing:${itemId}:MD`)).toHaveLength(1);
    await decideUnfreeze(t.db, w.md.actor, { requestId: p.requestId, decision: 'APPROVE' });
    for (const role of ['OH', 'MD']) expect(await openItems(`custody.auditMissing:${itemId}:${role}`)).toEqual([]);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('R2: a staff flag on the frozen lot after the proposal blocks the approve until the lot is weighed again; its alerts close on unfreeze', async () => {
    const { lot, freezeId } = await frozenWithOh();
    const note = 'Re-weighed on the branch scale; checking the intake scale calibration.';
    const vw1 = await weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO });
    const p1 = await proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: note, verificationEventId: vw1.eventId });
    await new Promise((r) => setTimeout(r, 5)); // the flag's transaction starts after the weighing's (timestamps compared)
    expect(await flagLot(t.db, w.locker1.actor, { lotId: lot.id, note: 'A stone looked loose when I handed it over' })).toMatchObject({ alreadyFrozen: true });
    await expect(decideUnfreeze(t.db, w.md.actor, { requestId: p1.requestId, decision: 'APPROVE' })).rejects.toThrow(/flagged by staff after this weighing.*Reject this request/s);
    const page = await getFreezePage(t.db, w.md.actor, freezeId);
    expect(page.requests[0]).toMatchObject({ id: p1.requestId, stale: { kind: 'FLAGGED_AFTER' } });
    expect(page.laterFlags).toMatchObject([{ byName: await nameOf(w.locker1.id), note: 'A stone looked loose when I handed it over' }]);
    expect(page.verification).toBeNull(); // the old weighing cannot carry a new proposal
    await decideUnfreeze(t.db, w.md.actor, { requestId: p1.requestId, decision: 'REJECT', note: 'Flagged since: look into it and weigh again.' });
    await expect(proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: note, verificationEventId: vw1.eventId })).rejects.toThrow(/flagged by staff/);
    const vw2 = await weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO });
    const p2 = await proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: `${note} Stone checked: tight.`, verificationEventId: vw2.eventId });
    expect(await decideUnfreeze(t.db, w.md.actor, { requestId: p2.requestId, decision: 'APPROVE' })).toMatchObject({ unfrozen: true });
    expect(await t.db.select().from(actionItems).where(and(eq(actionItems.entityId, lot.id), sql`${actionItems.dedupeKey} LIKE 'custody.lotFlagged:%'`, isNull(actionItems.doneAt))))
      .toEqual([]);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('R2 backstop: a "not found" recorded after the proposal blocks the approve (and a new proposal on that weighing); the MD rejects it', async () => {
    // Today the DB guard keeps a MISSING finding from following a verification (the verified lot is with the OH, and
    // "not found" is only for a lot the record puts in the branch's lockers). The service check is the backstop if a
    // later stage changes that, so this test records the finding with the item guard switched off for one statement.
    const { lot, freezeId } = await frozenInLocker();
    const itemId = await startedAuditItem(t.db, w, lot.id, w.locker2);
    await designateVerification(t.db, w.oh2.actor, { freezeId });
    const v = await startHandover(t.db, w.locker1.actor, { lotId: lot.id, purpose: 'VERIFICATION', to: { kind: 'STAFF', staffId: w.oh2.id }, geo: HERE });
    const r = await receiveHandover(t.db, w.oh2.actor, { handoverId: v.handoverId, weighedGrossGrams: '10.200', photoKeys: [photo(lot.id, v.handoverId)], geo: HERE });
    const note = 'Weighed on receipt; 50 mg light as at intake, checking the intake scale.';
    const p = await proposeUnfreeze(t.db, w.oh.actor, { freezeId, investigationNote: note, verificationEventId: r.eventId });
    // The surprise audit records the lot "not found" after the proposal.
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE locker_audit_items DISABLE TRIGGER locker_audit_items_guard`);
      await tx.update(lockerAuditItems).set({ result: 'MISSING', note: 'Not in locker 1', recordedBy: w.locker2.id, recordedAt: new Date(Date.now() + 1000) })
        .where(eq(lockerAuditItems.id, itemId));
      await tx.execute(sql`ALTER TABLE locker_audit_items ENABLE TRIGGER locker_audit_items_guard`);
    });
    await expect(decideUnfreeze(t.db, w.md.actor, { requestId: p.requestId, decision: 'APPROVE' }))
      .rejects.toThrow(/was not found in surprise audit .* after this weighing.*Reject this request/s);
    expect(await lotRow(lot.id)).toMatchObject({ frozen: true });
    expect((await getFreezePage(t.db, w.md.actor, freezeId)).requests[0]).toMatchObject({ id: p.requestId, stale: { kind: 'NOT_FOUND_IN_AUDIT' } });
    await expect(proposeUnfreeze(t.db, w.oh.actor, { freezeId, investigationNote: note, verificationEventId: r.eventId }))
      .rejects.toThrow(/not found in surprise audit/);
    expect(await decideUnfreeze(t.db, w.md.actor, { requestId: p.requestId, decision: 'REJECT', note: 'Not found since: find it and weigh it again.' }))
      .toMatchObject({ unfrozen: false });
    expect(await lotRow(lot.id)).toMatchObject({ frozen: true });
  });

  it('a reject needs a note and keeps the lot frozen; the OH may propose again', async () => {
    const { lot, freezeId } = await frozenWithOh();
    const vw = await weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO });
    const p = await proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: 'Scale calibrated; no tampering found.', verificationEventId: vw.eventId });
    await expect(decideUnfreeze(t.db, w.md.actor, { requestId: p.requestId, decision: 'REJECT' })).rejects.toBeInstanceOf(ValidationError);
    const d = await decideUnfreeze(t.db, w.md.actor, { requestId: p.requestId, decision: 'REJECT', note: 'Check the CCTV of the hand-over first' });
    expect(d).toMatchObject({ unfrozen: false, referenceCorrected: false });
    expect(await lotRow(lot.id)).toMatchObject({ frozen: true });
    expect(await openItems(`custody.lotFrozen:${freezeId}:OH`)).toHaveLength(1);
    expect(await lastAudit()).toMatchObject({ action: 'custody.unfreeze_rejected', reason: 'Check the CCTV of the hand-over first' });
    const p2 = await proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: 'CCTV checked: pouch never opened.', verificationEventId: vw.eventId });
    expect(p2.requestId).not.toBe(p.requestId);
  });

  it('reference correction (Q7c): only when allowed; the MD must write why; the lot change records OH + MD and the new reference', async () => {
    const { lot, freezeId } = await frozenWithOh();
    const vw = await weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO });
    const correction = { grossGrams: '10.130', netGrams: '9.880', photoKeys: [photo(lot.id, freezeId)], reason: 'Intake scale was 120 mg high (calibration report).' };
    await expect(proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: 'Intake scale out of calibration.', verificationEventId: vw.eventId,
      referenceCorrection: { ...correction, photoKeys: [photo(lot.id, randomUUID())] } })).rejects.toThrow(/photos/);
    await expect(proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: 'Intake scale out of calibration.', verificationEventId: vw.eventId,
      referenceCorrection: { ...correction, netGrams: '10.200' } })).rejects.toBeInstanceOf(ValidationError);
    const p = await proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: 'Intake scale out of calibration.', verificationEventId: vw.eventId, referenceCorrection: correction });
    await expect(decideUnfreeze(t.db, w.md.actor, { requestId: p.requestId, decision: 'APPROVE' })).rejects.toThrow(/Write why/);
    const d = await decideUnfreeze(t.db, w.md.actor, { requestId: p.requestId, decision: 'APPROVE', note: 'Calibration report seen.' });
    expect(d).toMatchObject({ unfrozen: true, referenceCorrected: true });
    expect(await lotRow(lot.id)).toMatchObject({ frozen: false, referenceGrossMg: 10_130, referenceNetMg: 9_880, referencePhotoKeys: correction.photoKeys });
    const [c] = await t.db.select().from(goldLotChanges).where(eq(goldLotChanges.lotId, lot.id));
    expect(c).toMatchObject({
      kind: 'REFERENCE_CORRECTION', referenceGrossBeforeMg: 10_250, referenceGrossAfterMg: 10_130, referenceNetBeforeMg: 10_000, referenceNetAfterMg: 9_880,
      recordedBy: w.oh2.id, confirmedBy: w.md.id, unfreezeRequestId: p.requestId,
    });
    // Now the lot weighs right: back to the locker without a freeze.
    const back = await startHandover(t.db, w.oh.actor, { lotId: lot.id, purpose: 'TRANSFER', to: { kind: 'LOCATION', locationId: w.locker1Id, staffId: w.locker1.id }, geo: HERE });
    const r = await receiveHandover(t.db, w.locker1.actor, { handoverId: back.handoverId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, back.handoverId)], geo: HERE });
    expect(r).toMatchObject({ status: 'RECEIVED', differenceMg: 0 });
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('a correction is refused when the MDs do not allow it; the involved-staff rule is off when the MD says so', async () => {
    await saveSetting(t, 'custody.unfreeze', { excludeInvolvedStaff: false, allowReferenceCorrection: false });
    try {
      const { lot, freezeId } = await frozenWithOh();
      const vw = await weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO });
      await expect(proposeUnfreeze(t.db, w.oh.actor, {
        freezeId, investigationNote: 'Intake scale out of calibration.', verificationEventId: vw.eventId,
        referenceCorrection: { grossGrams: '10.130', netGrams: '9.880', photoKeys: [photo(lot.id, freezeId)], reason: 'Scale was high' },
      })).rejects.toThrow(/do not allow/);
      // The receiver OH may propose now (excludeInvolvedStaff false).
      const p = await proposeUnfreeze(t.db, w.oh.actor, { freezeId, investigationNote: 'Re-weighed: the difference is real.', verificationEventId: vw.eventId });
      expect(p.freezeId).toBe(freezeId);
    } finally {
      await saveSetting(t, 'custody.unfreeze', UNFREEZE_STRICT);
    }
  });

  it('two MDs deciding at once (separate connections): exactly one decision', async () => {
    const md2 = (await makeStaff(t.db, { roles: ['MD'] })).actor;
    const { lot, freezeId } = await frozenWithOh();
    const vw = await weighForVerification(t.db, w.oh.actor, { freezeId, weighedGrossGrams: '10.130', photoKeys: [photo(lot.id, freezeId)], geo: NO_GEO });
    const p = await proposeUnfreeze(t.db, w.oh2.actor, { freezeId, investigationNote: 'Re-weighed twice; CCTV clean.', verificationEventId: vw.eventId });
    const a = createDb(t.url, { max: 1 });
    const b = createDb(t.url, { max: 1 });
    try {
      const rs = await Promise.allSettled([
        decideUnfreeze(a.db, w.md.actor, { requestId: p.requestId, decision: 'APPROVE' }),
        decideUnfreeze(b.db, md2, { requestId: p.requestId, decision: 'REJECT', note: 'not convinced' }),
      ]);
      expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((rs.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    } finally {
      await a.pool.end();
      await b.pool.end();
    }
    const [req] = await t.db.select().from(goldLotUnfreezeRequests).where(eq(goldLotUnfreezeRequests.id, p.requestId));
    expect(req!.decision).not.toBeNull();
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('a hand-made unfreeze is refused by the DB (no approved request in the transaction)', async () => {
    const { lot } = await frozenWithOh();
    await expect(t.db.update(goldLots).set({ frozen: false, frozenReason: null, frozenAt: null }).where(eq(goldLots.id, lot.id)))
      .rejects.toMatchObject({ cause: { code: 'P0001' } });
  });
});
