// Track A read models for the screens (phone-first): a hand-over (receive / cancel), the start form's choices, a freeze
// (verification and the two-person unfreeze), the frozen lots, and the photos of a lot. Read-only; every function
// checks custody.view and the lot's scope (NotFound outside it). Ids, numbers and staff names only — no customer data.
import {
  alias, and, asc, auditLog, custodyEvents, custodyHandovers, custodyLocations, desc, eq, goldLotFreezes, goldLotUnfreezeRequests, goldLots, inArray, isNull, jewels,
  sql, staff, staffRoles, branches, type DbOrTx,
} from '@mmgc/db';
import {
  HANDOVER_LEGS, STAGE4_PURPOSES, findHandoverLeg, isUuid, type CustodyLocationKind, type CustodyPartyKind, type FreezeCause, type HandoverPurpose,
  type HandoverStatus, type Role, type UnfreezeDecision,
} from '@mmgc/domain';
import { ALL_BRANCH_ROLES, NotFoundError, assertCan, can, rolesWith, type Actor } from '@mmgc/platform';
import { isRunnerOnly, lotScope, lotVisible, mayReceiveAt, pendingForMe, staffInfo } from './a-common';
import { custodySetting, custodySettings, weighingTolerance } from './core';
import { latestVerificationWeigh, staleVerification, type StaleVerification } from './freeze';
import { handoverRows, lotRows, mayCancelAsOh } from './handover';
import type { HandoverRow, LotRow } from './types';

const notFound = (what: string) => new NotFoundError(`This ${what} was not found.`);

// ---------------------------------------------------------------- a hand-over (receive / cancel)

export interface HandoverView {
  /** partialJewelCount: a part release's hand-back (final review C-3) — those jewels leave, the lot stays; null = whole lot. */
  handover: HandoverRow & { toLocationKind: CustodyLocationKind | null; giverPhotoCount: number; cancelReason: string | null; partialJewelCount: number | null };
  lot: { id: string; lotNo: string; frozen: boolean; referenceGrossMg: number; referenceNetMg: number; referencePhotoCount: number };
  /** The receiving person may record it now (another person, another phone, the named receiver or their role there). */
  canReceive: boolean;
  /** Why this person cannot receive it (a plain reason), when they otherwise could see it. */
  cannotReceiveReason: 'GIVER' | 'SAME_DEVICE' | 'NOT_FOR_YOU' | 'NO_DEVICE' | null;
  canCancel: boolean;
  /** Final review I4: this person cancels as the branch OH (not the giver), e.g. the lot froze or the giver is away. */
  cancelAsOh: boolean;
  /** The leg records the phone's location (a STAFF side), and what happens without one (custody.runnerLocation). */
  gpsRequired: boolean;
  runnerLocationRule: 'REFUSE' | 'ALLOW_WITH_REASON_AND_ALERT' | null;
  toleranceMg: number;
  toleranceUnset: boolean;
  received: { byName: string | null; eventId: string | null; differenceMg: number | null; at: Date | null } | null;
}

