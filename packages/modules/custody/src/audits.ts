// Owner: Stage 4 track B (surprise locker audits). Replace the bodies, keep the signatures.
//
// Commit–reveal: at creation the audit stores only seed_hash = sha256(seed); the seed is revealed when the audit is
// completed or cancelled (the DB refuses a seed that does not hash to seed_hash). The seed is
// HMAC-SHA256(APP_LOOKUP_KEY, 'custody.audit.seed:<audit id>') with a fresh random audit id (crypto.randomUUID): nobody
// without the server key can predict it, and the server can re-derive it at reveal time without storing it (the table
// has no place for a sealed seed). The sample is drawn per locker with selectSample over the lots in that locker at
// creation; that population (lot ids per locker) is kept in sample_rule so anyone can re-derive the sample from the
// revealed seed. Only LOCKER locations are sampled: the setting has no "include the counter" option and the DB refuses
// audit items for lots that are not in a locker of the audit's branch (gold at the counter is in daily use).
//
// The sampled lot list is hidden from everyone but MDs until the Locker person starts the audit; an audit whose start
// window has not opened yet is hidden from everyone but MDs altogether (it is a surprise).
//
// Lock order (weigh / missing): the locker audit row → its item row → the gold lot (the kernel) → freeze rows (the kernel)
// → the audit chain (the kernel's freeze audit row, then this file's audit row last). After the freeze's audit row only
// rows already held are updated, and only action items whose dedupe key belongs to the locked audit / item are written.
// Scheduling: the (branch, period) advisory lock → the AUD counter → the new audit row → the audit chain.
import { randomInt, randomUUID } from 'node:crypto';
import {
  alias, and, asc, branches, counters, custodyEvents, custodyLocations, desc, eq, goldLots, inArray, isNull, lockerAuditItems, lockerAudits,
  sql, staff, type DbOrTx, type Tx,
} from '@mmgc/db';
import { z } from 'zod';
import {
  AUDIT_REF_COUNTER, auditSampleSize, auditSeedHash, completeAuditInputSchema, countersignAuditInputSchema, cancelAuditInputSchema,
  formatAuditRef, markAuditLotMissingInputSchema, selectSample, startAuditInputSchema, weighAuditLotInputSchema, isCustodyPhotoKey,
  type AuditSetting, type CustodyParty, type Role,
} from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, TwoPersonViolation, ValidationError, assertCan, branchScope, can, completeActionItemsByDedupeKey,
  createActionItem, keyedHash, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { auditPeriod, pickAuditWindow } from './b-audit-schedule';
import { raiseSettingsMissing, requireDevice } from './b-common';
import { custodySettings, freezeLotInTx, lockLot, recordCustodyEventInTx } from './core';
import type { AuditDetail, AuditItemRow, AuditRow, LockedLot, RecordedCustodyEvent, ScheduleAuditsResult } from './types';

// ---------------------------------------------------------------- the sample snapshot (locker_audits.sample_rule)

/** What sample_rule holds: the setting as it was, and the population each locker's sample was drawn from. */
export interface AuditSampleSnapshot {
  setting: AuditSetting;
  /** Always true in Stage 4: only lots in LOCKER locations are sampled (see the file comment). */
  lockersOnly: true;
  population: { locationId: string; lotIds: string[]; sampleSize: number }[];
}

/** The audit's seed: HMAC-SHA256(APP_LOOKUP_KEY, 'custody.audit.seed:<audit id>') — 64 hex characters. */
export const auditSeedFor = (auditId: string): string => keyedHash('custody.audit.seed', auditId);

/** Re-derives an audit's sample from its revealed seed and stored population (what anyone can check with sha256). */
export function rederiveAuditSample(snapshot: AuditSampleSnapshot, seed: string): string[] {
  return snapshot.population.flatMap((p) => selectSample(p.lotIds, seed, p.sampleSize));
}

const dueKey = (auditId: string) => `custody.auditDue:${auditId}`;
const overdueKey = (auditId: string) => `custody.auditOverdue:${auditId}`;
const countersignKey = (auditId: string, role: Role) => `custody.auditToCountersign:${auditId}:${role}`;
const reportKey = (auditId: string) => `custody.auditReport:${auditId}`;
const missingKey = (auditItemId: string, role: 'OH' | 'MD') => `custody.auditMissing:${auditItemId}:${role}`;
const movedKey = (auditItemId: string) => `custody.auditLotMoved:${auditItemId}`;

async function nextAuditRef(tx: DbOrTx): Promise<string> {
  const [r] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, AUDIT_REF_COUNTER))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  if (!r) throw new Error('The audit number counter is missing');
  return formatAuditRef(Number(r.issued));
}

// ---------------------------------------------------------------- scheduling (the audit watch)

