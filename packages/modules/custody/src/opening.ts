// Owner: Stage 4 track B (Q14 opening lots for imported loans — product owner 1 Dec: yes). Replace the bodies, keep the signatures.
//
// Two people, two phones: a Locker person (or OH) weighs the gold of an imported OPEN gold loan that has no lot and
// registers it (gross / net per purity, jewel count, descriptions, ≥ 1 photo); a second person (OH / Compliance) confirms
// on their own phone. Confirmation makes the lot (nextGoldLotNo), its OPENING event (kernel recordOpeningInTx), the
// OPENING_REFERENCE lot change (who registered and who confirmed the reference) and loans.gold_lot_id — one transaction.
//
// Photos are taken before the lot exists, so they are stored under the lot id the registration will get:
// custodyPhotoS3Key(plannedLotId, loanId, uuid, mime) — the client picks plannedLotId (a fresh uuid) once per
// registration and uploads every photo with { lotId: plannedLotId, scopeId: loanId }. Every key must be exactly such a
// key (isCustodyPhotoKey, never a prefix check) with one plannedLotId, and confirmation creates the lot with that id.
//
// Lock order: the loan → the registration (hand-over level) → counters (the new lot number; no existing lot is locked
// before it — the lot is new) → the new lot (kernel) → freeze rows → the audit row last.
import {
  actionItems, and, asc, customers, eq, goldLotChanges, goldLotOpeningLines, goldLotOpenings, goldLots, inArray, isNull, loans,
  custodyLocations, isUniqueViolation, ne, sql, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  confirmOpeningLotInputSchema, isCustodyPhotoKey, registerOpeningLotInputSchema, type OpeningLotsSetting,
} from '@mmgc/domain';
import { nextGoldLotNo } from '@mmgc/lending';
import {
  ConflictError, NotFoundError, SETTINGS, TwoPersonViolation, ValidationError, assertCan, branchScope, can, completeActionItemsByDedupeKey,
  createActionItem, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { raiseSettingsMissing, requireDevice } from './b-common';
import { custodySettings, ensureCounterLocation, freezeLotInTx, recordOpeningInTx } from './core';
import type { ConfirmedOpening, OpeningCandidate, RegisteredOpening } from './types';

const toRegisterKey = (loanId: string) => `custody.openingToRegister:${loanId}`;
/** Final review I5: the second people of a registration — the branch OH and Compliance (custody.opening.confirm). */
const CONFIRMER_ROLES = ['OH', 'COMPLIANCE'] as const;
const toConfirmKey = (openingId: string, role: string) => `custody.openingToConfirm:${openingId}:${role}`;
async function closeToConfirm(db: DbOrTx, openingId: string, by: string): Promise<void> {
  for (const role of CONFIRMER_ROLES) await completeActionItemsByDedupeKey(db, toConfirmKey(openingId, role), by);
}

/** The loans an opening lot is for: imported, gold, open, no lot yet (the DB guard checks the same at insert). */
const candidateLoan = and(eq(loans.source, 'IMPORT'), eq(loans.type, 'GOLD'), eq(loans.status, 'OPEN'), isNull(loans.goldLotId));
const noLiveRegistration = sql`NOT EXISTS (SELECT 1 FROM gold_lot_openings o WHERE o.loan_id = "loans"."id" AND o.status <> 'REJECTED')`;

/** custody.opening.register — imported open gold loans still without a lot (branch-scoped). */
export async function listImportedLoansWithoutLot(db: DbOrTx, actor: Actor): Promise<OpeningCandidate[]> {
  assertCan(actor, 'custody.opening.register');
  const scope = branchScope(actor, 'custody.opening.register');
  const rows = await db.select({ loanId: loans.id, subHead: loans.subHead, branchId: customers.branchId }).from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId))
    .where(and(candidateLoan, noLiveRegistration, scope ? eq(customers.branchId, scope) : undefined))
    .orderBy(asc(loans.subHead))
    .limit(1000);
  // The Stage 2 import recorded no gold weights, so there is no sheet weight to compare yet (Q14 follow-up).
  return rows.map((r) => ({ ...r, sheetGrossMg: null, sheetNetMg: null }));
}

/** A registration waiting for its second person (the /custody/opening screen). */
export interface PendingOpening {
  openingId: string;
  loanId: string;
  subHead: string;
  branchId: string;
  grossMg: number;
  netMg: number;
  jewelCount: number;
  photoCount: number;
  registeredById: string;
  registeredByName: string;
  registeredAt: Date;
  lines: { purityPpt: number; grossMg: number; netMg: number; jewelCount: number; description: string }[];
}

