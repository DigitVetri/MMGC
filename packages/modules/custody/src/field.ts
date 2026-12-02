// Owner: Stage 4 track C (runner field app). Replace the body, keep the signature.
// What the runner's phone shows and keeps for offline use: the lots they carry, the hand-overs waiting for them, where
// they may deliver, and the rules the phone applies before queueing a step. Lot numbers, weights, hand-over references,
// counter / locker names and colleagues' names only — never customer data (no customer id, name, CID or loan).
import { and, asc, branches, custodyEvents, custodyHandovers, custodyLocations, eq, goldLots, ne, sql, staff, staffRoles, type DbOrTx } from '@mmgc/db';
import type { CustodyPartyKind, HandoverPurpose, RunnerLocationSetting } from '@mmgc/domain';
import { assertCan, type Actor } from '@mmgc/platform';
import { assertFieldRunner } from './c-common';
import { custodySettings } from './core';
import type { CarriedLot } from './types';

/** custody.view (FIELD_RUNNER) — the lots the runner holds now (no customer data: lot numbers and weights only). */
export async function listMyCarriedLots(db: DbOrTx, actor: Actor): Promise<CarriedLot[]> {
  assertCan(actor, 'custody.view');
  const rows = await db
    .select({
      lotId: goldLots.id, lotNo: goldLots.lotNo, referenceGrossMg: goldLots.referenceGrossMg, referenceNetMg: goldLots.referenceNetMg,
      frozen: goldLots.frozen, since: custodyEvents.createdAt,
      pendingHandoverId: sql<string | null>`(SELECT h.id FROM custody_handovers h WHERE h.lot_id = ${goldLots.id}
        AND h.status = 'PENDING_RECEIPT' AND h.from_staff_id = ${actor.staffId} LIMIT 1)`,
    })
    .from(goldLots)
    .innerJoin(custodyEvents, and(eq(custodyEvents.lotId, goldLots.id), eq(custodyEvents.seq, goldLots.lastEventSeq)))
    .where(and(eq(goldLots.location, 'STAFF'), eq(goldLots.holderStaffId, actor.staffId)))
    .orderBy(asc(custodyEvents.createdAt), asc(goldLots.lotNo));
  return rows.map((r) => ({ ...r, pendingHandoverId: r.pendingHandoverId ?? null }));
}

export interface FieldHandoverToReceive {
  handoverId: string;
  ref: string;
  lotId: string;
  lotNo: string;
  purpose: HandoverPurpose;
  /** LOCATION (a counter / locker: receivable offline) or STAFF (another person: needs a signal, Q9 (a)). */
  fromKind: CustodyPartyKind;
  fromLocationName: string | null;
  fromBranchName: string | null;
  fromStaffName: string;
  referenceGrossMg: number;
  referenceNetMg: number;
  startedAt: Date;
}

export interface FieldLocker {
  id: string;
  code: string;
  name: string;
  branchId: string;
  branchName: string;
  active: boolean;
}

export interface FieldWork {
  staffId: string;
  carried: (CarriedLot & { pendingHandoverRef: string | null })[];
  toReceive: FieldHandoverToReceive[];
  /** Where a runner delivers: the active lockers of every branch (any Locker person there receives it, Q15). */
  lockers: FieldLocker[];
  /** Another runner (runner → runner leg): active staff with the FIELD_RUNNER role, not this person. */
  runners: { id: string; name: string }[];
  rules: { runnerLocation: RunnerLocationSetting | null; weightToleranceMg: number; toleranceSet: boolean };
  serverTime: Date;
}

/**
 * The runner's field work (FIELD_RUNNER with custody.view): everything the /field phone screen needs, also kept on the
 * phone for offline use. Hand-overs to receive are those addressed to this person (a person-to-person leg names them).
 */
export async function fieldWork(db: DbOrTx, actor: Actor): Promise<FieldWork> {
  assertCan(actor, 'custody.view');
  assertFieldRunner(actor);
  const carried = await listMyCarriedLots(db, actor);
  const pendingRefs = carried.some((c) => c.pendingHandoverId)
    ? new Map((await db.select({ id: custodyHandovers.id, ref: custodyHandovers.ref }).from(custodyHandovers)
      .where(and(eq(custodyHandovers.fromStaffId, actor.staffId), eq(custodyHandovers.status, 'PENDING_RECEIPT')))).map((h) => [h.id, h.ref]))
    : new Map<string, string>();
  const giver = sql<string>`(SELECT s.name FROM staff s WHERE s.id = ${custodyHandovers.fromStaffId})`;
  const toReceive = await db
    .select({
      handoverId: custodyHandovers.id, ref: custodyHandovers.ref, lotId: custodyHandovers.lotId, lotNo: goldLots.lotNo, purpose: custodyHandovers.purpose,
      fromKind: custodyHandovers.fromKind, fromLocationName: custodyLocations.name, fromBranchName: branches.name, fromStaffName: giver,
      referenceGrossMg: custodyHandovers.referenceGrossMg, referenceNetMg: custodyHandovers.referenceNetMg, startedAt: custodyHandovers.startedAt,
    })
    .from(custodyHandovers)
    .innerJoin(goldLots, eq(goldLots.id, custodyHandovers.lotId))
    .leftJoin(custodyLocations, eq(custodyLocations.id, custodyHandovers.fromLocationId))
    .leftJoin(branches, eq(branches.id, custodyLocations.branchId))
    .where(and(eq(custodyHandovers.status, 'PENDING_RECEIPT'), eq(custodyHandovers.toKind, 'STAFF'), eq(custodyHandovers.toStaffId, actor.staffId)))
    .orderBy(asc(custodyHandovers.startedAt));
  const lockers = await db
    .select({ id: custodyLocations.id, code: custodyLocations.code, name: custodyLocations.name, branchId: custodyLocations.branchId, branchName: branches.name, active: custodyLocations.active })
    .from(custodyLocations).innerJoin(branches, eq(branches.id, custodyLocations.branchId))
    .where(and(eq(custodyLocations.kind, 'LOCKER'), eq(custodyLocations.active, true), eq(branches.active, true)))
    .orderBy(asc(branches.name), asc(custodyLocations.name));
  const runners = await db.selectDistinct({ id: staff.id, name: staff.name }).from(staff)
    .innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(and(eq(staffRoles.role, 'FIELD_RUNNER'), eq(staff.active, true), ne(staff.id, actor.staffId)))
    .orderBy(asc(staff.name));
  const s = await custodySettings(db);
  return {
    staffId: actor.staffId,
    carried: carried.map((c) => ({ ...c, pendingHandoverRef: c.pendingHandoverId ? pendingRefs.get(c.pendingHandoverId) ?? null : null })),
    toReceive: toReceive.map((h) => ({ ...h, fromStaffName: h.fromStaffName ?? '' })),
    lockers, runners,
    rules: { runnerLocation: s.runnerLocation, weightToleranceMg: s.weightToleranceMg, toleranceSet: s.toleranceSet },
    serverTime: new Date(),
  };
}