/** Test seams for scheduleAudits: the random draws and the new audit's id (production: crypto). */
export interface ScheduleDeps {
  randomInt: (maxExclusive: number) => number;
  newAuditId: () => string;
}
const CRYPTO_DEPS: ScheduleDeps = { randomInt: (n) => randomInt(n), newAuditId: () => randomUUID() };

/**
 * System (the audit watch): one audit per branch per period from custody.audit — sample per locker (auditSampleSize,
 * selectSample with a random seed; seed_hash = auditSeedHash(seed) committed now, the seed revealed at completion), a random
 * start window inside the MD's window, due after completeWithinHours. Unset setting → none + custody.settingsMissing.
 * Idempotent per (branch, period).
 */
export async function scheduleAudits(db: DbOrTx, now?: Date): Promise<ScheduleAuditsResult> {
  return scheduleAuditsWith(db, now ?? new Date(), CRYPTO_DEPS);
}

/** scheduleAudits with explicit randomness (tests). A branch with no lot in a locker gets no audit this run. */
export async function scheduleAuditsWith(db: DbOrTx, now: Date, deps: ScheduleDeps): Promise<ScheduleAuditsResult> {
  const { audit: setting } = await custodySettings(db);
  if (!setting) {
    await raiseSettingsMissing(db, 'custody.audit');
    return { created: 0, existing: 0, waitingForSettings: true };
  }
  const period = auditPeriod(now, setting.frequency);
  const branchRows = await db.select({ id: branches.id }).from(branches).where(eq(branches.active, true)).orderBy(asc(branches.code));
  let created = 0;
  let existing = 0;
  for (const b of branchRows) {
    const r = await db.transaction(async (tx) => {
      // One run at a time per (branch, period): a losing run waits here, then finds the audit (it takes no AUD number).
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`custody.audit.schedule:${b.id}:${period.key}`}, 0))`);
      const [found] = await tx.select({ id: lockerAudits.id }).from(lockerAudits)
        .where(and(eq(lockerAudits.branchId, b.id), eq(lockerAudits.periodKey, period.key)));
      if (found) return 'existing' as const;
      const lots = await tx.select({ lotId: goldLots.id, locationId: custodyLocations.id }).from(goldLots)
        .innerJoin(custodyLocations, eq(custodyLocations.id, goldLots.locationId))
        .where(and(eq(custodyLocations.branchId, b.id), eq(custodyLocations.kind, 'LOCKER')))
        .orderBy(asc(custodyLocations.id), asc(goldLots.id));
      if (lots.length === 0) return 'none' as const;
      const window = pickAuditWindow({
        now, days: period.days, window: setting.startWindow, completeWithinHours: setting.completeWithinHours, randomInt: deps.randomInt,
      });
      if (!window) return 'none' as const;
      const auditId = deps.newAuditId();
      const seed = auditSeedFor(auditId);
      const byLocker = new Map<string, string[]>();
      for (const l of lots) byLocker.set(l.locationId, [...(byLocker.get(l.locationId) ?? []), l.lotId]);
      const population = [...byLocker].map(([locationId, lotIds]) => ({ locationId, lotIds, sampleSize: auditSampleSize(setting.sample, lotIds.length) }));
      const snapshot: AuditSampleSnapshot = { setting, lockersOnly: true, population };
      const sample = population.flatMap((p) => selectSample(p.lotIds, seed, p.sampleSize).map((lotId) => ({ lotId, locationId: p.locationId })));
      const ref = await nextAuditRef(tx);
      const [a] = await tx.insert(lockerAudits).values({
        id: auditId, ref, branchId: b.id, periodKey: period.key, sampleRule: snapshot, seedHash: auditSeedHash(seed), lotsInScope: lots.length,
        sampleSize: sample.length, windowFrom: window.windowFrom, windowTo: window.windowTo, dueAt: window.dueAt,
      }).onConflictDoNothing().returning({ id: lockerAudits.id });
      if (!a) throw new Error('A locker audit for this branch and period appeared despite the scheduling lock');
      if (sample.length) await tx.insert(lockerAuditItems).values(sample.map((s) => ({ auditId, lotId: s.lotId, locationId: s.locationId })));
      // No lot ids in the audit row: the sample stays hidden until the audit starts.
      await recordAudit(tx, {
        actorStaffId: null, action: 'custody.audit_scheduled', entityType: 'locker_audit', entityId: auditId,
        after: { ref, branchId: b.id, periodKey: period.key, lotsInScope: lots.length, sampleSize: sample.length, seedHash: auditSeedHash(seed), dueAt: window.dueAt },
      });
      return 'created' as const;
    });
    if (r === 'created') created++;
    else if (r === 'existing') existing++;
  }
  return { created, existing, waitingForSettings: false };
}

// ---------------------------------------------------------------- reading

const isMd = (actor: Actor) => can(actor, 'custody.audit.schedule');

function assertCanSeeAudits(actor: Actor): void {
  if (!can(actor, 'custody.audit.view') && !can(actor, 'custody.audit.run')) throw new ForbiddenError();
}

/** The branch filter for an actor reading audits (null = all branches). */
function auditScope(actor: Actor): string | null {
  const scopes = [
    can(actor, 'custody.audit.view') ? branchScope(actor, 'custody.audit.view') : undefined,
    can(actor, 'custody.audit.run') ? branchScope(actor, 'custody.audit.run') : undefined,
  ].filter((s): s is string | null => s !== undefined);
  return scopes.includes(null) ? null : (scopes[0] ?? actor.branchId);
}

// Qualified by hand (drizzle renders unqualified column names in a one-table select).
const startedByStaff = sql<string | null>`(SELECT s.name FROM staff s WHERE s.id = "locker_audits"."started_by")`;
const secondPersonStaff = sql<string | null>`(SELECT s.name FROM staff s WHERE s.id = "locker_audits"."second_person_id")`;

const AUDIT_COLUMNS = {
  id: lockerAudits.id, ref: lockerAudits.ref, branchId: lockerAudits.branchId, periodKey: lockerAudits.periodKey, status: lockerAudits.status,
  sampleSize: lockerAudits.sampleSize, lotsInScope: lockerAudits.lotsInScope, dueAt: lockerAudits.dueAt, startedByName: startedByStaff,
};

/** Hidden: an audit whose window has not opened (still SCHEDULED) is shown only to MDs. */
const visibleBeforeWindow = (actor: Actor, now: Date) =>
  isMd(actor) ? undefined : sql`NOT (${lockerAudits.status} = 'SCHEDULED' AND ${lockerAudits.windowFrom} > ${now})`;

/** custody.audit.view / custody.audit.run — the audit; items hidden from all but the MD until started. */
export async function getAudit(db: DbOrTx, actor: Actor, auditId: string): Promise<AuditDetail> {
  assertCanSeeAudits(actor);
  const now = new Date();
  const scope = auditScope(actor);
  const [a] = await db.select({ ...AUDIT_COLUMNS, seedHash: lockerAudits.seedHash, seed: lockerAudits.seed, secondPersonName: secondPersonStaff })
    .from(lockerAudits)
    .where(and(eq(lockerAudits.id, auditId), scope ? eq(lockerAudits.branchId, scope) : undefined, visibleBeforeWindow(actor, now)));
  if (!a) throw new NotFoundError('This audit was not found.');
  const items = a.status === 'SCHEDULED' && !isMd(actor) ? null : await auditItems(db, auditId);
  return { ...a, items };
}

async function auditItems(db: DbOrTx, auditId: string): Promise<AuditItemRow[]> {
  const rows = await db
    .select({
      id: lockerAuditItems.id, lotId: lockerAuditItems.lotId, lotNo: goldLots.lotNo, locationName: custodyLocations.name, result: lockerAuditItems.result,
      differenceMg: custodyEvents.differenceMg, countersignedBy: lockerAuditItems.countersignedBy,
    })
    .from(lockerAuditItems)
    .innerJoin(goldLots, eq(goldLots.id, lockerAuditItems.lotId))
    .innerJoin(custodyLocations, eq(custodyLocations.id, lockerAuditItems.locationId))
    .leftJoin(custodyEvents, eq(custodyEvents.id, lockerAuditItems.eventId))
    .where(eq(lockerAuditItems.auditId, auditId))
    .orderBy(asc(custodyLocations.name), asc(goldLots.lotNo));
  return rows.map(({ countersignedBy, ...r }) => ({ ...r, differenceMg: r.differenceMg ?? null, countersigned: countersignedBy !== null }));
}

/** custody.audit.view — the audits of the branches the actor sees, newest first. */
export async function listAudits(db: DbOrTx, actor: Actor): Promise<AuditRow[]> {
  assertCanSeeAudits(actor);
  const scope = auditScope(actor);
  return db.select(AUDIT_COLUMNS).from(lockerAudits)
    .where(and(scope ? eq(lockerAudits.branchId, scope) : undefined, visibleBeforeWindow(actor, new Date())))
    .orderBy(desc(lockerAudits.createdAt), desc(lockerAudits.ref))
    .limit(500);
}

// ---------------------------------------------------------------- the audit run

/** Locks the audit (FOR UPDATE) within the actor's reach for `perm`; NotFound otherwise. */
async function lockAudit(tx: Tx, actor: Actor, auditId: string, perm: 'custody.audit.run' | 'custody.audit.countersign' | 'custody.audit.schedule') {
  const [a] = await tx.select().from(lockerAudits).where(eq(lockerAudits.id, auditId)).for('update');
  if (!a || !can(actor, perm, { branchId: a.branchId })) throw new NotFoundError('This audit was not found.');
  return a;
}

const FINISHED = new Set(['COMPLETED', 'CANCELLED']);

/** custody.audit.run — the Locker person starts it in its window, on their own device; the lot list is revealed. */
export async function startAudit(db: DbOrTx, actor: Actor, input: unknown): Promise<AuditDetail> {
  const i = parseInput(startAuditInputSchema, input);
  assertCan(actor, 'custody.audit.run');
  const deviceId = requireDevice(actor);
  await db.transaction(async (tx) => {
    const a = await lockAudit(tx, actor, i.auditId, 'custody.audit.run');
    if (a.status === 'CANCELLED') throw new ValidationError('This audit was cancelled by an MD.');
    if (a.status !== 'SCHEDULED') {
      if (a.startedBy === actor.staffId) return;
      throw new ConflictError('Someone else has already started this audit.');
    }
    if (a.windowFrom.getTime() > Date.now()) throw new NotFoundError('This audit was not found.');
    const startedAt = new Date();
    await tx.update(lockerAudits).set({ status: 'IN_PROGRESS', startedBy: actor.staffId, startedAt, startedDeviceId: deviceId, version: a.version + 1 })
      .where(eq(lockerAudits.id, a.id));
    await completeActionItemsByDedupeKey(tx, dueKey(a.id), actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.audit_started', entityType: 'locker_audit', entityId: a.id,
      after: { ref: a.ref, sampleSize: a.sampleSize }, ip: actor.ip,
    });
  });
  return getAudit(db, actor, i.auditId);
}

/** The started audit and its unrecorded item (both locked) for the auditor; refusals in plain words. */
async function lockItemForAuditor(tx: Tx, actor: Actor, auditItemId: string) {
  const [item] = await tx.select({ auditId: lockerAuditItems.auditId }).from(lockerAuditItems).where(eq(lockerAuditItems.id, auditItemId));
  if (!item) throw new NotFoundError('This lot is not part of the audit.');
  const a = await lockAudit(tx, actor, item.auditId, 'custody.audit.run');
  const [it] = await tx.select().from(lockerAuditItems).where(eq(lockerAuditItems.id, auditItemId)).for('update');
  // A second tap waits on the audit lock, then finds the lot recorded by the first.
  if (it!.result !== null) throw new ConflictError('This lot has already been recorded in this audit.');
  if (a.status !== 'IN_PROGRESS') {
    throw new ValidationError(a.status === 'SCHEDULED' ? 'Start the audit first.' : 'This audit is no longer taking weighings.');
  }
  if (a.startedBy !== actor.staffId) throw new ForbiddenError('Only the person who started this audit records its lots.');
  if (a.startedDeviceId !== actor.deviceId) throw new ValidationError('Record the lots on the phone you started the audit on.');
  return { audit: a, item: it! };
}

/** After an item is recorded: the last one moves the audit to AWAITING_COUNTERSIGN and tells the second person. */
async function afterItemRecorded(tx: Tx, a: typeof lockerAudits.$inferSelect): Promise<boolean> {
  const [open] = await tx.select({ id: lockerAuditItems.id }).from(lockerAuditItems)
    .where(and(eq(lockerAuditItems.auditId, a.id), isNull(lockerAuditItems.result))).limit(1);
  if (open) return false;
  await tx.update(lockerAudits).set({ status: 'AWAITING_COUNTERSIGN', version: a.version + 1 }).where(eq(lockerAudits.id, a.id));
  const roles = (a.sampleRule as AuditSampleSnapshot).setting.secondPersonRoles;
  for (const role of roles) {
    await createActionItem(tx, {
      kind: 'custody.auditToCountersign', assigneeRole: role, branchId: a.branchId, entityType: 'locker_audit', entityId: a.id,
      href: `/custody/audits/${a.id}`, params: { ref: a.ref }, dedupeKey: countersignKey(a.id, role),
    });
  }
  return true;
}

/** Whether the lot's record puts it at a counter / locker of `branchId` (an audit weighs only gold that is here). */
async function isInBranch(tx: Tx, lot: LockedLot, branchId: string): Promise<boolean> {
  if (!lot.locationId || (lot.location !== 'LOCKER' && lot.location !== 'COUNTER')) return false;
  const [loc] = await tx.select({ branchId: custodyLocations.branchId }).from(custodyLocations).where(eq(custodyLocations.id, lot.locationId));
  return loc?.branchId === branchId;
}

const movedMessage = (lotNo: string) =>
  `Lot ${lotNo} has moved since the audit was planned (its record shows it outside this branch's counters and lockers): record it as moved.`;

/**
 * Where the auditor weighs the lot: its counter / locker **of the audit's branch**, holder unchanged (an audit weigh never
 * moves the lot). A lot that has since gone to a runner, another branch or anywhere else is never weighed here: it is
 * recorded MOVED (decision 1 Dec).
 */
async function auditPlace(tx: Tx, lotId: string, auditBranchId: string) {
  const lot = await lockLot(tx, lotId);
  if (!(await isInBranch(tx, lot, auditBranchId))) throw new ValidationError(movedMessage(lot.lotNo));
  const place: CustodyParty = { kind: 'LOCATION', locationId: lot.locationId, staffId: lot.holderStaffId };
  return { lot, place };
}

/** custody.audit.run — AUDIT_WEIGH through the kernel (no move); a mismatch freezes the lot (AUDIT_MISMATCH). */
export async function weighAuditLot(db: DbOrTx, actor: Actor, input: unknown): Promise<RecordedCustodyEvent> {
  const i = parseInput(weighAuditLotInputSchema, input);
  assertCan(actor, 'custody.audit.run');
  requireDevice(actor);
  return db.transaction(async (tx) => {
    const { audit: a, item } = await lockItemForAuditor(tx, actor, i.auditItemId);
    if (!i.photoKeys.every((k) => isCustodyPhotoKey(item.lotId, item.id, k))) throw new ValidationError('Take the photos again from this screen.');
    const { place } = await auditPlace(tx, item.lotId, a.branchId);
    const r = await recordCustodyEventInTx(tx, actor, {
      lotId: item.lotId, kind: 'AUDIT_WEIGH', from: place, to: place, weighedGrossMg: i.weighedGrossGrams, photoKeys: i.photoKeys,
      photoMismatchNote: i.photoMismatch ? i.photoMismatchNote : null, auditItemId: item.id, geo: { status: 'NOT_REQUIRED' },
    });
    const match = r.withinTolerance && !i.photoMismatch;
    await tx.update(lockerAuditItems).set({ result: match ? 'MATCH' : 'MISMATCH', eventId: r.eventId, recordedBy: actor.staffId, recordedAt: new Date() })
      .where(eq(lockerAuditItems.id, item.id));
    const finished = await afterItemRecorded(tx, a);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.audit_lot_weighed', entityType: 'locker_audit', entityId: a.id,
      after: { ref: a.ref, auditItemId: item.id, lotId: item.lotId, eventId: r.eventId, differenceMg: r.differenceMg, result: match ? 'MATCH' : 'MISMATCH', freezeId: r.freezeId, allRecorded: finished },
      ip: actor.ip,
    });
    return r;
  });
}