export async function getHandoverView(db: DbOrTx, actor: Actor, handoverId: string): Promise<HandoverView> {
  assertCan(actor, 'custody.view');
  if (!isUuid(handoverId)) throw notFound('hand-over');
  const [h] = await db.select().from(custodyHandovers).where(eq(custodyHandovers.id, handoverId));
  if (!h) throw notFound('hand-over');
  const involved = h.fromStaffId === actor.staffId || h.receivedBy === actor.staffId;
  const forMe = h.status === 'PENDING_RECEIPT'
    && (await db.select({ id: custodyHandovers.id }).from(custodyHandovers).where(and(eq(custodyHandovers.id, h.id), pendingForMe(actor)))).length > 0;
  if (!involved && !forMe && !(await lotVisible(db, actor, h.lotId))) throw notFound('hand-over');
  const [row] = await handoverRows(db, eq(custodyHandovers.id, h.id), new Date(), 1);
  const [lot] = await db.select().from(goldLots).where(eq(goldLots.id, h.lotId));
  const toKind = h.toLocationId ? (await db.select({ k: custodyLocations.kind }).from(custodyLocations).where(eq(custodyLocations.id, h.toLocationId)))[0]?.k ?? null : null;
  // Only what the screen needs (final review minor 3).
  const s = { ...(await weighingTolerance(db)), runnerLocation: await custodySetting(db, 'custody.runnerLocation') };
  const leg = findHandoverLeg(h.purpose, h.fromKind, h.toKind);
  let reason: HandoverView['cannotReceiveReason'] = null;
  if (h.status === 'PENDING_RECEIPT') {
    if (h.fromStaffId === actor.staffId) reason = 'GIVER';
    else if (!forMe || (h.purpose === 'VERIFICATION' && !can(actor, 'custody.verify'))) reason = 'NOT_FOR_YOU';
    else if (!actor.deviceId) reason = 'NO_DEVICE';
    else if (actor.deviceId === h.giverDeviceId) reason = 'SAME_DEVICE';
  }
  const cancelAsOh = h.status === 'PENDING_RECEIPT' && h.fromStaffId !== actor.staffId && (await mayCancelAsOh(db, actor, h));
  let received: HandoverView['received'] = null;
  if (h.receiveEventId) {
    const [e] = await db.select({ d: custodyEvents.differenceMg, by: staff.name }).from(custodyEvents).innerJoin(staff, eq(staff.id, custodyEvents.recordedBy))
      .where(eq(custodyEvents.id, h.receiveEventId));
    received = { byName: e?.by ?? null, eventId: h.receiveEventId, differenceMg: e?.d ?? null, at: h.receivedAt };
  }
  return {
    handover: { ...row!, toLocationKind: toKind, giverPhotoCount: h.giverPhotoKeys.length, cancelReason: h.cancelReason, partialJewelCount: h.jewelIds?.length ?? null },
    lot: {
      id: lot!.id, lotNo: lot!.lotNo, frozen: lot!.frozen, referenceGrossMg: lot!.referenceGrossMg, referenceNetMg: lot!.referenceNetMg,
      referencePhotoCount: lot!.referencePhotoKeys.length,
    },
    canReceive: h.status === 'PENDING_RECEIPT' && reason === null && can(actor, 'custody.handover.receive'),
    cannotReceiveReason: reason,
    canCancel: h.status === 'PENDING_RECEIPT' && (h.fromStaffId === actor.staffId || cancelAsOh),
    cancelAsOh,
    gpsRequired: Boolean(leg?.gpsRequired),
    runnerLocationRule: s.runnerLocation?.whenUnavailable ?? null,
    toleranceMg: s.weightToleranceMg,
    toleranceUnset: !s.toleranceSet,
    received,
  };
}

// ---------------------------------------------------------------- the start form's choices

export interface StartOptions {
  lot: LotRow & { branchId: string; designatedOhId: string | null; designatedOhName: string | null };
  /** Why this person cannot start a hand-over of this lot now (null = they can). */
  blocked: 'FROZEN_NOT_DESIGNATED' | 'OPEN_HANDOVER' | 'NOT_YOURS' | 'RELEASED' | null;
  purposes: HandoverPurpose[];
  fromKind: CustodyPartyKind;
  /** Active counters / lockers it may go to (same branch from a counter / locker; any branch from a person). */
  locations: { id: string; kind: CustodyLocationKind; name: string; branchId: string; branchCode: string }[];
  /** People who may receive (active, custody.handover.receive), for a person or a named receiver at a place. */
  people: { id: string; name: string; branchId: string; roles: Role[] }[];
  /** Per counter / locker: the people who may be named to receive there (its branch, or an all-branch role). */
  receiversAt: Record<string, string[]>;
  /** Roles that may receive at a counter / locker (anyone with that role there). */
  roles: Role[];
  gpsRequiredFor: Partial<Record<CustodyPartyKind, boolean>>;
  runnerLocationRule: 'REFUSE' | 'ALLOW_WITH_REASON_AND_ALERT' | null;
}

