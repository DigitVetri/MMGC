// Owner: Stage 4 track D (gold position). Replace the bodies, keep the signatures.
// PDF §9.5 / §5.1: live totals of the gold held by location, concern, purity and status (plus frozen), each number
// opening the lots behind it. Held = every lot not RELEASED (in transit = held by a person). Valued at the approved rates
// of the latest day on or before asOf (shown with that date; "no approved rate" when none) — never an invented value.
import { z } from 'zod';
import type { DbOrTx } from '@mmgc/db';
import { goldPositionQuerySchema, positionLotsQuerySchema, todayIST } from '@mmgc/domain';
import { ForbiddenError, ValidationError, assertCan, branchScope, parseInput, type Actor } from '@mmgc/platform';
import {
  FIXED_LABELS, UNSPLIT_PURITY_KEY, buildGoldPosition, lotShare, placeKeyOf, positionLotMatches, purityKey, valueLot, type GoldPositionDetail,
  type PositionFilter, type PositionLotData, type PositionRates, type ValuedLot,
} from './d-position-core';
import {
  concernLabels, countImportedLoansWithoutLot, latestApprovedRates, loadHeldLots, purityLabeller, scopeLocations, withLines, type ScopeLocation,
} from './d-position-data';
import type { GoldPosition, PositionLotRow } from './types';

export const POSITION_PAGE_SIZE = 50;

/** goldPosition.view and the branch the actor may see: all-branch roles see every branch (or the one asked for). */
export function positionBranch(actor: Actor, branchId: string | null): string | null {
  assertCan(actor, 'goldPosition.view');
  const scope = branchScope(actor, 'goldPosition.view');
  if (branchId === null) return scope;
  if (scope !== null && scope !== branchId) throw new ForbiddenError();
  return branchId;
}

const checkAsOf = (asOf: string) => {
  if (asOf > todayIST()) throw new ValidationError('The gold position can be valued up to today.', { asOf: 'Choose today or an earlier day' });
};

/** Everything one position (or its export) is built from — one read, so the screen, the drill-down and the export agree. */
export interface PositionSnapshot {
  branchId: string | null;
  rates: PositionRates;
  lots: PositionLotData[];
  locations: ScopeLocation[];
  concernLabels: Map<string, string>;
  purityLabel: (ppt: number) => string;
  importedLoansWithoutLot: number;
}

export async function positionSnapshot(db: DbOrTx, branchId: string | null, asOf: string): Promise<PositionSnapshot> {
  const held = await loadHeldLots(db, branchId);
  // One query after another, never Promise.all: inside a transaction `db` is one connection (see custodySettings).
  const lots = await withLines(db, held);
  const rates = await latestApprovedRates(db, asOf);
  const locations = await scopeLocations(db, branchId, held.flatMap((l) => (l.locationId ? [l.locationId] : [])));
  const labels = await concernLabels(db, held.flatMap((l) => (l.concernId ? [l.concernId] : [])));
  const purityLabel = await purityLabeller(db);
  const imported = await countImportedLoansWithoutLot(db, branchId);
  return { branchId, rates, lots, locations, concernLabels: labels, purityLabel, importedLoansWithoutLot: imported };
}

export const positionFromSnapshot = (s: PositionSnapshot, asOf: string): GoldPositionDetail => buildGoldPosition({
  asOf, rates: s.rates, lots: s.lots, locations: s.locations.map((l) => ({ id: l.id, label: l.label })), concernLabels: s.concernLabels,
  purityLabel: s.purityLabel, importedLoansWithoutLot: s.importedLoansWithoutLot,
});

/**
 * goldPosition.view — totals by location / in transit / institutions / concern / purity (lotPurityBreakdown) / status,
 * plus frozen; value at the latest approved rate on or before asOf (approvedGoldRatesOn + valueGold); Σ by any grouping =
 * total (positionTotals). goldPositionQuerySchema.
 */
export async function goldPosition(db: DbOrTx, actor: Actor, query: unknown): Promise<GoldPosition> {
  return goldPositionDetail(db, actor, query);
}

/** goldPosition with each row's valued part (valuedPaise, unvaluedCount) — what D's screens show (review I2). */
export async function goldPositionDetail(db: DbOrTx, actor: Actor, query: unknown): Promise<GoldPositionDetail> {
  const q = parseInput(goldPositionQuerySchema, query);
  const branchId = positionBranch(actor, q.branchId);
  checkAsOf(q.asOf);
  return positionFromSnapshot(await positionSnapshot(db, branchId, q.asOf), q.asOf);
}