/**
 * custody.audit.run — a sampled lot not found: AUDIT_MISSING freeze and the OH + MD items at once. A lot that is already
 * frozen keeps its open freeze (one open freeze per lot); the finding is still recorded and the OH and the MDs are told
 * through their own items for this audit item, and the result says alreadyFrozen (freezeId = the freeze holding the lot).
 */
export async function markAuditLotMissing(db: DbOrTx, actor: Actor, input: unknown): Promise<{ freezeId: string; alreadyFrozen: boolean }> {
  const i = parseInput(markAuditLotMissingInputSchema, input);
  assertCan(actor, 'custody.audit.run');
  requireDevice(actor);
  return db.transaction(async (tx) => {
    const { audit: a, item } = await lockItemForAuditor(tx, actor, i.auditItemId);
    const lot = await lockLot(tx, item.lotId);
    // "Not found" is for a lot whose record says it is here; one recorded elsewhere is MOVED.
    if (!(await isInBranch(tx, lot, a.branchId))) throw new ValidationError(movedMessage(lot.lotNo));
    await tx.update(lockerAuditItems).set({ result: 'MISSING', note: i.note, recordedBy: actor.staffId, recordedAt: new Date() })
      .where(eq(lockerAuditItems.id, item.id));
    // The kernel's freeze raises custody.lotFrozen for the branch OH and every MD at once (the MD item) and writes its audit row.
    const f = await freezeLotInTx(tx, actor, { lotId: item.lotId, cause: 'AUDIT_MISSING', auditItemId: item.id, note: i.note });
    if (f.alreadyFrozen) {
      // The kernel wrote nothing (the lot's open freeze stays): tell the OH and the MDs that the frozen lot is now missing.
      const alert = {
        kind: 'custody.lotFrozen', entityType: 'gold_lot', entityId: item.lotId, href: `/custody/audits/${a.id}`, params: { lotNo: lot.lotNo },
      };
      await createActionItem(tx, { ...alert, assigneeRole: 'OH', branchId: a.branchId, dedupeKey: missingKey(item.id, 'OH') });
      await createActionItem(tx, { ...alert, assigneeRole: 'MD', dedupeKey: missingKey(item.id, 'MD') });
    }
    const finished = await afterItemRecorded(tx, a);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.audit_lot_missing', entityType: 'locker_audit', entityId: a.id,
      after: { ref: a.ref, auditItemId: item.id, lotId: item.lotId, freezeId: f.freezeId, alreadyFrozen: f.alreadyFrozen, allRecorded: finished }, ip: actor.ip,
    });
    return { freezeId: f.freezeId, alreadyFrozen: f.alreadyFrozen };
  });
}