/** custody.opening.register / custody.opening.confirm — registrations waiting for confirmation (branch-scoped). */
export async function listPendingOpenings(db: DbOrTx, actor: Actor): Promise<PendingOpening[]> {
  const perm = can(actor, 'custody.opening.confirm') ? 'custody.opening.confirm' : 'custody.opening.register';
  assertCan(actor, perm);
  const scope = branchScope(actor, perm);
  const rows = await db
    .select({
      openingId: goldLotOpenings.id, loanId: goldLotOpenings.loanId, subHead: loans.subHead, branchId: goldLotOpenings.branchId,
      grossMg: goldLotOpenings.grossMg, netMg: goldLotOpenings.netMg, jewelCount: goldLotOpenings.jewelCount,
      photoCount: sql<number>`cardinality(${goldLotOpenings.photoKeys})`, registeredById: goldLotOpenings.registeredBy,
      registeredByName: sql<string>`(SELECT s.name FROM staff s WHERE s.id = ${goldLotOpenings.registeredBy})`, registeredAt: goldLotOpenings.registeredAt,
    })
    .from(goldLotOpenings).innerJoin(loans, eq(loans.id, goldLotOpenings.loanId))
    .where(and(eq(goldLotOpenings.status, 'PENDING_CONFIRMATION'), scope ? eq(goldLotOpenings.branchId, scope) : undefined))
    .orderBy(asc(goldLotOpenings.registeredAt));
  const lines = rows.length
    ? await db.select().from(goldLotOpeningLines).where(inArray(goldLotOpeningLines.openingId, rows.map((r) => r.openingId)))
      .orderBy(asc(goldLotOpeningLines.lineNo))
    : [];
  return rows.map((r) => ({
    ...r, photoCount: Number(r.photoCount),
    lines: lines.filter((l) => l.openingId === r.openingId)
      .map((l) => ({ purityPpt: l.purityPpt, grossMg: l.grossMg, netMg: l.netMg, jewelCount: l.jewelCount, description: l.description })),
  }));
}

/** The planned lot id all the registration's photo keys share (exact keys for this loan), else a plain refusal. */
export function plannedLotIdFromPhotos(loanId: string, photoKeys: readonly string[]): string {
  const m = /^vault\/gold-lots\/([0-9a-f-]{36})\/custody\//.exec(photoKeys[0] ?? '');
  const lotId = m?.[1];
  if (!lotId || !photoKeys.every((k) => isCustodyPhotoKey(lotId, loanId, k))) {
    throw new ValidationError('Take the photos again from this screen.', { photoKeys: 'Take the photos again from this screen' });
  }
  return lotId;
}

/**
 * Reads custody.openingLots; unset → a plain refusal (no default — money-affecting rule). The MDs' settingsMissing item
 * is raised by the audit watch (raiseOpeningsToRegister), not here: a refusal rolls the caller's transaction back.
 */
async function openingRule(db: DbOrTx): Promise<OpeningLotsSetting> {
  const { openingLots } = await custodySettings(db);
  if (!openingLots) {
    throw new ValidationError(SETTINGS['custody.openingLots'].notSetMessage ?? 'An MD must set this in Settings first.');
  }
  return openingLots;
}

/** Locks the loan (FOR UPDATE) and checks it may get an opening lot, in the actor's branch scope for `perm`. */
async function lockCandidateLoan(tx: Tx, actor: Actor, loanId: string, perm: 'custody.opening.register' | 'custody.opening.confirm') {
  const [loan] = await tx.select({
    id: loans.id, subHead: loans.subHead, customerId: loans.customerId, source: loans.source, type: loans.type, status: loans.status,
    goldLotId: loans.goldLotId, branchId: customers.branchId,
  }).from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).where(eq(loans.id, loanId)).for('update', { of: loans });
  if (!loan || !can(actor, perm, { branchId: loan.branchId })) throw new NotFoundError('This loan was not found.');
  if (loan.source !== 'IMPORT' || loan.type !== 'GOLD') throw new ValidationError('Opening lots are only for imported gold loans. Loans booked in MMGC-360 already have their lot.');
  if (loan.status !== 'OPEN') throw new ValidationError(`Loan ${loan.subHead} is not open.`);
  if (loan.goldLotId) throw new ConflictError(`Loan ${loan.subHead} already has its gold lot.`);
  return loan;
}