export async function handoverStartOptions(db: DbOrTx, actor: Actor, lotId: string): Promise<StartOptions> {
  assertCan(actor, 'custody.handover.give');
  if (!isUuid(lotId)) throw notFound('gold lot');
  const [row] = await lotRows(db, and(eq(goldLots.id, lotId), lotScope(actor)), 1);
  if (!row) throw notFound('gold lot');
  const [lot] = await db.select().from(goldLots).where(eq(goldLots.id, lotId));
  const designatedBy = alias(staff, 'designated_by');
  const [f] = await db.select({ id: designatedBy.id, name: designatedBy.name }).from(goldLotFreezes)
    .leftJoin(designatedBy, eq(designatedBy.id, goldLotFreezes.verificationDesignatedBy))
    .where(and(eq(goldLotFreezes.lotId, lotId), isNull(goldLotFreezes.unfrozenAt)));
  const [open] = await db.select({ id: custodyHandovers.id }).from(custodyHandovers)
    .where(and(eq(custodyHandovers.lotId, lotId), eq(custodyHandovers.status, 'PENDING_RECEIPT')));
  const fromKind: CustodyPartyKind = lot!.location === 'STAFF' ? 'STAFF' : 'LOCATION';
  let fromBranch: string | null = null;
  if (lot!.locationId) fromBranch = (await db.select({ b: custodyLocations.branchId }).from(custodyLocations).where(eq(custodyLocations.id, lot!.locationId)))[0]!.b;
  let blocked: StartOptions['blocked'] = null;
  if (lot!.status === 'RELEASED') blocked = 'RELEASED';
  else if (fromKind === 'STAFF' ? lot!.holderStaffId !== actor.staffId
    : isRunnerOnly(actor, 'custody.handover.give') || !can(actor, 'custody.handover.give', { branchId: fromBranch! })) blocked = 'NOT_YOURS';
  else if (open) blocked = 'OPEN_HANDOVER';
  else if (lot!.frozen && !f?.id) blocked = 'FROZEN_NOT_DESIGNATED';
  const purposes: HandoverPurpose[] = lot!.frozen ? ['VERIFICATION'] : STAGE4_PURPOSES.filter((p) => p !== 'VERIFICATION');
  const locs = await db.select({ id: custodyLocations.id, kind: custodyLocations.kind, name: custodyLocations.name, branchCode: branches.code, branchId: custodyLocations.branchId })
    .from(custodyLocations).innerJoin(branches, eq(branches.id, custodyLocations.branchId))
    .where(and(eq(custodyLocations.active, true), inArray(custodyLocations.kind, ['COUNTER', 'LOCKER'])))
    .orderBy(asc(branches.code), asc(custodyLocations.kind), asc(custodyLocations.name));
  const receiveRoles = rolesWith('custody.handover.receive');
  const staffRows = await db.select({ id: staff.id }).from(staff).innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(and(eq(staff.active, true), inArray(staffRoles.role, [...receiveRoles])));
  const info = await staffInfo(db, staffRows.map((r) => r.id));
  let people = [...info.values()].filter((p) => p.id !== actor.staffId && mayReceiveAt(p, null))
    .map((p) => ({ id: p.id, name: p.name, branchId: p.branchId, roles: p.roles })).sort((a, b) => a.name.localeCompare(b.name));
  if (lot!.frozen) people = people.filter((p) => p.id === f?.id);
  const gps = (to: CustodyPartyKind) => HANDOVER_LEGS[purposes[0]!].some((l) => l.from === fromKind && l.to === to && l.gpsRequired);
  const locations = lot!.frozen ? [] : locs.filter((l) => l.id !== lot!.locationId && (fromKind === 'STAFF' || l.branchId === fromBranch))
    .map(({ id, kind, name, branchId, branchCode }) => ({ id, kind, name, branchId, branchCode }));
  const receiversAt = Object.fromEntries(locations.map((l) => [l.id, people.filter((p) => mayReceiveAt(info.get(p.id)!, l.branchId)).map((p) => p.id)]));
  return {
    lot: { ...row, branchId: lot!.branchId, designatedOhId: f?.id ?? null, designatedOhName: f?.name ?? null },
    blocked, purposes, fromKind,
    locations,
    receiversAt,
    people,
    roles: receiveRoles.filter((r) => !ALL_BRANCH_ROLES.has(r) || r === 'OH'),
    gpsRequiredFor: { LOCATION: gps('LOCATION'), STAFF: gps('STAFF') },
    runnerLocationRule: (await custodySetting(db, 'custody.runnerLocation'))?.whenUnavailable ?? null,
  };
}

// ---------------------------------------------------------------- a freeze (verification, unfreeze)

