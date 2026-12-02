// Owner: Stage 4 track D. The pure core of the gold position (PDF §9.5, spec §2.5): one lot list → totals by location,
// concern, purity and status, plus frozen — and the drill-down filter that picks the lots behind any one number, so the
// lots behind a number always add up to it (property-tested in d-position-core.test.ts).
//
// Weights are the lots' reference net (the custody figure). Purity comes only from the kernel's lotPurityBreakdown (the
// lines passed in). Value = valueGold of those lines at ONE approved rate date (the latest on or before asOf): a lot has
// a value only when every purity in it has a rate that day and its lines add up to its reference net (a reference
// corrected after a freeze cannot be split by purity — that difference is its own "not split by purity" row and is never
// valued). A group with any lot that has no value has no value (null): a value is never invented or understated. Each
// group also keeps the value of its valued lots and how many have none, so the screen can say "at least ₹X · N lots not
// valued" instead of only a dash (review I2) — an exact lower bound, never presented as the total.
import { valueGold, type ApprovedGoldRate, type GoldLotLocation, type GoldLotOwnerKind, type GoldLotStatus } from '@mmgc/domain';
import type { GoldPosition, PositionTotalsRow, PurityLine } from './types';

/** The business statuses the position lists (PDF §9.5: under loan, pledged out, for sale). */
export const POSITION_STATUSES = ['UNDER_LOAN', 'PLEDGED_OUT', 'FOR_SALE'] as const satisfies readonly GoldLotStatus[];

/** One lot as the position reads it (gold_lots + its open loan + the kernel's purity lines). No customer data. */
export interface PositionLotData {
  lotId: string;
  lotNo: string;
  branchId: string;
  location: GoldLotLocation;
  locationId: string | null;
  holderStaffId: string | null;
  /** The holder's name (staff, not personal data of a customer) — shown for gold in transit. */
  holderName: string | null;
  status: GoldLotStatus;
  frozen: boolean;
  ownerKind: GoldLotOwnerKind;
  /** The concern of the lot's open loan (null: no open loan, or a STOCK / PLEDGE lot). */
  concernId: string | null;
  loanSubHead: string | null;
  referenceNetMg: number;
  /** lotPurityBreakdown (kernel): the only source of purity. */
  lines: PurityLine[];
}

/** The approved rates of one day (the latest approved date on or before asOf); rateDate null when there is none. */
export interface PositionRates {
  rateDate: string | null;
  rates: readonly ApprovedGoldRate[];
}

export interface LotValuation {
  /** The whole lot's value; null when any part cannot be valued. */
  valuePaise: bigint | null;
  /** Per purity: the value of that line (null: no rate for it that day). */
  lineValues: Map<number, bigint | null>;
  /** Reference net − Σ line net: the part not split by purity (0 normally). */
  unsplitMg: number;
}

export type ValuedLot = PositionLotData & { valued: LotValuation };

/** A totals row with its valued part: Σ value of the lots (or purity lines) that have one, and how many have none. */
export interface PositionTotalsRowDetail extends PositionTotalsRow {
  /** Exact; equals valuePaise when unvaluedCount is 0, otherwise a lower bound of the row's value. */
  valuedPaise: bigint;
  unvaluedCount: number;
}

/** The contract's GoldPosition whose rows also carry their valued part (D's screens read this; contract callers see GoldPosition). */
export interface GoldPositionDetail extends GoldPosition {
  total: PositionTotalsRowDetail;
  byLocation: PositionTotalsRowDetail[];
  inTransit: PositionTotalsRowDetail;
  institutions: PositionTotalsRowDetail;
  byConcern: PositionTotalsRowDetail[];
  byPurity: PositionTotalsRowDetail[];
  byStatus: PositionTotalsRowDetail[];
  frozen: PositionTotalsRowDetail;
}

const addSafe = (a: number, b: number) => {
  const s = a + b;
  if (!Number.isSafeInteger(s)) throw new RangeError('The total weight is too large to add up exactly');
  return s;
};

/** Values one lot (valueGold, rounding half-up per purity) at the given day's approved rates. */
export function valueLot(lot: PositionLotData, rates: PositionRates): LotValuation {
  const byPurity = new Map(rates.rates.map((r) => [r.purity, r]));
  const lineValues = new Map<number, bigint | null>();
  const priced = lot.lines.filter((l) => byPurity.has(l.purityPpt) && l.netMg > 0);
  if (priced.length > 0) {
    const v = valueGold(priced.map((l) => ({ purityPpt: l.purityPpt, netMg: l.netMg })), priced.map((l) => byPurity.get(l.purityPpt)!));
    for (const p of v.byPurity) lineValues.set(p.purityPpt, p.valuePaise);
  }
  for (const l of lot.lines) if (!lineValues.has(l.purityPpt)) lineValues.set(l.purityPpt, l.netMg === 0 ? 0n : null);
  const linesNet = lot.lines.reduce((a, l) => addSafe(a, l.netMg), 0);
  const unsplitMg = lot.referenceNetMg - linesNet;
  const all = [...lineValues.values()];
  const valuePaise = unsplitMg !== 0 || lot.lines.length === 0 || all.some((v) => v === null)
    ? null
    : all.reduce<bigint>((a, v) => a + v!, 0n);
  return { valuePaise, lineValues, unsplitMg };
}