/**
 * custody.opening.register — an imported OPEN gold loan with no lot (registerOpeningLotInputSchema): gross / net per
 * purity, jewel counts, descriptions, ≥ 1 photo, on the registrar's device. Refused while custody.openingLots is unset.
 */
export async function registerOpeningLot(db: DbOrTx, actor: Actor, input: unknown): Promise<RegisteredOpening> {
  const i = parseInput(registerOpeningLotInputSchema, input);
  assertCan(actor, 'custody.opening.register');
  const deviceId = requireDevice(actor);
  const purities = i.lines.map((l) => l.purityPpt);
  if (new Set(purities).size !== purities.length) throw new ValidationError('Put each purity on one line (add the jewels of the same purity together).', { lines: 'One line per purity' });
  const plannedLotId = plannedLotIdFromPhotos(i.loanId, i.photoKeys);
  await openingRule(db);
  try {
    return await db.transaction(async (tx) => {
      const loan = await lockCandidateLoan(tx, actor, i.loanId, 'custody.opening.register');
      const [live] = await tx.select({ id: goldLotOpenings.id }).from(goldLotOpenings)
        .where(and(eq(goldLotOpenings.loanId, loan.id), ne(goldLotOpenings.status, 'REJECTED')));
      if (live) throw new ConflictError(`The gold of loan ${loan.subHead} is already registered and waiting for a second person to confirm it.`);
      // Stage 7 · B2b: gold listed as pledged at an institution at go-live is not with MMGC to weigh.
      const pledged = await tx.execute(sql`SELECT 1 FROM pledge_openings p, jsonb_array_elements(p.lines) x
        WHERE p.status IN ('REGISTERED', 'CONFIRMED') AND x->>'loanId' = ${loan.id}::text LIMIT 1`);
      if (pledged.rows.length > 0) throw new ConflictError(`The gold of loan ${loan.subHead} is listed as pledged at an institution (Funding → Pledges → Opening pledges). Reject that listing first.`);
      const [taken] = await tx.select({ id: goldLots.id }).from(goldLots).where(eq(goldLots.id, plannedLotId));
      if (taken) throw new ValidationError('Take the photos again from this screen.');
      const grossMg = i.lines.reduce((s, l) => s + l.grossGrams, 0);
      const netMg = i.lines.reduce((s, l) => s + l.netGrams, 0);
      const jewelCount = i.lines.reduce((s, l) => s + l.jewelCount, 0);
      const [o] = await tx.insert(goldLotOpenings).values({
        loanId: loan.id, branchId: loan.branchId, grossMg, netMg, jewelCount, photoKeys: i.photoKeys, sheetGrossMg: null, sheetNetMg: null,
        registeredBy: actor.staffId, registeredDeviceId: deviceId,
      }).returning({ id: goldLotOpenings.id });
      await tx.insert(goldLotOpeningLines).values(i.lines.map((l, n) => ({
        openingId: o!.id, lineNo: n + 1, purityPpt: l.purityPpt, grossMg: l.grossGrams, netMg: l.netGrams, jewelCount: l.jewelCount, description: l.description,
      })));
      await completeActionItemsByDedupeKey(tx, toRegisterKey(loan.id), actor.staffId);
      // Tell the second people (I5). A registrar who is an OH sees the item too; confirming refuses them (two people).
      for (const role of CONFIRMER_ROLES) {
        await createActionItem(tx, {
          kind: 'custody.openingToConfirm', assigneeRole: role, branchId: loan.branchId, entityType: 'gold_lot_opening', entityId: o!.id,
          href: '/custody/opening', params: { subHead: loan.subHead }, dedupeKey: toConfirmKey(o!.id, role),
        });
      }
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'custody.opening_registered', entityType: 'gold_lot_opening', entityId: o!.id,
        after: { loanId: loan.id, subHead: loan.subHead, grossMg, netMg, jewelCount, lines: i.lines.length, photoKeys: i.photoKeys }, ip: actor.ip,
      });
      return { openingId: o!.id, status: 'PENDING_CONFIRMATION' as const };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('The gold of this loan is already registered and waiting for a second person to confirm it.');
    throw e;
  }
}

/** Extra, optional confirm input (B): where the gold is kept — an active counter / locker of the branch (default: its counter). */
const confirmPlaceSchema = z.object({ locationId: z.uuid('Choose the counter or locker').nullable().default(null) });

/**
 * custody.opening.confirm — a second person on their own device (confirmOpeningLotInputSchema). CONFIRM → the lot
 * (nextGoldLotNo, reference = the registration), recordOpeningInTx, loans.gold_lot_id, in one transaction; a sheet weight
 * that differs is handled per custody.openingLots.sheetWeightDifference.
 */