export interface FreezePage {
  freeze: {
    id: string; cause: FreezeCause; raisedAt: Date; raisedByName: string | null; differenceMg: number | null; note: string | null; unfrozenAt: Date | null;
    designatedOhId: string | null; designatedOhName: string | null; handoverRef: string | null; handoverId: string | null;
  };
  lot: LotRow & { holderStaffId: string | null };
  /** Staff flags raised on the lot while this freeze was open (R2: each is a new fact; the note is kept on its audit row). */
  laterFlags: { at: Date; byName: string | null; note: string | null }[];
  /** The latest verification weighing after the freeze (the proposal names it). */
  verification: { eventId: string; at: Date; weighedGrossMg: number; differenceMg: number } | null;
  requests: {
    id: string; proposedByName: string; proposedAt: Date; investigationNote: string; correction: { grossMg: number; netMg: number; photoCount: number; reason: string } | null;
    decision: UnfreezeDecision | null; decidedByName: string | null; decidedAt: Date | null; decisionNote: string | null;
    /** R2: a pending proposal whose weighing is no longer the latest fact about the lot (the MD may only reject it). */
    stale: StaleVerification | null;
  }[];
  can: {
    designate: boolean;
    weigh: boolean;
    /** This person holds the lot (or is at its counter / locker) and may hand it to the designated OH. */
    handToVerifier: boolean;
    propose: boolean;
    decide: boolean;
  };
  /** Why the person cannot propose / decide although their role could (plain reason codes). */
  proposeBlocked: 'SETTING_UNSET' | 'INVOLVED' | 'NO_VERIFICATION' | 'OPEN_REQUEST' | null;
  decideBlocked: 'SETTING_UNSET' | 'INVOLVED' | 'PROPOSER' | null;
  allowReferenceCorrection: boolean;
}

