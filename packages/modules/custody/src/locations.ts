// Owner: Stage 4 track B (locations and lockers). Replace the bodies, keep the signatures.
//
// A branch's COUNTER exists from the moment the branch does (DB trigger; ensureCounterLocation in the kernel). Lockers
// are added, renamed and switched off here; a location holding a lot (or with a hand-over on its way to it) is never
// switched off — this service refuses with a plain message and the DB guard custody_locations_guard refuses anyway.
import {
  and, asc, count, custodyLocations, eq, goldLots, isForeignKeyViolation, isRaisedException, isUniqueViolation, sql, violatedConstraint,
  type DbOrTx,
} from '@mmgc/db';
import { createLocationInputSchema, renameLocationInputSchema, setLocationActiveInputSchema } from '@mmgc/domain';
import {
  NotFoundError, StaleEditError, ValidationError, assertCan, branchScope, can, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { assertNotRunnerOnly } from './b-common';
import type { LocationRow, LotAtLocation } from './types';

/** custody.locations.manage — a LOCKER of a branch (createLocationInputSchema); code unique per branch. Audited. */
export async function createLocation(db: DbOrTx, actor: Actor, input: unknown): Promise<{ locationId: string }> {
  const i = parseInput(createLocationInputSchema, input);
  assertCan(actor, 'custody.locations.manage', { branchId: i.branchId });
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.insert(custodyLocations)
        .values({ branchId: i.branchId, kind: 'LOCKER', code: i.code, name: i.name, createdBy: actor.staffId })
        .returning({ id: custodyLocations.id });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'custody.location_created', entityType: 'custody_location', entityId: row!.id,
        after: { branchId: i.branchId, kind: 'LOCKER', code: i.code, name: i.name }, ip: actor.ip,
      });
      return { locationId: row!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e) && violatedConstraint(e) === 'custody_locations_branch_code') {
      throw new ValidationError(`This branch already has a locker with the code ${i.code}. Choose another code.`, { code: 'Choose another code' });
    }
    if (isForeignKeyViolation(e)) throw new NotFoundError('This branch was not found.');
    throw e;
  }
}

/** Locks the location row (FOR UPDATE) and checks the actor manages its branch; NotFound outside their scope. */
async function lockManaged(db: DbOrTx, actor: Actor, locationId: string, expectedVersion: number) {
  const [loc] = await db.select().from(custodyLocations).where(eq(custodyLocations.id, locationId)).for('update');
  if (!loc || !can(actor, 'custody.locations.manage', { branchId: loc.branchId })) {
    assertCan(actor, 'custody.locations.manage');
    throw new NotFoundError('This counter or locker was not found.');
  }
  if (loc.version !== expectedVersion) throw new StaleEditError();
  return loc;
}

/** custody.locations.manage — renameLocationInputSchema (expectedVersion). Audited. */
export async function renameLocation(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  const i = parseInput(renameLocationInputSchema, input);
  assertCan(actor, 'custody.locations.manage');
  await db.transaction(async (tx) => {
    const loc = await lockManaged(tx, actor, i.locationId, i.expectedVersion);
    if (loc.name === i.name) return;
    await tx.update(custodyLocations).set({ name: i.name, version: loc.version + 1 }).where(eq(custodyLocations.id, loc.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.location_renamed', entityType: 'custody_location', entityId: loc.id,
      before: { name: loc.name }, after: { name: i.name }, ip: actor.ip,
    });
  });
}