// ---------------------------------------------------------------- keys

/** The place key of a lot: LOCATION:<id> (counter / locker), TRANSIT (a person holds it), INSTITUTION, OTHER:<location>. */
export function placeKeyOf(l: Pick<PositionLotData, 'location' | 'locationId'>): string {
  if ((l.location === 'COUNTER' || l.location === 'LOCKER') && l.locationId) return `LOCATION:${l.locationId}`;
  if (l.location === 'STAFF') return 'TRANSIT';
  if (l.location === 'INSTITUTION') return 'INSTITUTION';
  return `OTHER:${l.location}`;
}

/** CONCERN:<id> through the open loan; OWNER:STOCK / OWNER:PLEDGE; NO_OPEN_LOAN for a loan lot whose loan is not open. */
export function concernKeyOf(l: Pick<PositionLotData, 'ownerKind' | 'concernId'>): string {
  if (l.ownerKind === 'STOCK') return 'OWNER:STOCK';
  if (l.ownerKind === 'PLEDGE') return 'OWNER:PLEDGE';
  return l.concernId ? `CONCERN:${l.concernId}` : 'NO_OPEN_LOAN';
}

export const UNSPLIT_PURITY_KEY = 'PURITY:UNSPLIT';
export const purityKey = (ppt: number) => `PURITY:${ppt}`;

/** English fallbacks for the fixed rows (the screen translates them by key; data rows carry their own label). */
export const FIXED_LABELS: Record<string, string> = {
  TOTAL: 'All gold held', TRANSIT: 'In transit (held by a person)', INSTITUTION: 'Banks and NBFCs (none yet — Stage 7)',
  'OTHER:CUSTOMER': 'With the customer (not released)', FROZEN: 'Frozen', 'OWNER:STOCK': 'MMGC stock', 'OWNER:PLEDGE': 'Pledged gold',
  NO_OPEN_LOAN: 'No open loan', [UNSPLIT_PURITY_KEY]: 'Not split by purity (reference corrected)',
  'STATUS:UNDER_LOAN': 'Under loan', 'STATUS:PLEDGED_OUT': 'Pledged out', 'STATUS:FOR_SALE': 'For sale', 'STATUS:IN_TRANSIT': 'In transit',
  'STATUS:RELEASED': 'Released',
};

// ---------------------------------------------------------------- drill-down

/** One number of the position, as a filter. Several fields together = all must hold. */
export interface PositionFilter {
  place?: string | null;
  status?: GoldLotStatus | null;
  concernKey?: string | null;
  purityKey?: string | null;
  frozen?: boolean | null;
}

/** Whether a lot is behind the number the filter names. */
export function positionLotMatches(l: ValuedLot, f: PositionFilter): boolean {
  if (f.place && placeKeyOf(l) !== f.place) return false;
  if (f.status && l.status !== f.status) return false;
  if (f.concernKey && concernKeyOf(l) !== f.concernKey) return false;
  if (f.frozen === true && !l.frozen) return false;
  if (f.frozen === false && l.frozen) return false;
  if (f.purityKey) {
    if (f.purityKey === UNSPLIT_PURITY_KEY) return l.valued.unsplitMg !== 0;
    return l.lines.some((x) => purityKey(x.purityPpt) === f.purityKey);
  }
  return true;
}

/** The part of a lot inside that number: the whole lot, or for a purity number only that purity's line (or the unsplit part). */
export function lotShare(l: ValuedLot, f: PositionFilter): { netMg: number; valuePaise: bigint | null } {
  if (f.purityKey === UNSPLIT_PURITY_KEY) return { netMg: l.valued.unsplitMg, valuePaise: null };
  if (f.purityKey) {
    const line = l.lines.find((x) => purityKey(x.purityPpt) === f.purityKey);
    return line ? { netMg: line.netMg, valuePaise: l.valued.lineValues.get(line.purityPpt) ?? null } : { netMg: 0, valuePaise: 0n };
  }
  return { netMg: l.referenceNetMg, valuePaise: l.valued.valuePaise };
}

// ---------------------------------------------------------------- totals