export async function getFreezePage(db: DbOrTx, actor: Actor, freezeId: string): Promise<FreezePage> {
  assertCan(actor, 'custody.view');
  if (!isUuid(freezeId)) throw notFound('frozen lot');
  const raiser = alias(staff, 'raiser');
  const designated = alias(staff, 'designated');
  const [f] = await db.select({
    id: goldLotFreezes.id, lotId: goldLotFreezes.lotId, cause: goldLotFreezes.cause, raisedAt: goldLotFreezes.raisedAt, raisedByName: raiser.name,
    differenceMg: goldLotFreezes.differenceMg, note: goldLotFreezes.note, unfrozenAt: goldLotFreezes.unfrozenAt, designatedOhId: goldLotFreezes.verificationDesignatedBy,
    designatedOhName: designated.name, handoverId: goldLotFreezes.handoverId, handoverRef: custodyHandovers.ref, giver: custodyHandovers.fromStaffId,
    receiver: custodyHandovers.receivedBy,
  }).from(goldLotFreezes)
    .leftJoin(raiser, eq(raiser.id, goldLotFreezes.raisedBy))
    .leftJoin(designated, eq(designated.id, goldLotFreezes.verificationDesignatedBy))
    .leftJoin(custodyHandovers, eq(custodyHandovers.id, goldLotFreezes.handoverId))
    .where(eq(goldLotFreezes.id, freezeId));
  if (!f || !(await lotVisible(db, actor, f.lotId))) throw notFound('frozen lot');
  const [row] = await lotRows(db, eq(goldLots.id, f.lotId), 1);
  const [lot] = await db.select({ holder: goldLots.holderStaffId, location: goldLots.location, locationId: goldLots.locationId, branchId: goldLots.branchId })
    .from(goldLots).where(eq(goldLots.id, f.lotId));
  const proposer = alias(staff, 'proposer');
  const decider = alias(staff, 'decider');
  const reqs = await db.select({
    id: goldLotUnfreezeRequests.id, proposedBy: goldLotUnfreezeRequests.proposedBy, proposedByName: proposer.name, proposedAt: goldLotUnfreezeRequests.proposedAt,
    investigationNote: goldLotUnfreezeRequests.investigationNote, gross: goldLotUnfreezeRequests.proposedReferenceGrossMg, net: goldLotUnfreezeRequests.proposedReferenceNetMg,
    photos: goldLotUnfreezeRequests.proposedReferencePhotoKeys, reason: goldLotUnfreezeRequests.referenceCorrectionReason, decision: goldLotUnfreezeRequests.decision,
    decidedByName: decider.name, decidedAt: goldLotUnfreezeRequests.decidedAt, decisionNote: goldLotUnfreezeRequests.decisionNote,
    verificationEventId: goldLotUnfreezeRequests.verificationEventId,
  }).from(goldLotUnfreezeRequests)
    .innerJoin(proposer, eq(proposer.id, goldLotUnfreezeRequests.proposedBy))
    .leftJoin(decider, eq(decider.id, goldLotUnfreezeRequests.decidedBy))
    .where(eq(goldLotUnfreezeRequests.freezeId, f.id)).orderBy(desc(goldLotUnfreezeRequests.proposedAt));
  const flagger = alias(staff, 'flagger');
  const laterFlags = await db.select({ at: auditLog.at, byName: flagger.name, note: auditLog.reason }).from(auditLog)
    .leftJoin(flagger, eq(flagger.id, auditLog.actorStaffId))
    .where(and(
      eq(auditLog.entityType, 'gold_lot'), eq(auditLog.entityId, f.lotId), eq(auditLog.action, 'custody.lot_flagged'),
      sql`${auditLog.after}->>'freezeId' = ${f.id}`, sql`${auditLog.after}->>'alreadyFrozen' = 'true'`,
    )).orderBy(asc(auditLog.seq));
  const s = await custodySettings(db);
  const open = !f.unfrozenAt;
  const latest = open ? await latestVerificationWeigh(db, { lotId: f.lotId, raisedAt: f.raisedAt }) : null;
  // R2: a weighing a later fact overtook (e.g. "not found" in a surprise audit) cannot carry a proposal.
  const verification = latest && !(await staleVerification(db, f.lotId, latest.id)) ? latest : null;
  const involved = new Set([f.giver, f.receiver].filter(Boolean));
  const excluded = Boolean(s.unfreeze?.excludeInvolvedStaff) && involved.has(actor.staffId);
  const pending = reqs.find((r) => r.decision === null);
  const pendingStale = pending && open ? await staleVerification(db, f.lotId, pending.verificationEventId) : null;
  let proposeBlocked: FreezePage['proposeBlocked'] = null;
  if (!s.unfreeze) proposeBlocked = 'SETTING_UNSET';
  else if (excluded) proposeBlocked = 'INVOLVED';
  else if (pending) proposeBlocked = 'OPEN_REQUEST';
  else if (!verification) proposeBlocked = 'NO_VERIFICATION';
  let decideBlocked: FreezePage['decideBlocked'] = null;
  if (!s.unfreeze) decideBlocked = 'SETTING_UNSET';
  else if (pending && pending.proposedBy === actor.staffId) decideBlocked = 'PROPOSER';
  else if (excluded) decideBlocked = 'INVOLVED';
  const holdsIt = lot!.location === 'STAFF' && lot!.holder === actor.staffId;
  let atItsPlace = false;
  if (lot!.locationId && !isRunnerOnly(actor, 'custody.handover.give')) {
    const [l] = await db.select({ b: custodyLocations.branchId }).from(custodyLocations).where(eq(custodyLocations.id, lot!.locationId));
    atItsPlace = can(actor, 'custody.handover.give', { branchId: l!.b });
  }
  const verifyHere = can(actor, 'custody.verify', { branchId: lot!.branchId });
  return {
    freeze: {
      id: f.id, cause: f.cause, raisedAt: f.raisedAt, raisedByName: f.raisedByName, differenceMg: f.differenceMg, note: f.note, unfrozenAt: f.unfrozenAt,
      designatedOhId: f.designatedOhId, designatedOhName: f.designatedOhName, handoverRef: f.handoverRef, handoverId: f.handoverId,
    },
    lot: { ...row!, holderStaffId: lot!.holder },
    laterFlags,
    verification: verification ? { eventId: verification.id, at: verification.at, weighedGrossMg: verification.weighedGrossMg, differenceMg: verification.differenceMg } : null,
    requests: reqs.map((r) => ({
      id: r.id, proposedByName: r.proposedByName, proposedAt: r.proposedAt, investigationNote: r.investigationNote,
      correction: r.gross !== null ? { grossMg: r.gross, netMg: r.net!, photoCount: r.photos?.length ?? 0, reason: r.reason ?? '' } : null,
      decision: r.decision, decidedByName: r.decidedByName, decidedAt: r.decidedAt, decisionNote: r.decisionNote,
      stale: r === pending ? pendingStale : null,
    })),
    can: {
      designate: open && verifyHere && !f.designatedOhId,
      weigh: open && verifyHere && holdsIt && (!f.designatedOhId || f.designatedOhId === actor.staffId),
      handToVerifier: open && Boolean(f.designatedOhId) && f.designatedOhId !== actor.staffId && can(actor, 'custody.handover.give') && (holdsIt || atItsPlace),
      propose: open && can(actor, 'custody.unfreeze.propose') && proposeBlocked === null,
      decide: open && can(actor, 'custody.unfreeze.confirm') && Boolean(pending) && decideBlocked === null,
    },
    proposeBlocked, decideBlocked,
    allowReferenceCorrection: Boolean(s.unfreeze?.allowReferenceCorrection),
  };
}

