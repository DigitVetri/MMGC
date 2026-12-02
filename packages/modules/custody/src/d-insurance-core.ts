// Owner: Stage 4 track D. The pure part of the insurance check (PDF §9.4): which coverages exist on a day and what
// each holds. A coverage is what one comparison is about:
// - LOCATION:<id> / LOCATIONS:<id>,<id>… — the exact set of counters / lockers active LOCATIONS policies name (policies
//   naming the same set add their cover up), plus every counter / locker that holds gold and no active policy names
//   (no policy);
// - TRANSIT — gold held by people on the move, all branches (an all-branch IN_TRANSIT policy);
//   TRANSIT:BRANCH:<id> — one branch's gold in transit (a branch IN_TRANSIT policy, or no policy when gold is on the road
//   there and no transit policy covers it).
// Status per coverage comes from @mmgc/domain insuranceStatus (held > cover alerts; held = cover is OK).
import type { InsuranceScope } from '@mmgc/domain';

export interface CheckPolicy {
  id: string;
  policyNo: string;
  coverPaise: bigint;
  scope: InsuranceScope;
  branchId: string | null;
  locationIds: string[] | null;
  validFrom: string;
  validTo: string;
}

/** A held lot as the check reads it: where it is and its value under the MD's valuation basis (null + why when none). */
export interface CheckLot {
  lotId: string;
  branchId: string;
  location: string;
  locationId: string | null;
  referenceNetMg: number;
  heldValuePaise: bigint | null;
  /** Why it has no value (NO_APPROVED_RATE, REFERENCE_CORRECTED, NO_BOOKING_RATE, NO_OPEN_LOAN, BALANCE_UNREADABLE). */
  unvaluedReason: string | null;
}

/** What a coverage is about, in parts the screen translates (m1); `label` is the English fallback (item params, stored rows). */
export type CoverageLabelParts =
  | { kind: 'TRANSIT_ALL' }
  | { kind: 'TRANSIT_BRANCH'; branch: string | null }
  /** The counters / lockers by name; null for one that no longer exists. */
  | { kind: 'LOCATIONS'; names: (string | null)[] };

export interface Coverage {
  key: string;
  scope: InsuranceScope;
  label: string;
  labelParts: CoverageLabelParts;
  /** The policies active on the day (validFrom ≤ day ≤ validTo) for exactly this coverage. */
  policies: CheckPolicy[];
  coverPaise: bigint | null;
  /** When the cover runs out: the earliest active policy end, following renewals already saved; null with no policy. */
  coveredUntil: string | null;
  /** Active policies whose own end is not followed by a saved renewal (candidates for "expiring"). */
  notRenewed: CheckPolicy[];
  lotIds: string[];
  heldNetMg: number;
  /** Σ value of every lot; null when any lot has no value. */
  heldValuePaise: bigint | null;
  /** Σ value of the lots that have one — exact, and a lower bound of the held value when some lots have none (I2). */
  valuedPaise: bigint;
  /** How many lots have no value (by reason in `unvalued`). */
  unvaluedLots: number;
  unvalued: Record<string, number>;
}

export interface CoverageInput {
  day: string;
  /** Every ACTIVE policy (any dates: future ones count as renewals). */
  policies: readonly CheckPolicy[];
  lots: readonly CheckLot[];
  locationLabels: ReadonlyMap<string, string>;
  branchNames: ReadonlyMap<string, string>;
}

const nextDay = (iso: string) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + 1)).toISOString().slice(0, 10);

/** The coverage key of a policy (from its scope and what it names). */
export function policyCoverageKey(p: Pick<CheckPolicy, 'scope' | 'branchId' | 'locationIds'>): string {
  if (p.scope === 'IN_TRANSIT') return p.branchId ? `TRANSIT:BRANCH:${p.branchId}` : 'TRANSIT';
  const ids = [...(p.locationIds ?? [])].sort();
  return ids.length === 1 ? `LOCATION:${ids[0]}` : `LOCATIONS:${ids.join(',')}`;
}

/**
 * How far the cover of `p` runs, following saved renewals of the same coverage: policies that have not started yet
 * (validFrom after the day — never another active layer) and start by the day after the cover ends.
 */
function coveredUntilOf(p: CheckPolicy, sameKey: readonly CheckPolicy[], day: string): { until: string; renewed: boolean } {
  let until = p.validTo;
  let renewed = false;
  for (let guard = 0; guard < 100; guard++) {
    const next = sameKey.filter((q) => q.validFrom > day && q.validFrom <= nextDay(until) && q.validTo > until).sort((a, b) => (a.validTo < b.validTo ? 1 : -1))[0];
    if (!next) break;
    until = next.validTo;
    renewed = true;
  }
  return { until, renewed };
}

/** Whether a policy is in force on the day (validFrom ≤ day ≤ validTo). */
export const inForceOn = (p: Pick<CheckPolicy, 'validFrom' | 'validTo'>, day: string): boolean => p.validFrom <= day && day <= p.validTo;

