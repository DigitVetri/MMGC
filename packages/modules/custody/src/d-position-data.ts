// Owner: Stage 4 track D. Reads for the gold position and the insurance check: the lots held (not released), their
// open loan, the kernel's purity lines, the approved rates of one day, the counters / lockers in scope. Only ids, lot
// numbers, loan sub-heads and staff names leave here — never customer data.
import {
  and, asc, branches, concerns, count, custodyLocations, customers, eq, goldLots, goldRates, inArray, isNull, loans, lte, max, ne, staff, sql,
  type DbOrTx,
} from '@mmgc/db';
import { approvedGoldRatesOn } from '@mmgc/lending';
import { getSetting } from '@mmgc/platform';
import { lotPurityBreakdowns } from './core';
import type { PositionLotData, PositionRates } from './d-position-core';
import type { PurityLine } from './types';

/** A held lot with its open loan (the insurance check values it by the booking rate or the loan's principal). */
export type HeldLot = Omit<PositionLotData, 'lines'> & { loanId: string | null; appraisalId: string | null };

/**
 * Whose gold a branch holds (final review I1): the lots at its counters and lockers (whichever branch booked them), plus
 * its own lots not at a counter or locker (on the road with a person, at an institution). Each lot is in exactly one
 * branch, so the branch positions add up to the all-branch one, and every counter / locker row is the branch's own.
 */
const heldInBranch = (branchId: string) => sql`CASE WHEN ${goldLots.location} IN ('COUNTER', 'LOCKER')
  THEN EXISTS (SELECT 1 FROM custody_locations cl WHERE cl.id = ${goldLots.locationId} AND cl.branch_id = ${branchId})
  ELSE ${goldLots.branchId} = ${branchId} END`;

/**
 * Every lot still held (status ≠ RELEASED) in one branch (heldInBranch) or all (null), with its open loan's concern and
 * sub-head.
 * `onlyInTransit`: only the lots held by a person on the move (location STAFF) — the pickup check runs under C's locks
 * and compares only the gold on the road, so it never reads the counters and lockers (review I4).
 */
export async function loadHeldLots(db: DbOrTx, branchId: string | null, opts: { onlyInTransit?: boolean } = {}): Promise<HeldLot[]> {
  const rows = await db
    .select({
      lotId: goldLots.id, lotNo: goldLots.lotNo, branchId: goldLots.branchId, location: goldLots.location, locationId: goldLots.locationId,
      holderStaffId: goldLots.holderStaffId, holderName: staff.name, status: goldLots.status, frozen: goldLots.frozen, ownerKind: goldLots.ownerKind,
      concernId: loans.concernId, loanSubHead: loans.subHead, referenceNetMg: goldLots.referenceNetMg, loanId: loans.id,
      appraisalId: loans.appraisalId,
    })
    .from(goldLots)
    // One open loan per lot at most (loans_one_open_per_lot).
    .leftJoin(loans, and(eq(loans.goldLotId, goldLots.id), ne(loans.status, 'CLOSED')))
    .leftJoin(staff, eq(staff.id, goldLots.holderStaffId))
    .where(and(
      ne(goldLots.status, 'RELEASED'), branchId ? heldInBranch(branchId) : undefined, opts.onlyInTransit ? eq(goldLots.location, 'STAFF') : undefined,
    ))
    .orderBy(asc(goldLots.lotNo));
  return rows.map((r) => ({ ...r, holderName: r.location === 'STAFF' ? r.holderName : null }));
}

/** The kernel's purity lines for each lot (the only source of purity), in bulk (lotPurityBreakdowns — integration E, I4b). */
export async function purityLinesOf(db: DbOrTx, lotIds: readonly string[]): Promise<Map<string, PurityLine[]>> {
  return lotPurityBreakdowns(db, lotIds);
}

/** Lots with their purity lines. */
export async function withLines<T extends Omit<PositionLotData, 'lines'>>(db: DbOrTx, lots: readonly T[]): Promise<(T & { lines: PurityLine[] })[]> {
  const lines = await purityLinesOf(db, lots.map((l) => l.lotId));
  return lots.map((l) => ({ ...l, lines: lines.get(l.lotId) ?? [] }));
}

/**
 * The approved rates of the latest day on or before `asOf` that has any approved rate (approvedGoldRatesOn for that
 * day). One day only, so valueGold never mixes dates; a purity without a rate that day is left unvalued.
 */
export async function latestApprovedRates(db: DbOrTx, asOf: string): Promise<PositionRates> {
  const [r] = await db.select({ day: max(goldRates.rateDate) }).from(goldRates)
    .where(and(eq(goldRates.status, 'APPROVED'), lte(goldRates.rateDate, asOf)));
  const day = r?.day ?? null;
  if (!day) return { rateDate: null, rates: [] };
  return { rateDate: day, rates: await approvedGoldRatesOn(db, day) };
}

export interface ScopeLocation {
  id: string;
  branchId: string;
  kind: 'COUNTER' | 'LOCKER' | 'INSTITUTION';
  code: string;
  name: string;
  branchName: string;
  active: boolean;
  label: string;
}

/** The counters and lockers in scope (active ones, and any that holds a lot), counter first, then by code. */
export async function scopeLocations(db: DbOrTx, branchId: string | null, holding: readonly string[] = []): Promise<ScopeLocation[]> {
  const rows = await db
    .select({
      id: custodyLocations.id, branchId: custodyLocations.branchId, kind: custodyLocations.kind, code: custodyLocations.code,
      name: custodyLocations.name, branchName: branches.name, active: custodyLocations.active,
    })
    .from(custodyLocations)
    .innerJoin(branches, eq(branches.id, custodyLocations.branchId))
    .where(and(branchId ? eq(custodyLocations.branchId, branchId) : undefined, ne(custodyLocations.kind, 'INSTITUTION')))
    .orderBy(asc(branches.name), sql`CASE WHEN ${custodyLocations.kind} = 'COUNTER' THEN 0 ELSE 1 END`, asc(custodyLocations.code));
  const many = new Set(rows.map((r) => r.branchId)).size > 1;
  const held = new Set(holding);
  return rows
    .filter((r) => r.active || held.has(r.id))
    .map((r) => ({ ...r, label: `${r.name} (${r.code})${many ? ` · ${r.branchName}` : ''}` }));
}

/** Concern labels ("Name (CODE)") by id. */
export async function concernLabels(db: DbOrTx, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select({ id: concerns.id, code: concerns.code, name: concerns.name }).from(concerns).where(inArray(concerns.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, `${r.name} (${r.code})`]));
}

/** The purity label from setting gold.purities ("916 · 22K"), else the ppt. */
export async function purityLabeller(db: DbOrTx): Promise<(ppt: number) => string> {
  const purities = await getSetting(db, 'gold.purities');
  return (ppt) => purities.find((p) => p.ppt === ppt)?.label ?? String(ppt);
}

/**
 * Q14: imported gold loans still open without a gold lot (until an opening lot is registered, the position covers the
 * gold booked in MMGC-360 only — shown as its own line, never a silent zero). Branch through the customer.
 */
export async function countImportedLoansWithoutLot(db: DbOrTx, branchId: string | null): Promise<number> {
  const [r] = await db.select({ n: count() }).from(loans).innerJoin(customers, eq(customers.id, loans.customerId))
    .where(and(
      eq(loans.source, 'IMPORT'), eq(loans.type, 'GOLD'), ne(loans.status, 'CLOSED'), isNull(loans.goldLotId),
      branchId ? eq(customers.branchId, branchId) : undefined,
    ));
  return r?.n ?? 0;
}