const markAuditLotMovedInputSchema = z.object({ auditItemId: z.uuid('Choose the lot') });

/**
 * custody.audit.run — a sampled lot that has moved since the audit was planned (decision 1 Dec): its record puts it
 * outside the audit branch's counters and lockers (a runner, another branch, in transit…). Recorded MOVED with the custody
 * event that put it where it now is (ids only); no freeze; custody.auditLotMoved to the branch OH to check it (one per
 * item). Counts as recorded for completing the audit. A lot whose record says it is here is weighed or marked not found.
 */
export async function markAuditLotMoved(db: DbOrTx, actor: Actor, input: unknown): Promise<{ movedEventId: string }> {
  const i = parseInput(markAuditLotMovedInputSchema, input);
  assertCan(actor, 'custody.audit.run');
  requireDevice(actor);
  return db.transaction(async (tx) => {
    const { audit: a, item } = await lockItemForAuditor(tx, actor, i.auditItemId);
    const lot = await lockLot(tx, item.lotId);
    if (await isInBranch(tx, lot, a.branchId)) {
      throw new ValidationError(`Lot ${lot.lotNo} is in this branch by its record: weigh it, or mark it not found if it is not there.`);
    }
    const [ev] = await tx.select({ id: custodyEvents.id, toKind: custodyEvents.toKind, toLocationId: custodyEvents.toLocationId, toStaffId: custodyEvents.toStaffId })
      .from(custodyEvents).where(and(eq(custodyEvents.lotId, lot.id), eq(custodyEvents.seq, lot.lastEventSeq)));
    await tx.update(lockerAuditItems).set({ result: 'MOVED', movedEventId: ev!.id, recordedBy: actor.staffId, recordedAt: new Date() })
      .where(eq(lockerAuditItems.id, item.id));
    await createActionItem(tx, {
      kind: 'custody.auditLotMoved', assigneeRole: 'OH', branchId: a.branchId, entityType: 'gold_lot', entityId: lot.id, href: `/custody/audits/${a.id}`,
      params: { lotNo: lot.lotNo, ref: a.ref }, dedupeKey: movedKey(item.id),
    });
    const finished = await afterItemRecorded(tx, a);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.audit_lot_moved', entityType: 'locker_audit', entityId: a.id,
      after: {
        ref: a.ref, auditItemId: item.id, lotId: lot.id, movedEventId: ev!.id, toKind: ev!.toKind, toLocationId: ev!.toLocationId, toStaffId: ev!.toStaffId,
        allRecorded: finished,
      },
      ip: actor.ip,
    });
    return { movedEventId: ev!.id };
  });
}