/** custody.locations.manage — switch a locker off (only when empty; the DB refuses otherwise) or on. Audited. */
export async function setLocationActive(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  const i = parseInput(setLocationActiveInputSchema, input);
  assertCan(actor, 'custody.locations.manage');
  await db.transaction(async (tx) => {
    const loc = await lockManaged(tx, actor, i.locationId, i.expectedVersion);
    if (loc.active === i.active) return;
    if (!i.active) {
      if (loc.kind === 'COUNTER') throw new ValidationError('The branch counter is always in use: booked gold is placed there. It cannot be switched off.');
      const [held] = await tx.select({ n: count() }).from(goldLots).where(eq(goldLots.locationId, loc.id));
      if ((held?.n ?? 0) > 0) {
        throw new ValidationError(`Move every lot out of this locker first: it still holds ${held!.n} lot${held!.n === 1 ? '' : 's'}.`);
      }
    }
    // The DB guard also refuses while a hand-over to this locker is still waiting to be received.
    await tx.update(custodyLocations).set({ active: i.active, version: loc.version + 1 }).where(eq(custodyLocations.id, loc.id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'custody.location_active_changed', entityType: 'custody_location', entityId: loc.id,
      before: { active: loc.active }, after: { active: i.active }, ip: actor.ip,
    });
  }).catch((e: unknown) => {
    if (isRaisedException(e) && /finish hand-overs to it/.test(pgMessage(e))) {
      throw new ValidationError('Finish the hand-overs on their way to this locker (receive or cancel them) before switching it off.');
    }
    throw e;
  });
}

/** The Postgres message of a (drizzle-wrapped) error. */
function pgMessage(e: unknown): string {
  for (let cur: unknown = e, depth = 0; depth < 5 && typeof cur === 'object' && cur !== null; depth++) {
    if (typeof (cur as { code?: unknown }).code === 'string') return String((cur as { message?: unknown }).message ?? '');
    cur = (cur as { cause?: unknown }).cause;
  }
  return '';
}

/** custody.view — a branch's counter and lockers with their lot counts (branch-scoped). */
export async function listLocations(db: DbOrTx, actor: Actor, opts: { branchId?: string | null } = {}): Promise<LocationRow[]> {
  assertCan(actor, 'custody.view');
  assertNotRunnerOnly(actor, 'custody.view');
  const scope = branchScope(actor, 'custody.view');
  const branchId = scope ?? opts.branchId ?? null;
  if (scope && opts.branchId && opts.branchId !== scope) return [];
  // Qualified by hand: inside a one-table select drizzle renders columns unqualified, and a bare "id" would bind to gold_lots.
  const lotCount = sql<number>`(SELECT count(*)::int FROM gold_lots g WHERE g.location_id = "custody_locations"."id")`;
  const rows = await db
    .select({
      id: custodyLocations.id, branchId: custodyLocations.branchId, kind: custodyLocations.kind, code: custodyLocations.code,
      name: custodyLocations.name, active: custodyLocations.active, version: custodyLocations.version, lotCount,
    })
    .from(custodyLocations)
    .where(branchId ? eq(custodyLocations.branchId, branchId) : undefined)
    .orderBy(asc(custodyLocations.branchId), sql`CASE ${custodyLocations.kind} WHEN 'COUNTER' THEN 0 ELSE 1 END`, asc(custodyLocations.code));
  return rows.map((r) => ({ ...r, lotCount: Number(r.lotCount) }));
}

/**
 * custody.view — the lots at one counter / locker, by lot number: reference weights, frozen flag, status and the
 * accountable holder. The Stage 8 daily close reads it (count, Σ reference weights, frozen lots). Outside the actor's
 * branch → NotFound; a runner (who sees only the gold they carry) → Forbidden.
 */
export async function lotsAtLocation(db: DbOrTx, actor: Actor, locationId: string): Promise<LotAtLocation[]> {
  assertCan(actor, 'custody.view');
  assertNotRunnerOnly(actor, 'custody.view');
  const [loc] = await db.select({ branchId: custodyLocations.branchId }).from(custodyLocations).where(eq(custodyLocations.id, locationId));
  if (!loc || !can(actor, 'custody.view', { branchId: loc.branchId })) throw new NotFoundError('This counter or locker was not found.');
  return db
    .select({
      lotId: goldLots.id, lotNo: goldLots.lotNo, referenceGrossMg: goldLots.referenceGrossMg, referenceNetMg: goldLots.referenceNetMg,
      frozen: goldLots.frozen, status: goldLots.status, holderStaffId: goldLots.holderStaffId,
    })
    .from(goldLots)
    .where(and(eq(goldLots.locationId, locationId)))
    .orderBy(asc(goldLots.lotNo));
}