/** Whether an all-branch IN_TRANSIT policy is in force on the day (then every branch's gold on the road is one coverage). */
export const allBranchTransitInForce = (policies: readonly CheckPolicy[], day: string): boolean =>
  policies.some((p) => policyCoverageKey(p) === 'TRANSIT' && inForceOn(p, day));

export function buildCoverages(i: CoverageInput): Coverage[] {
  const byKey = new Map<string, CheckPolicy[]>();
  for (const p of i.policies) {
    const k = policyCoverageKey(p);
    byKey.set(k, [...(byKey.get(k) ?? []), p]);
  }
  const active = (k: string) => (byKey.get(k) ?? []).filter((p) => inForceOn(p, i.day));
  const keys = new Set([...byKey.keys()].filter((k) => active(k).length > 0));
  // Counters / lockers holding gold that no active LOCATIONS policy names: a coverage with no policy.
  const covered = new Set([...keys].filter((k) => k.startsWith('LOCATION')).flatMap((k) => k.slice(k.indexOf(':') + 1).split(',')));
  for (const l of i.lots) if (l.locationId && (l.location === 'COUNTER' || l.location === 'LOCKER') && !covered.has(l.locationId)) keys.add(`LOCATION:${l.locationId}`);
  // Gold on the road with no all-branch transit policy: each branch without its own transit policy has none.
  if (!keys.has('TRANSIT')) for (const l of i.lots) if (l.location === 'STAFF') keys.add(`TRANSIT:BRANCH:${l.branchId}`);

  const lotsOf = (key: string): CheckLot[] => {
    if (key === 'TRANSIT') return i.lots.filter((l) => l.location === 'STAFF');
    if (key.startsWith('TRANSIT:BRANCH:')) return i.lots.filter((l) => l.location === 'STAFF' && l.branchId === key.slice(15));
    const ids = new Set(key.slice(key.indexOf(':') + 1).split(','));
    return i.lots.filter((l) => l.locationId !== null && ids.has(l.locationId) && (l.location === 'COUNTER' || l.location === 'LOCKER'));
  };
  const partsOf = (key: string): CoverageLabelParts => {
    if (key === 'TRANSIT') return { kind: 'TRANSIT_ALL' };
    if (key.startsWith('TRANSIT:BRANCH:')) return { kind: 'TRANSIT_BRANCH', branch: i.branchNames.get(key.slice(15)) ?? null };
    return { kind: 'LOCATIONS', names: key.slice(key.indexOf(':') + 1).split(',').map((id) => i.locationLabels.get(id) ?? null) };
  };
  // English, only where the contract's item messages take a ready phrase ({coverage}) and for stored rows; screens use the parts.
  const labelOf = (key: string): string => {
    const p = partsOf(key);
    if (p.kind === 'TRANSIT_ALL') return 'Gold in transit (all branches)';
    if (p.kind === 'TRANSIT_BRANCH') return `Gold in transit · ${p.branch ?? 'branch'}`;
    return p.names.map((n) => n ?? 'a removed locker').join(' + ');
  };
  const order = (k: string) => (k.startsWith('LOCATION') ? 0 : 1);
  return [...keys].sort((a, b) => order(a) - order(b) || labelOf(a).localeCompare(labelOf(b)) || a.localeCompare(b)).map((key) => {
    const policies = active(key);
    const same = byKey.get(key) ?? [];
    const runs = policies.map((p) => ({ p, ...coveredUntilOf(p, same, i.day) }));
    const lots = lotsOf(key);
    const unvalued: Record<string, number> = {};
    let valuedPaise = 0n;
    let unvaluedLots = 0;
    let heldNetMg = 0;
    for (const l of lots) {
      heldNetMg += l.referenceNetMg;
      if (l.heldValuePaise === null) {
        unvaluedLots += 1;
        const why = l.unvaluedReason ?? 'UNKNOWN';
        unvalued[why] = (unvalued[why] ?? 0) + 1;
      } else valuedPaise += l.heldValuePaise;
    }
    if (!Number.isSafeInteger(heldNetMg)) throw new RangeError('The total weight is too large to add up exactly');
    return {
      key, scope: key.startsWith('TRANSIT') ? 'IN_TRANSIT' : 'LOCATIONS', label: labelOf(key), labelParts: partsOf(key), policies,
      coverPaise: policies.length ? policies.reduce((a, p) => a + p.coverPaise, 0n) : null,
      coveredUntil: runs.length ? runs.map((r) => r.until).sort()[0]! : null,
      notRenewed: runs.filter((r) => !r.renewed).map((r) => r.p),
      lotIds: lots.map((l) => l.lotId), heldNetMg, heldValuePaise: unvaluedLots === 0 ? valuedPaise : null, valuedPaise, unvaluedLots, unvalued,
    } satisfies Coverage;
  });
}
