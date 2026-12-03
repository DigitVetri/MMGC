// Test-only world for the custody kernel tests (and the tracks' tests): one branch (HO, from makeStaff's seedBranch)
// with its COUNTER and two lockers, the cast with server-made device ids, lots at the counter (INTAKE), and a raw
// hand-over starter (track A's startHandover is a stub until A lands). Not exported from the package index.
import { randomInt, randomUUID } from 'node:crypto';
import { and, custodyHandovers, custodyLocations, eq, goldLots, lockerAuditItems, lockerAudits, settings, type Db, type Tx } from '@mmgc/db';
import { insertTestGoldLot } from '@mmgc/db/testing';
import { newDeviceId, type Actor } from '@mmgc/platform';
import { makeStaff, seedBranch } from '@mmgc/platform/testing';
import type { CustodyParty, Role } from '@mmgc/domain';

export interface Person {
  id: string;
  actor: Actor & { deviceId: string };
}

export interface CustodyWorld {
  branchId: string;
  counterId: string;
  locker1Id: string;
  locker2Id: string;
  appraiser: Person;
  locker1: Person;
  locker2: Person;
  runner: Person;
  oh: Person;
  oh2: Person;
  md: Person;
  compliance: Person;
}

const person = async (db: Db, roles: Role[]): Promise<Person> => {
  const s = await makeStaff(db, { roles });
  return { id: s.id, actor: { ...s.actor, deviceId: newDeviceId() } };
};

export async function setupCustodyWorld(db: Db): Promise<CustodyWorld> {
  const b = await seedBranch(db);
  const [counter] = await db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, b.id), eq(custodyLocations.kind, 'COUNTER')));
  const code = () => `L${randomInt(100_000, 999_999)}`;
  const [l1] = await db.insert(custodyLocations).values({ branchId: b.id, kind: 'LOCKER', code: code(), name: 'Locker 1' }).returning();
  const [l2] = await db.insert(custodyLocations).values({ branchId: b.id, kind: 'LOCKER', code: code(), name: 'Locker 2' }).returning();
  return {
    branchId: b.id, counterId: counter!.id, locker1Id: l1!.id, locker2Id: l2!.id,
    appraiser: await person(db, ['APPRAISER']), locker1: await person(db, ['LOCKER']), locker2: await person(db, ['LOCKER']),
    runner: await person(db, ['FIELD_RUNNER']), oh: await person(db, ['OH']), oh2: await person(db, ['OH']), md: await person(db, ['MD']),
    compliance: await person(db, ['COMPLIANCE']),
  };
}

/** Saves (a new version of) the tolerance; null leaves it as it is. */
export async function setTolerance(db: Db, mg: number): Promise<void> {
  const rows = await db.select({ v: settings.version }).from(settings).where(eq(settings.key, 'custody.weightToleranceMg'));
  await db.insert(settings).values({ key: 'custody.weightToleranceMg', version: Math.max(0, ...rows.map((r) => r.v)) + 1, value: mg });
}

/** A lot of 10.250 g gross / 10.000 g net at the branch counter, held by the appraiser (INTAKE). */
export async function lotAtCounter(db: Db, w: CustodyWorld, ref = { gross: 10_250, net: 10_000 }) {
  return insertTestGoldLot(db, {
    lotNo: `LOT${randomInt(100_000_000, 999_999_999)}`, ownerKind: 'STOCK', branchId: w.branchId, referenceGrossMg: ref.gross, referenceNetMg: ref.net,
    referencePhotoKeys: [`vault/gold-lots/${randomUUID()}/reference/1.jpg`],
  }, { holderStaffId: w.appraiser.id });
}

export const atLocation = (locationId: string, staffId: string | null): CustodyParty => ({ kind: 'LOCATION', locationId, staffId });
export const withPerson = (staffId: string): CustodyParty => ({ kind: 'STAFF', locationId: null, staffId });

let hoN = 500_000;
/** A PENDING_RECEIPT hand-over started on the giver's device (raw row: what A's startHandover will write). */
export async function startRawHandover(
  tx: Db | Tx, lotId: string, from: CustodyParty, to: CustodyParty, giver: Person, purpose: 'TRANSFER' | 'VERIFICATION' = 'TRANSFER',
): Promise<string> {
  const [l] = await tx.select().from(goldLots).where(eq(goldLots.id, lotId));
  const [h] = await tx.insert(custodyHandovers).values({
    ref: `HO${++hoN}`, lotId, purpose, fromKind: from.kind, fromLocationId: from.locationId, fromStaffId: giver.id, toKind: to.kind,
    toLocationId: to.locationId, toStaffId: to.staffId, giverDeviceId: giver.actor.deviceId, referenceGrossMg: l!.referenceGrossMg, referenceNetMg: l!.referenceNetMg,
  }).returning({ id: custodyHandovers.id });
  return h!.id;
}

/**
 * Marks a hand-over received with the kernel's event (what A's receiveHandover does after recordCustodyEventInTx).
 * RECEIVED_FROZEN ⇔ that weighing did not match (out of tolerance or photo-flagged) — the DB checks exactly that.
 */
export async function markReceived(tx: Tx, handoverId: string, receiver: Person, eventId: string, mismatched: boolean): Promise<void> {
  await tx.update(custodyHandovers).set({
    status: mismatched ? 'RECEIVED_FROZEN' : 'RECEIVED', receivedBy: receiver.id, receivedDeviceId: receiver.actor.deviceId, receivedAt: new Date(), receiveEventId: eventId,
  }).where(eq(custodyHandovers.id, handoverId));
}

let auditN = 0;
/** A started surprise audit sampling `lotId` (which must be in a locker of the world's branch), run by `auditor`. */
export async function startedAuditItem(db: Db, w: CustodyWorld, lotId: string, auditor: Person): Promise<string> {
  const seed = randomUUID();
  const { createHash } = await import('node:crypto');
  const now = Date.now();
  const day = String(++auditN % 28 + 1).padStart(2, '0');
  const month = String(Math.floor(auditN / 28) % 12 + 1).padStart(2, '0');
  const [lot] = await db.select().from(goldLots).where(eq(goldLots.id, lotId));
  // The setting snapshot an audit carries (B's AuditSampleSnapshot): test values, not MMGC rules.
  const sampleRule = {
    setting: {
      frequency: 'DAILY', sample: { kind: 'LOTS_PER_LOCKER', value: 1, minimumLots: 0 }, startWindow: { from: '00:00', to: '23:59' },
      completeWithinHours: 8, secondPersonRoles: ['COMPLIANCE'],
    },
    lockersOnly: true, population: [{ locationId: lot!.locationId!, lotIds: [lotId], sampleSize: 1 }],
  };
  const [a] = await db.insert(lockerAudits).values({
    ref: `AUD${randomInt(100_000_000, 999_999_999)}`, branchId: w.branchId, periodKey: `${2100 + randomInt(0, 800)}-${month}-${day}`, sampleRule,
    seedHash: createHash('sha256').update(seed, 'utf8').digest('hex'), lotsInScope: 1, sampleSize: 1,
    windowFrom: new Date(now - 60_000), windowTo: new Date(now + 3_600_000), dueAt: new Date(now + 8 * 3_600_000),
  }).returning();
  const [item] = await db.insert(lockerAuditItems).values({ auditId: a!.id, lotId, locationId: lot!.locationId! }).returning();
  await db.update(lockerAudits).set({ status: 'IN_PROGRESS', startedBy: auditor.id, startedAt: new Date(), startedDeviceId: auditor.actor.deviceId })
    .where(eq(lockerAudits.id, a!.id));
  return item!.id;
}