export async function confirmOpeningLot(db: DbOrTx, actor: Actor, input: unknown): Promise<ConfirmedOpening> {
  const i = parseInput(confirmOpeningLotInputSchema, input);
  const { locationId } = parseInput(confirmPlaceSchema, input);
  assertCan(actor, 'custody.opening.confirm');
  const deviceId = requireDevice(actor);
  const rule = i.decision === 'CONFIRM' ? await openingRule(db) : null;
  return db.transaction(async (tx) => {
    const [peek] = await tx.select({ loanId: goldLotOpenings.loanId }).from(goldLotOpenings).where(eq(goldLotOpenings.id, i.openingId));
    if (!peek) throw new NotFoundError('This registration was not found.');
    const [loanRow] = await tx.select({ id: loans.id }).from(loans).where(eq(loans.id, peek.loanId)).for('update');
    const [o] = await tx.select().from(goldLotOpenings).where(eq(goldLotOpenings.id, i.openingId)).for('update');
    if (!o || !loanRow || !can(actor, 'custody.opening.confirm', { branchId: o.branchId })) throw new NotFoundError('This registration was not found.');
    if (o.status !== 'PENDING_CONFIRMATION') throw new ConflictError('This registration has already been decided.');
    if (o.registeredBy === actor.staffId) throw new TwoPersonViolation('register and confirm the same opening lot');
    if (o.registeredDeviceId === deviceId) throw new ValidationError('Confirm on your own phone, not the phone the gold was registered on.');
    const decided = { decidedBy: actor.staffId, decidedDeviceId: deviceId, decidedAt: new Date(), decisionNote: i.note, version: o.version + 1 };
    if (i.decision === 'REJECT') {
      await tx.update(goldLotOpenings).set({ ...decided, status: 'REJECTED' }).where(eq(goldLotOpenings.id, o.id));
      await closeToConfirm(tx, o.id, actor.staffId);
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'custody.opening_rejected', entityType: 'gold_lot_opening', entityId: o.id,
        after: { loanId: o.loanId }, reason: i.note, ip: actor.ip,
      });
      return { openingId: o.id, status: 'REJECTED' as const, lotId: null, lotNo: null };
    }
    const loan = await lockCandidateLoan(tx, actor, o.loanId, 'custody.opening.confirm');
    const lotId = plannedLotIdFromPhotos(o.loanId, o.photoKeys);
    // The place is checked before any write (no lot number is taken for a refused confirmation); the kernel checks it again.
    const place = locationId ? { id: locationId } : await ensureCounterLocation(tx, o.branchId);
    const [placeRow] = await tx.select({ kind: custodyLocations.kind, branchId: custodyLocations.branchId, active: custodyLocations.active })
      .from(custodyLocations).where(eq(custodyLocations.id, place.id));
    if (!placeRow || placeRow.branchId !== o.branchId || !placeRow.active || (placeRow.kind !== 'COUNTER' && placeRow.kind !== 'LOCKER')) {
      throw new ValidationError('Choose an active counter or locker of the loan\'s branch.', { locationId: 'Choose the counter or locker' });
    }
    // Closed before the lot number and the new lot (lock order: action items here, then counters → lot → freeze → audit).
    await completeActionItemsByDedupeKey(tx, toRegisterKey(o.loanId), actor.staffId);
    await closeToConfirm(tx, o.id, actor.staffId);
    const lotNo = await nextGoldLotNo(tx);
    await tx.insert(goldLots).values({
      id: lotId, lotNo, ownerKind: 'LOAN', customerId: loan.customerId, branchId: o.branchId, status: 'UNDER_LOAN', referenceGrossMg: o.grossMg,
      referenceNetMg: o.netMg, referencePhotoKeys: o.photoKeys, location: placeRow.kind, locationId: place.id, holderStaffId: o.registeredBy,
      createdBy: actor.staffId,
    });
    // The kernel checks the place is an active counter / locker of the lot's branch.
    const e = await recordOpeningInTx(tx, actor, { lotId, locationId: place.id, holderStaffId: o.registeredBy, photoKeys: o.photoKeys });
    await tx.insert(goldLotChanges).values({
      lotId, kind: 'OPENING_REFERENCE', referenceGrossBeforeMg: o.grossMg, referenceGrossAfterMg: o.grossMg, referenceNetBeforeMg: o.netMg,
      referenceNetAfterMg: o.netMg, referencePhotoKeysAfter: o.photoKeys, loanToId: o.loanId,
      reason: `Opening weighing of imported loan ${loan.subHead}`, recordedBy: o.registeredBy, confirmedBy: actor.staffId,
    });
    await tx.update(loans).set({ goldLotId: lotId }).where(eq(loans.id, o.loanId));
    await tx.update(goldLotOpenings).set({ ...decided, status: 'CONFIRMED', lotId }).where(eq(goldLotOpenings.id, o.id));
    const sheet = sheetOutcome(rule!, o);
    let freezeId: string | null = null;
    if (sheet.differs && rule!.sheetWeightDifference === 'FREEZE') {
      freezeId = (await freezeLotInTx(tx, actor, { lotId, cause: 'STAFF_FLAG', note: sheet.note })).freezeId;
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.opening_confirmed', entityType: 'gold_lot_opening', entityId: o.id,
      after: {
        loanId: o.loanId, subHead: loan.subHead, lotId, lotNo, eventId: e.eventId, locationId: place.id, grossMg: o.grossMg, netMg: o.netMg,
        sheetDifference: sheet.differs ? { rule: rule!.sheetWeightDifference, grossDiffMg: sheet.grossDiffMg, netDiffMg: sheet.netDiffMg, freezeId } : null,
      },
      ip: actor.ip,
    });
    return { openingId: o.id, status: 'CONFIRMED' as const, lotId, lotNo };
  });
}