/** A MOVED item for the report: where the custody record put the lot (the event named on the item). */
export interface AuditMovedLot {
  itemId: string;
  lotNo: string;
  /** Where it was sampled. */
  sampledAt: string;
  toKind: CustodyParty['kind'];
  /** The counter / locker it is at, with its branch code (LOCATION). */
  toLocationName: string | null;
  toBranchCode: string | null;
  /** The person holding it (STAFF), or the holder at the location. */
  toStaffName: string | null;
  /**
   * When the named event was recorded. It is the lot's last custody event when MOVED was recorded, which may be a later
   * weigh (another branch's audit, a verification weigh) rather than the move itself — so it is shown as the last custody
   * event, not as the date of the move.
   */
  lastEventAt: Date;
}

/** The audit's MOVED lots (visibility as getAudit: none while its list is hidden). */
export async function auditMovedLots(db: DbOrTx, actor: Actor, auditId: string): Promise<AuditMovedLot[]> {
  const a = await getAudit(db, actor, auditId);
  if (!a.items) return [];
  const sampledLoc = alias(custodyLocations, 'sampled_loc');
  const rows = await db.select({
    itemId: lockerAuditItems.id, lotNo: goldLots.lotNo, sampledAt: sampledLoc.name, toKind: custodyEvents.toKind, toLocationName: custodyLocations.name,
    toBranchCode: branches.code, toStaffName: staff.name, lastEventAt: custodyEvents.createdAt,
  })
    .from(lockerAuditItems)
    .innerJoin(goldLots, eq(goldLots.id, lockerAuditItems.lotId))
    .innerJoin(sampledLoc, eq(sampledLoc.id, lockerAuditItems.locationId))
    .innerJoin(custodyEvents, eq(custodyEvents.id, lockerAuditItems.movedEventId))
    .leftJoin(custodyLocations, eq(custodyLocations.id, custodyEvents.toLocationId))
    .leftJoin(branches, eq(branches.id, custodyLocations.branchId))
    .leftJoin(staff, eq(staff.id, custodyEvents.toStaffId))
    .where(and(eq(lockerAuditItems.auditId, auditId), eq(lockerAuditItems.result, 'MOVED')))
    .orderBy(asc(goldLots.lotNo));
  return rows;
}