// ---------------------------------------------------------------- frozen lots (the OH's and MDs' card)

export interface FrozenLotRow extends LotRow {
  freezeId: string;
  cause: FreezeCause;
  raisedAt: Date;
  /** An unfreeze is waiting for an MD. */
  awaitingDecision: boolean;
}

export async function listFrozenLots(db: DbOrTx, actor: Actor): Promise<FrozenLotRow[]> {
  assertCan(actor, 'custody.view');
  const rows = await lotRows(db, and(eq(goldLots.frozen, true), lotScope(actor)));
  if (!rows.length) return [];
  const fs = await db.select({ lotId: goldLotFreezes.lotId, id: goldLotFreezes.id, cause: goldLotFreezes.cause, raisedAt: goldLotFreezes.raisedAt })
    .from(goldLotFreezes).where(and(inArray(goldLotFreezes.lotId, rows.map((r) => r.id)), isNull(goldLotFreezes.unfrozenAt)));
  const waiting = new Set((await db.select({ f: goldLotUnfreezeRequests.freezeId }).from(goldLotUnfreezeRequests)
    .where(and(inArray(goldLotUnfreezeRequests.freezeId, fs.length ? fs.map((f) => f.id) : ['00000000-0000-4000-8000-000000000000']), isNull(goldLotUnfreezeRequests.decision))))
    .map((r) => r.f));
  const byLot = new Map(fs.map((f) => [f.lotId, f]));
  return rows.flatMap((r) => {
    const f = byLot.get(r.id);
    return f ? [{ ...r, freezeId: f.id, cause: f.cause, raisedAt: f.raisedAt, awaitingDecision: waiting.has(f.id) }] : [];
  }).sort((a, b) => b.raisedAt.getTime() - a.raisedAt.getTime());
}

// ---------------------------------------------------------------- photos of a lot (side by side)

export interface LotPhotoSet {
  /** The id the photo route takes (/custody/lots/<lotId>/photos/<sourceId>/<n>). */
  sourceId: string;
  kind: 'REFERENCE' | 'JEWEL';
  count: number;
  /** Jewel line: description, purity (ppt), gross / net mg. */
  jewel: { lineNo: number; description: string; purityPpt: number; grossMg: number; netMg: number } | null;
}

/** The lot's reference photos and its jewels' appraisal photos (3a), for the side-by-side view. */
export async function lotPhotoSets(db: DbOrTx, actor: Actor, lotId: string): Promise<LotPhotoSet[]> {
  assertCan(actor, 'custody.view');
  if (!isUuid(lotId) || !(await lotVisible(db, actor, lotId))) throw notFound('gold lot');
  const [lot] = await db.select({ keys: goldLots.referencePhotoKeys }).from(goldLots).where(eq(goldLots.id, lotId));
  const js = await db.select({
    id: jewels.id, lineNo: jewels.lineNo, description: jewels.description, purityPpt: jewels.purityPpt, grossMg: jewels.grossMg, netMg: jewels.netMg, keys: jewels.photoKeys,
  }).from(jewels).where(and(eq(jewels.goldLotId, lotId), isNull(jewels.releasedAt))).orderBy(asc(jewels.lineNo));
  return [
    { sourceId: lotId, kind: 'REFERENCE' as const, count: lot!.keys.length, jewel: null },
    ...js.map((j) => ({
      sourceId: j.id, kind: 'JEWEL' as const, count: j.keys.length,
      jewel: { lineNo: j.lineNo, description: j.description, purityPpt: j.purityPpt, grossMg: j.grossMg, netMg: j.netMg },
    })),
  ];
}

/** Statuses a hand-over list may show (used by the screens' labels). */
export const HANDOVER_STATUS_ORDER: readonly HandoverStatus[] = ['PENDING_RECEIPT', 'RECEIVED', 'RECEIVED_FROZEN', 'CANCELLED'];
