// Final review C-3 / I-8 (real DB, no doubles): the hand-back through Stage 4's REAL startHandover + receiveHandover.
// A closed loan's whole lot is released (CLOSURE_RELEASE, status RELEASED, the gate says nothing more may leave); a part
// release's jewels leave while the lot (the jewels kept) stays where it is, unfrozen; until they leave, no other move
// weighs the lot.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, custodyHandovers, eq, goldLotChanges, goldLots, requests, type Tx } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { custodyPhotoS3Key } from '@mmgc/domain';
import { newDeviceId, type Actor } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import { custodyConsistencyViolations, receiveHandover, startHandover } from '@mmgc/custody';
import { closeLoan } from './closing';
import { completePartRelease, requestPartRelease } from './part-release';
import { registerHandoverStarter, servicingReleaseGate, startHandback } from './handback';
import { uploadedPartReleasePhoto } from './test-support/part-release-photo';
import { bookedLoan, setupClosingWorld, type ClosingWorld } from './test-support/closing-world';

let t: TestDb;
let w: ClosingWorld;
let giver: Actor & { deviceId: string };
let witness: Actor & { deviceId: string };
beforeAll(async () => {
  t = await createTestDb();
  w = await setupClosingWorld(t.db);
  giver = { ...w.locker.actor, deviceId: newDeviceId() };
  witness = { ...w.witness.actor, deviceId: newDeviceId() };
  registerHandoverStarter(startHandover);
});
afterAll(async () => { await t?.drop(); });

const lotOf = async (lotId: string) => (await t.db.select().from(goldLots).where(eq(goldLots.id, lotId)))[0]!;
const gate = (lotId: string) => t.db.transaction((tx) => servicingReleaseGate(tx as Tx, { lotId, purpose: 'RETURN_TO_CUSTOMER', jewelIds: null }));
const receive = (lotId: string, handoverId: string, grams: string) =>
  receiveHandover(t.db, witness, { handoverId, weighedGrossGrams: grams, photoKeys: [custodyPhotoS3Key(lotId, handoverId, randomUUID(), 'image/jpeg')], geo: { status: 'NOT_REQUIRED' } });

describe('final review C-3: a real hand-back', () => {
  it('a closed loan: the whole lot is received → RELEASED with its CLOSURE_RELEASE change; nothing more may leave; a second hand-back is refused', async () => {
    const l = await bookedLoan(t.db, w, 5);
    await closeLoan(t.db, w.ops.actor, { loanId: l.loanId, expectedTotalPaise: '9135000', mode: 'CASH' });
    const h = await startHandback(t.db, giver, { loanId: l.loanId, witnessStaffId: w.witness.id });
    const [row] = await t.db.select().from(custodyHandovers).where(eq(custodyHandovers.id, h.handoverId));
    expect(row!.jewelIds).toBeNull();
    const r = await receive(l.lotId, h.handoverId, '20.500');
    expect(r.status).toBe('RECEIVED');
    const lot = await lotOf(l.lotId);
    expect([lot.status, lot.location, lot.frozen]).toEqual(['RELEASED', 'CUSTOMER', false]);
    const [change] = await t.db.select().from(goldLotChanges).where(and(eq(goldLotChanges.lotId, l.lotId), eq(goldLotChanges.kind, 'CLOSURE_RELEASE')));
    expect(change).toMatchObject({ statusBefore: 'UNDER_LOAN', statusAfter: 'RELEASED', loanFromId: l.loanId });
    expect(await gate(l.lotId)).toBeNull();
    await expect(startHandback(t.db, giver, { loanId: l.loanId, witnessStaffId: w.witness.id })).rejects.toThrow(/already been handed back/);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });

  it('a part release: the chain leaves, the lot (the ring kept) stays at the counter with its holder, unfrozen; then nothing more waits', async () => {
    const l = await bookedLoan(t.db, w, 5);
    const { requestId } = await requestPartRelease(t.db, w.ops.actor, { loanId: l.loanId, jewelIds: [l.chainId] });
    const [rq] = await t.db.select({ version: requests.version }).from(requests).where(eq(requests.id, requestId));
    await decideStep(t.db, w.oh.actor, { requestId, expectedVersion: rq!.version, decision: 'APPROVE' });
    await completePartRelease(t.db, w.ops.actor, {
      requestId, expectedRequiredPaise: '5045000', payment: { mode: 'CASH' }, referencePhotoKeys: [await uploadedPartReleasePhoto(t.db, w.ops.actor, requestId)],
    });
    const before = await lotOf(l.lotId);
    expect(before.referenceGrossMg).toBe(8_000); // the ring's: the chain's 12.500 g left the reference at the part release

    // I-8: until the chain is handed back, no other move weighs the lot.
    await expect(startHandover(t.db, giver, {
      lotId: l.lotId, purpose: 'TRANSFER', to: { kind: 'STAFF', locationId: null, staffId: w.witness.id, role: null }, giverPhotoKeys: [], geo: { status: 'NOT_REQUIRED' },
    })).rejects.toThrow(/waiting to be handed back/);
    // A hand-back naming other jewels than the gate authorises is refused at the start.
    await expect(startHandover(t.db, giver, {
      lotId: l.lotId, purpose: 'RETURN_TO_CUSTOMER', to: { kind: 'CUSTOMER', locationId: null, staffId: w.witness.id, role: null }, giverPhotoKeys: [],
      geo: { status: 'NOT_REQUIRED' }, jewelIds: [l.ringId],
    })).rejects.toThrow(/not what may be handed back/);

    const h = await startHandback(t.db, giver, { loanId: l.loanId, witnessStaffId: w.witness.id });
    const [row] = await t.db.select().from(custodyHandovers).where(eq(custodyHandovers.id, h.handoverId));
    expect(row!.jewelIds).toEqual([l.chainId]);
    // The witness weighs what stays (the ring) against the lot's reference.
    const r = await receive(l.lotId, h.handoverId, '8.000');
    expect(r.status).toBe('RECEIVED');
    const after = await lotOf(l.lotId);
    expect([after.status, after.location, after.locationId, after.holderStaffId, after.frozen])
      .toEqual(['UNDER_LOAN', before.location, before.locationId, before.holderStaffId, false]);
    expect(await gate(l.lotId)).toBeNull(); // the loan is open and nothing waits any more
    await expect(startHandback(t.db, giver, { loanId: l.loanId, witnessStaffId: w.witness.id })).rejects.toThrow(/nothing has been released/);
    expect(await custodyConsistencyViolations(t.db)).toEqual([]);
  });
});