/** custody.audit.countersign — a second person (custody.audit.secondPersonRoles), on their own device, not the auditor. */
export async function countersignAudit(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  const i = parseInput(countersignAuditInputSchema, input);
  assertCan(actor, 'custody.audit.countersign');
  const deviceId = requireDevice(actor);
  await db.transaction(async (tx) => {
    const a = await lockAudit(tx, actor, i.auditId, 'custody.audit.countersign');
    const roles = (a.sampleRule as AuditSampleSnapshot).setting.secondPersonRoles as readonly Role[];
    if (!actor.roles.some((r) => roles.includes(r))) {
      throw new ForbiddenError(`The MD has chosen who countersigns audits: ${roles.map((r) => (r === 'OH' ? 'an OH' : 'Compliance')).join(' or ')}.`);
    }
    if (a.startedBy === actor.staffId) throw new TwoPersonViolation('run an audit and countersign it');
    if (a.startedDeviceId === deviceId) throw new ValidationError('Countersign on your own phone, not the phone the audit was run on.');
    if (a.status === 'IN_PROGRESS' || a.status === 'SCHEDULED') throw new ValidationError('Every sampled lot must be weighed, marked missing or recorded as moved before the audit is countersigned.');
    if (a.status !== 'AWAITING_COUNTERSIGN' || a.secondPersonId) {
      if (a.secondPersonId === actor.staffId) return;
      throw new ConflictError('This audit has already been countersigned or closed.');
    }
    const at = new Date();
    await tx.update(lockerAuditItems).set({ countersignedBy: actor.staffId, countersignedAt: at }).where(eq(lockerAuditItems.auditId, a.id));
    await tx.update(lockerAudits).set({ secondPersonId: actor.staffId, secondPersonDeviceId: deviceId, countersignedAt: at, version: a.version + 1 })
      .where(eq(lockerAudits.id, a.id));
    for (const role of roles) await completeActionItemsByDedupeKey(tx, countersignKey(a.id, role), actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.audit_countersigned', entityType: 'locker_audit', entityId: a.id, after: { ref: a.ref }, ip: actor.ip,
    });
  });
}