interface Acc { count: number; netMg: number; valuedPaise: bigint; unvaluedCount: number }
const acc = (): Acc => ({ count: 0, netMg: 0, valuedPaise: 0n, unvaluedCount: 0 });
const addTo = (a: Acc, netMg: number, value: bigint | null) => {
  a.count += 1;
  a.netMg = addSafe(a.netMg, netMg);
  if (value === null) a.unvaluedCount += 1;
  else a.valuedPaise += value;
};
const row = (key: string, label: string, a: Acc): PositionTotalsRowDetail => ({
  key, label, count: a.count, netMg: a.netMg, valuePaise: a.unvaluedCount === 0 ? a.valuedPaise : null, valuedPaise: a.valuedPaise, unvaluedCount: a.unvaluedCount,
});

export interface BuildPositionInput {
  asOf: string;
  rates: PositionRates;
  lots: readonly PositionLotData[];
  /** Every counter / locker in scope, in display order (listed even when empty). */
  locations: readonly { id: string; label: string }[];
  concernLabels: ReadonlyMap<string, string>;
  purityLabel: (ppt: number) => string;
  importedLoansWithoutLot: number;
}

/** The position from one lot list. Σ of any grouping = the total (net mg; count except purity; value when valued). */
export function buildGoldPosition(i: BuildPositionInput): GoldPositionDetail {
  const total = acc();
  const frozen = acc();
  const inTransit = acc();
  const institutions = acc();
  const places = new Map<string, Acc>(i.locations.map((l) => [`LOCATION:${l.id}`, acc()]));
  const other = new Map<string, Acc>();
  const concerns = new Map<string, Acc>();
  const purities = new Map<number, Acc>();
  const unsplit = acc();
  const statuses = new Map<string, Acc>(POSITION_STATUSES.map((s) => [s, acc()]));
  const get = <K>(m: Map<K, Acc>, k: K) => {
    if (!m.has(k)) m.set(k, acc());
    return m.get(k)!;
  };
  for (const lot of i.lots) {
    const v = valueLot(lot, i.rates);
    addTo(total, lot.referenceNetMg, v.valuePaise);
    if (lot.frozen) addTo(frozen, lot.referenceNetMg, v.valuePaise);
    const pk = placeKeyOf(lot);
    const placeAcc = pk === 'TRANSIT' ? inTransit : pk === 'INSTITUTION' ? institutions : places.get(pk) ?? get(other, pk);
    addTo(placeAcc, lot.referenceNetMg, v.valuePaise);
    addTo(get(concerns, concernKeyOf(lot)), lot.referenceNetMg, v.valuePaise);
    addTo(get(statuses, lot.status), lot.referenceNetMg, v.valuePaise);
    for (const l of lot.lines) addTo(get(purities, l.purityPpt), l.netMg, v.lineValues.get(l.purityPpt) ?? null);
    if (v.unsplitMg !== 0) addTo(unsplit, v.unsplitMg, null);
  }
  const locationLabel = new Map(i.locations.map((l) => [`LOCATION:${l.id}`, l.label]));
  const label = (k: string) => FIXED_LABELS[k] ?? k;
  const concernOrder = (k: string) => (k.startsWith('CONCERN:') ? 0 : k === 'OWNER:STOCK' ? 1 : k === 'OWNER:PLEDGE' ? 2 : 3);
  const concernLabel = (k: string) => (k.startsWith('CONCERN:') ? i.concernLabels.get(k.slice(8)) ?? k.slice(8) : label(k));
  const byConcern = [...concerns.entries()]
    .sort(([a], [b]) => concernOrder(a) - concernOrder(b) || concernLabel(a).localeCompare(concernLabel(b)) || a.localeCompare(b))
    .map(([k, a]) => row(k, concernLabel(k), a));
  const byPurity = [...purities.entries()].sort(([a], [b]) => b - a).map(([ppt, a]) => row(purityKey(ppt), i.purityLabel(ppt), a));
  if (unsplit.count > 0) byPurity.push(row(UNSPLIT_PURITY_KEY, label(UNSPLIT_PURITY_KEY), unsplit));
  return {
    asOf: i.asOf,
    rateDate: i.rates.rateDate,
    total: row('TOTAL', label('TOTAL'), total),
    byLocation: [
      ...[...places.entries()].map(([k, a]) => row(k, locationLabel.get(k) ?? k, a)),
      ...[...other.entries()].map(([k, a]) => row(k, label(k), a)),
    ],
    inTransit: row('TRANSIT', label('TRANSIT'), inTransit),
    institutions: row('INSTITUTION', label('INSTITUTION'), institutions),
    byConcern,
    byPurity,
    byStatus: [...statuses.entries()].map(([s, a]) => row(`STATUS:${s}`, label(`STATUS:${s}`), a)),
    frozen: row('FROZEN', label('FROZEN'), frozen),
    importedLoansWithoutLot: i.importedLoansWithoutLot,
  };
}