/**
 * The drill-down query: the contract's positionLotsQuerySchema plus the rows that have no concern id or purity
 * (STOCK / PLEDGE / no open loan; the part not split by purity), so every number of the position opens its lots.
 */
export const positionLotsFilterSchema = positionLotsQuerySchema.extend({
  concernGroup: z.enum(['STOCK', 'PLEDGE', 'NO_OPEN_LOAN']).nullable().default(null),
  purityUnsplit: z.boolean().nullable().default(null),
});
export type PositionLotsFilter = z.output<typeof positionLotsFilterSchema>;

export function filterOf(q: PositionLotsFilter): PositionFilter {
  const concernKey = q.concernId ? `CONCERN:${q.concernId}` : q.concernGroup ? (q.concernGroup === 'NO_OPEN_LOAN' ? 'NO_OPEN_LOAN' : `OWNER:${q.concernGroup}`) : null;
  return {
    place: q.place, status: q.status, frozen: q.frozen, concernKey,
    purityKey: q.purityUnsplit ? UNSPLIT_PURITY_KEY : q.purityPpt !== null ? purityKey(q.purityPpt) : null,
  };
}

/**
 * Where a lot is, for a list row: its counter / locker, "In transit — <person>", or the fixed label. English for the
 * contract's placeLabel; D's screen translates `place` (PositionLotRowDetail) instead (review m1).
 */
export function placeLabelOf(l: PositionLotData, locations: readonly ScopeLocation[]): string {
  const k = placeKeyOf(l);
  if (k.startsWith('LOCATION:')) return locations.find((x) => x.id === l.locationId)?.label ?? k;
  if (k === 'TRANSIT') return l.holderName ? `${FIXED_LABELS.TRANSIT} — ${l.holderName}` : FIXED_LABELS.TRANSIT!;
  return FIXED_LABELS[k] ?? k;
}

/** A drill-down row with where the lot is as a key (+ the holder's name in transit), for the screen to translate. */
export interface PositionLotRowDetail extends PositionLotRow {
  /** placeKeyOf the lot (LOCATION:<id>, TRANSIT, INSTITUTION, OTHER:<location>); holderName only in transit. */
  place: { key: string; holderName: string | null };
}

/** The lots behind one number (every lot when the filter is empty), by lot number; each row is the lot's share of it. */
export function lotsBehind(s: PositionSnapshot, f: PositionFilter): { lot: ValuedLot; row: PositionLotRowDetail }[] {
  return s.lots
    .map((l) => ({ ...l, valued: valueLot(l, s.rates) }))
    .filter((l) => positionLotMatches(l, f))
    .map((lot) => {
      const share = lotShare(lot, f);
      return {
        lot,
        row: {
          lotId: lot.lotId, lotNo: lot.lotNo, status: lot.status, frozen: lot.frozen, placeLabel: placeLabelOf(lot, s.locations),
          place: { key: placeKeyOf(lot), holderName: placeKeyOf(lot) === 'TRANSIT' ? lot.holderName : null },
          netMg: share.netMg, valuePaise: share.valuePaise, loanSubHead: lot.loanSubHead,
        },
      };
    });
}

/** goldPosition.view — the lots behind one number (positionLotsQuerySchema), 50 a page. */
export async function positionLots(db: DbOrTx, actor: Actor, query: unknown): Promise<{ rows: PositionLotRow[]; total: number }> {
  return positionLotsDetail(db, actor, query);
}

/** positionLots whose rows also say where each lot is as a key (the screen translates it). */
export async function positionLotsDetail(db: DbOrTx, actor: Actor, query: unknown): Promise<{ rows: PositionLotRowDetail[]; total: number }> {
  const q = parseInput(positionLotsFilterSchema, query);
  const branchId = positionBranch(actor, q.branchId);
  checkAsOf(q.asOf);
  const all = lotsBehind(await positionSnapshot(db, branchId, q.asOf), filterOf(q));
  const start = (q.page - 1) * POSITION_PAGE_SIZE;
  return { rows: all.slice(start, start + POSITION_PAGE_SIZE).map((x) => x.row), total: all.length };
}

// The core's keys, for the screen and the export route (exported through this track-owned entry; index.ts is shared).
export {
  FIXED_LABELS, POSITION_STATUSES, UNSPLIT_PURITY_KEY, placeKeyOf, type GoldPositionDetail, type PositionTotalsRowDetail,
} from './d-position-core';