/** Completes the audit: the seed revealed (the DB checks its hash), report items, custody.auditReport. */
export async function completeAudit(db: DbOrTx, actor: Actor, input: unknown): Promise<AuditDetail> {
  const i = parseInput(completeAuditInputSchema, input);
  if (!can(actor, 'custody.audit.countersign') && !can(actor, 'custody.audit.schedule')) throw new ForbiddenError();
  await db.transaction(async (tx) => {
    const [a] = await tx.select().from(lockerAudits).where(eq(lockerAudits.id, i.auditId)).for('update');
    if (!a || !(can(actor, 'custody.audit.countersign', { branchId: a.branchId }) || can(actor, 'custody.audit.schedule', { branchId: a.branchId }))) {
      throw new NotFoundError('This audit was not found.');
    }
    if (a.status === 'COMPLETED') return;
    if (a.status !== 'AWAITING_COUNTERSIGN' || !a.secondPersonId) throw new ValidationError('The second person must countersign the audit before it is completed.');
    const seed = auditSeedFor(a.id);
    await tx.update(lockerAudits).set({ status: 'COMPLETED', completedAt: new Date(), seed, version: a.version + 1 }).where(eq(lockerAudits.id, a.id));
    await completeActionItemsByDedupeKey(tx, overdueKey(a.id));
    await createActionItem(tx, {
      kind: 'custody.auditReport', assigneeRole: 'MD', entityType: 'locker_audit', entityId: a.id, href: `/custody/audits/${a.id}`,
      params: { ref: a.ref }, dedupeKey: reportKey(a.id),
    });
    const results = await tx.select({ result: lockerAuditItems.result, n: sql<number>`count(*)::int` }).from(lockerAuditItems)
      .where(eq(lockerAuditItems.auditId, a.id)).groupBy(lockerAuditItems.result);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.audit_completed', entityType: 'locker_audit', entityId: a.id,
      after: { ref: a.ref, seed, results: Object.fromEntries(results.map((r) => [r.result ?? 'NONE', Number(r.n)])) }, ip: actor.ip,
    });
  });
  return getAudit(db, actor, i.auditId);
}

