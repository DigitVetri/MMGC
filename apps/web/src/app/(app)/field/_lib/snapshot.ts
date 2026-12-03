// Owner: Stage 4 track C. The runner's field work as the phone keeps it (plain JSON: rendered by /field, stored in
// IndexedDB for use without a signal). Lot numbers, weights, hand-over references, counter / locker / branch names and
// the giver's name — never customer data. Pure (server page and client both use it).
import type { FieldWork } from '@mmgc/custody';
import type { RunnerCollection } from '@mmgc/takeovers';
import { parseGramsStrict, type RunnerLocationSetting } from '@mmgc/domain';
import type { QueuedAction } from '@/lib/offline/db';

export interface FieldSnapshot {
  staffId: string;
  /** Server time it was read (ISO). */
  takenAt: string;
  carried: {
    lotId: string;
    lotNo: string;
    referenceGrossMg: number;
    referenceNetMg: number;
    frozen: boolean;
    since: string;
    pendingHandoverRef: string | null;
  }[];
  toReceive: {
    handoverId: string;
    ref: string;
    lotId: string;
    lotNo: string;
    /** LOCATION: receivable offline. STAFF: another person — needs a signal (Q9 (a)). */
    fromKind: string;
    fromLocationName: string | null;
    fromBranchName: string | null;
    fromStaffName: string;
    referenceGrossMg: number;
    referenceNetMg: number;
    startedAt: string;
  }[];
  lockers: { id: string; code: string; name: string; branchName: string }[];
  rules: { runnerLocation: RunnerLocationSetting | null; weightToleranceMg: number; toleranceSet: boolean };
  /** Stage 5: gold to collect from another lender (lender, town, phone, expected weight — no customer data). */
  collections?: RunnerCollection[];
}

export function toSnapshot(w: FieldWork, collections: RunnerCollection[] = []): FieldSnapshot {
  return {
    collections,
    staffId: w.staffId,
    takenAt: w.serverTime.toISOString(),
    carried: w.carried.map((c) => ({
      lotId: c.lotId, lotNo: c.lotNo, referenceGrossMg: c.referenceGrossMg, referenceNetMg: c.referenceNetMg, frozen: c.frozen,
      since: c.since.toISOString(), pendingHandoverRef: c.pendingHandoverRef,
    })),
    toReceive: w.toReceive.map((h) => ({
      handoverId: h.handoverId, ref: h.ref, lotId: h.lotId, lotNo: h.lotNo, fromKind: h.fromKind, fromLocationName: h.fromLocationName,
      fromBranchName: h.fromBranchName, fromStaffName: h.fromStaffName, referenceGrossMg: h.referenceGrossMg, referenceNetMg: h.referenceNetMg,
      startedAt: h.startedAt.toISOString(),
    })),
    lockers: w.lockers.map((l) => ({ id: l.id, code: l.code, name: l.name, branchName: l.branchName })),
    rules: w.rules,
  };
}

/** A lot as the phone shows it in "Gold I carry": the server's, or one received on the phone and not yet sent. */
export interface CarriedView {
  lotId: string;
  lotNo: string;
  referenceGrossMg: number;
  referenceNetMg: number;
  frozen: boolean;
  since: string | null;
  pendingHandoverRef: string | null;
  /** Received on this phone, waiting to be sent. */
  receiptQueued: boolean;
  /** A delivery of it started on this phone, waiting to be sent. */
  deliveryQueued: boolean;
}

/**
 * What the screen shows once the queued steps are taken into account (they have not reached the server yet): a queued
 * receipt moves its lot from "To receive" to "Gold I carry"; a queued delivery marks the lot as on its way.
 */
export function withQueue(s: FieldSnapshot, queued: Pick<QueuedAction, 'kind' | 'payload'>[]): { carried: CarriedView[]; toReceive: FieldSnapshot['toReceive'] } {
  const received = new Set(queued.filter((a) => a.kind === 'RECEIVE_HANDOVER').map((a) => String(a.payload.handoverId)));
  const delivering = new Set(queued.filter((a) => a.kind === 'START_HANDOVER').map((a) => String(a.payload.lotId)));
  const carried: CarriedView[] = s.carried.map((c) => ({ ...c, receiptQueued: false, deliveryQueued: delivering.has(c.lotId) }));
  for (const h of s.toReceive) {
    if (!received.has(h.handoverId) || carried.some((c) => c.lotId === h.lotId)) continue;
    carried.push({
      lotId: h.lotId, lotNo: h.lotNo, referenceGrossMg: h.referenceGrossMg, referenceNetMg: h.referenceNetMg, frozen: false, since: null,
      pendingHandoverRef: null, receiptQueued: true, deliveryQueued: delivering.has(h.lotId),
    });
  }
  return { carried, toReceive: s.toReceive.filter((h) => !received.has(h.handoverId)) };
}

const IST_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});
/** "2 Dec 2026, 15:04" (IST) — the app's date style (never ISO). */
export const istTime = (iso: string | Date): string => IST_TIME.format(typeof iso === 'string' ? new Date(iso) : iso);

/** Signed difference (mg) of a typed gross weight from the reference gross, or null while it is not a valid weight. */
export function weighedDifference(typed: string, referenceGrossMg: number): number | null {
  try {
    const mg = parseGramsStrict(typed);
    return mg > 0 ? mg - referenceGrossMg : null;
  } catch {
    return null;
  }
}