/**
 * custody.openingLots.sheetWeightDifference (Q14 follow-up) for a registration whose import carried GOLD MASTERSHEET
 * weights. FREEZE freezes the new lot (STAFF_FLAG by the confirmer, with the difference); FLAG_TO_OH and IGNORE are
 * recorded on the confirmation's audit row (FLAG_TO_OH also needs a registered My-actions kind — see the track report).
 * The Stage 2 import recorded no gold weights, so today every registration has none and nothing differs.
 */
export function sheetOutcome(
  rule: OpeningLotsSetting, o: { grossMg: number; netMg: number; sheetGrossMg: number | null; sheetNetMg: number | null },
): { differs: boolean; grossDiffMg: number | null; netDiffMg: number | null; note: string } {
  const grossDiffMg = o.sheetGrossMg === null ? null : o.grossMg - o.sheetGrossMg;
  const netDiffMg = o.sheetNetMg === null ? null : o.netMg - o.sheetNetMg;
  const differs = (grossDiffMg ?? 0) !== 0 || (netDiffMg ?? 0) !== 0;
  const note = `The opening weighing differs from the GOLD MASTERSHEET (gross ${grossDiffMg ?? 0} mg, net ${netDiffMg ?? 0} mg; rule ${rule.sheetWeightDifference}).`;
  return { differs, grossDiffMg, netDiffMg, note };
}

/**
 * The audit watch (Q14): custody.openingToRegister to the branch's Locker staff for each imported open gold loan with no
 * lot and no live registration (one per loan); stale items (the loan got its lot or closed) are closed. While
 * custody.openingLots is unset registration is refused, so no such items — the MDs' settingsMissing item instead.
 */
export async function raiseOpeningsToRegister(db: DbOrTx): Promise<{ raised: number; closed: number; waitingForSettings: boolean }> {
  const candidates = await db.select({ loanId: loans.id, subHead: loans.subHead, branchId: customers.branchId }).from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId)).where(and(candidateLoan, noLiveRegistration));
  const { openingLots } = await custodySettings(db);
  let raised = 0;
  if (!openingLots) {
    if (candidates.length) await raiseSettingsMissing(db, 'custody.openingLots');
    return { raised, closed: 0, waitingForSettings: candidates.length > 0 };
  }
  for (const c of candidates) {
    const r = await createActionItem(db, {
      kind: 'custody.openingToRegister', assigneeRole: 'LOCKER', branchId: c.branchId, entityType: 'loan', entityId: c.loanId,
      href: '/custody/opening', params: { subHead: c.subHead }, dedupeKey: toRegisterKey(c.loanId),
    });
    if (r) raised++;
  }
  const open = await db.select({ id: actionItems.id, entityId: actionItems.entityId }).from(actionItems)
    .where(and(eq(actionItems.kind, 'custody.openingToRegister'), isNull(actionItems.doneAt)));
  const still = new Set(candidates.map((c) => c.loanId));
  let closed = 0;
  for (const it of open) if (it.entityId && !still.has(it.entityId)) closed += await completeActionItemsByDedupeKey(db, toRegisterKey(it.entityId));
  return { raised, closed, waitingForSettings: false };
}