/** custody.audit.schedule — the MD cancels with a reason (the seed is revealed). */
export async function cancelAudit(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  const i = parseInput(cancelAuditInputSchema, input);
  assertCan(actor, 'custody.audit.schedule');
  await db.transaction(async (tx) => {
    const a = await lockAudit(tx, actor, i.auditId, 'custody.audit.schedule');
    if (FINISHED.has(a.status)) throw new ValidationError('This audit is already closed.');
    const seed = auditSeedFor(a.id);
    await tx.update(lockerAudits).set({
      status: 'CANCELLED', cancelledBy: actor.staffId, cancelledAt: new Date(), cancelReason: i.reason, seed, version: a.version + 1,
    }).where(eq(lockerAudits.id, a.id));
    await completeActionItemsByDedupeKey(tx, dueKey(a.id), actor.staffId);
    await completeActionItemsByDedupeKey(tx, overdueKey(a.id), actor.staffId);
    for (const role of ['OH', 'COMPLIANCE'] as const) await completeActionItemsByDedupeKey(tx, countersignKey(a.id, role), actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.audit_cancelled', entityType: 'locker_audit', entityId: a.id,
      after: { ref: a.ref, seed }, reason: i.reason, ip: actor.ip,
    });
  });
}

// ---------------------------------------------------------------- the watch's alerts (audit-watch.ts calls these)

/**
 * Runs `raise` only while the audit still has one of `statuses`, holding the audit row FOR SHARE: a start / complete /
 * cancel that commits meanwhile (it locks the row FOR UPDATE and closes the item) either finishes first — and the alert is
 * not raised — or waits until the alert exists, then closes it. No alert is left open for good.
 */
async function whileStatus<T>(db: DbOrTx, auditId: string, statuses: readonly string[], raise: (tx: Tx) => Promise<T>): Promise<T | null> {
  return db.transaction(async (tx) => {
    const [a] = await tx.select({ status: lockerAudits.status }).from(lockerAudits).where(eq(lockerAudits.id, auditId)).for('share');
    return a && statuses.includes(a.status) ? raise(tx) : null;
  });
}

/** custody.auditDue to the branch's Locker staff once the start window opens (one per audit). */
export async function raiseDueAudits(db: DbOrTx, now: Date): Promise<number> {
  const due = await db.select({ id: lockerAudits.id, ref: lockerAudits.ref, branchId: lockerAudits.branchId, dueAt: lockerAudits.dueAt })
    .from(lockerAudits).where(and(eq(lockerAudits.status, 'SCHEDULED'), sql`${lockerAudits.windowFrom} <= ${now}`));
  let raised = 0;
  for (const a of due) {
    const r = await whileStatus(db, a.id, ['SCHEDULED'], (tx) => createActionItem(tx, {
      kind: 'custody.auditDue', assigneeRole: 'LOCKER', branchId: a.branchId, entityType: 'locker_audit', entityId: a.id,
      href: `/custody/audits/${a.id}`, params: { ref: a.ref }, dedupeKey: dueKey(a.id), dueAt: a.dueAt,
    }));
    if (r) raised++;
  }
  return raised;
}

/** custody.auditOverdue to the branch's OH once an unfinished audit passes its due time (one per audit). */
export async function raiseOverdueAudits(db: DbOrTx, now: Date): Promise<number> {
  const late = await db.select({ id: lockerAudits.id, ref: lockerAudits.ref, branchId: lockerAudits.branchId })
    .from(lockerAudits)
    .where(and(inArray(lockerAudits.status, ['SCHEDULED', 'IN_PROGRESS', 'AWAITING_COUNTERSIGN']), sql`${lockerAudits.dueAt} <= ${now}`));
  let raised = 0;
  for (const a of late) {
    const r = await whileStatus(db, a.id, ['SCHEDULED', 'IN_PROGRESS', 'AWAITING_COUNTERSIGN'], (tx) => createActionItem(tx, {
      kind: 'custody.auditOverdue', assigneeRole: 'OH', branchId: a.branchId, entityType: 'locker_audit', entityId: a.id,
      href: `/custody/audits/${a.id}`, params: { ref: a.ref }, dedupeKey: overdueKey(a.id),
    }));
    if (r) raised++;
  }
  return raised;
}

// The run sheet and the .xlsx report (track B's own file; re-exported here so the package index carries them).
export {
  DEFAULT_AUDIT_REPORT_LABELS, auditActions, auditPopulation, auditReportSheets, auditRunSheet, exportAuditReport, istDayLabel, movedPlaceText,
  type AuditActions, type AuditPopulation, type AuditPopulationLot, type AuditReportLabels, type AuditRunLot, type AuditRunSheet,
} from './b-audit-report';
