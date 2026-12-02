// Owner: Stage 4 track C (transit). Replace the bodies, keep the signatures.
// "In transit" is a lot held by a person on the move (gold_lots.location = 'STAFF', plan §9 conflict 3) — not a status.
// The board (OH / MD) lists those lots with the runner, since when (the event that put the lot with them: server time, or the phone's time for an offline pickup —
// the person), the last checkpoint of this trip and the value from track D's positionLots (the one valuation).
import { custodyTransitPings, goldLots, inArray, sql, type DbOrTx, type Tx } from '@mmgc/db';
import { recordCheckpointInputSchema, todayIST, type TransitPingKind } from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, branchScope, can, errorSummary, isDeviceId, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { isRunnerOnly } from './c-common';

// Track C's helpers the web needs, exported through C's own files (index.ts is shared).
export { isRunnerOnly } from './c-common';
import { positionLots } from './position';
import type { InTransitRow, RecordedCheckpoint } from './types';

type CheckpointInput = ReturnType<typeof recordCheckpointInputSchema.parse>;

/** The session's server-made device id (never a request value), or "sign in again". */
export function checkpointDevice(actor: Actor): string {
  if (!isDeviceId(actor.deviceId)) {
    throw new ValidationError('Sign out and sign in again on this phone before recording gold custody (this sign-in has no device id).');
  }
  return actor.deviceId;
}

/** The named lots and which of them this person does not carry now (location STAFF, held by them). */
export async function lotsCarriedCheck(db: DbOrTx, actor: Actor, lotIds: readonly string[]) {
  const ids = [...new Set(lotIds)];
  const lots = await db.select({ id: goldLots.id, lotNo: goldLots.lotNo, branchId: goldLots.branchId, location: goldLots.location, holderStaffId: goldLots.holderStaffId })
    .from(goldLots).where(inArray(goldLots.id, ids));
  if (lots.length !== ids.length) throw new NotFoundError('A gold lot was not found.');
  const notHeld = lots.filter((l) => !(l.location === 'STAFF' && l.holderStaffId === actor.staffId));
  return { lots: lots.sort((a, b) => (a.id < b.id ? -1 : 1)), notHeld: notHeld.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

/**
 * The checkpoint itself, in the caller's transaction (sync passes the offline action it came from). The runner must carry
 * every named lot now; a checkpoint always tries for a location (NOT_REQUIRED is refused; DENIED / UNAVAILABLE are kept
 * with the reason — a checkpoint without a fix still says when). Audit row last.
 */
export async function recordCheckpointInTx(
  tx: Tx, actor: Actor, i: CheckpointInput, offline: { offlineActionId: string; deviceRecordedAt: Date } | null,
): Promise<RecordedCheckpoint> {
  const deviceId = checkpointDevice(actor);
  if (i.geo.status === 'NOT_REQUIRED') throw new ValidationError('A checkpoint records where you are. Allow location for this app and try again.');
  const { lots, notHeld } = await lotsCarriedCheck(tx, actor, i.lotIds);
  if (notHeld.length) throw new ConflictError(`You do not carry lot ${notHeld.map((l) => l.lotNo).join(', ')}.`);
  const geo = i.geo;
  const deviceRecordedAt = offline?.deviceRecordedAt ?? (i.deviceRecordedAt ? new Date(i.deviceRecordedAt) : null);
  const [p] = await tx.insert(custodyTransitPings).values({
    staffId: actor.staffId, deviceId, lotIds: lots.map((l) => l.id), kind: i.kind, geoStatus: geo.status,
    geoLat: geo.status === 'OK' ? geo.lat : null, geoLng: geo.status === 'OK' ? geo.lng : null, geoAccuracyM: geo.status === 'OK' ? geo.accuracyM : null,
    geoReason: geo.status === 'DENIED' || geo.status === 'UNAVAILABLE' ? geo.reason : null,
    deviceRecordedAt, offline: offline !== null, offlineActionId: offline?.offlineActionId ?? null,
  }).returning({ id: custodyTransitPings.id });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'custody.checkpoint', entityType: 'custody_transit_ping', entityId: p!.id,
    after: { kind: i.kind, lotNos: lots.map((l) => l.lotNo), geoStatus: geo.status, offline: offline !== null, offlineActionId: offline?.offlineActionId ?? null },
    ip: actor.ip,
  });
  return { pingId: p!.id };
}

/** custody.handover.give (runner) — DEPARTED / ARRIVED / PING for lots the runner holds (recordCheckpointInputSchema). */
export async function recordCheckpoint(db: DbOrTx, actor: Actor, input: unknown): Promise<RecordedCheckpoint> {
  const i = parseInput(recordCheckpointInputSchema, input);
  assertCan(actor, 'custody.handover.give');
  checkpointDevice(actor);
  return db.transaction((tx) => recordCheckpointInTx(tx, actor, i, null));
}

export type InTransitBoardRow = Omit<InTransitRow, 'valuePaise'> & { branchId: string; frozen: boolean };

/**
 * The board's rows without values (custody.view, branch-scoped; a field runner sees only what they carry), oldest trip
 * first. The last ping is this trip's (at or after "since"); an offline ping shows the phone's time, never later than
 * when the server received it.
 */
export async function inTransitRows(db: DbOrTx, actor: Actor): Promise<InTransitBoardRow[]> {
  assertCan(actor, 'custody.view');
  const scope = branchScope(actor, 'custody.view');
  const own = isRunnerOnly(actor) ? actor.staffId : null;
  const r = await db.execute(sql`
    SELECT g.id AS lot_id, g.lot_no, g.branch_id, g.frozen, g.reference_net_mg, g.holder_staff_id AS runner_id, s.name AS runner_name,
           CASE WHEN e.offline THEN least(e.device_recorded_at, e.created_at) ELSE e.created_at END AS since, -- offline pickup: the phone's time (C-m5)
           p.kind AS ping_kind, p.at AS ping_at
      FROM gold_lots g
      JOIN staff s ON s.id = g.holder_staff_id
      JOIN custody_events e ON e.lot_id = g.id AND e.seq = g.last_event_seq
      LEFT JOIN LATERAL (
        SELECT tp.kind::text AS kind, CASE WHEN tp.offline THEN least(tp.device_recorded_at, tp.created_at) ELSE tp.created_at END AS at
          FROM custody_transit_pings tp
         WHERE tp.staff_id = g.holder_staff_id AND g.id = ANY(tp.lot_ids) AND tp.created_at >= e.created_at
         ORDER BY tp.created_at DESC LIMIT 1
      ) p ON true
     WHERE g.location = 'STAFF'
       ${scope ? sql`AND g.branch_id = ${scope}` : sql``}
       ${own ? sql`AND g.holder_staff_id = ${own}` : sql``}
     ORDER BY e.created_at ASC, g.lot_no ASC
  `);
  type Row = {
    lot_id: string; lot_no: string; branch_id: string; frozen: boolean; reference_net_mg: number; runner_id: string; runner_name: string;
    since: Date | string; ping_kind: TransitPingKind | null; ping_at: Date | string | null;
  };
  return (r.rows as Row[]).map((x) => ({
    lotId: x.lot_id, lotNo: x.lot_no, branchId: x.branch_id, frozen: x.frozen, runnerId: x.runner_id, runnerName: x.runner_name,
    since: new Date(x.since), lastPing: x.ping_kind && x.ping_at ? { kind: x.ping_kind, at: new Date(x.ping_at) } : null,
    referenceNetMg: Number(x.reference_net_mg),
  }));
}

/**
 * Each lot's value from track D's positionLots (place TRANSIT, every page) — the one valuation (approved rate on or
 * before today, IST). Only for goldPosition.view holders: anyone else gets null (not their figure to see).
 */
export async function valueInTransit(db: DbOrTx, actor: Actor, now: Date = new Date()): Promise<Map<string, bigint | null>> {
  const out = new Map<string, bigint | null>();
  if (!can(actor, 'goldPosition.view')) return out;
  const asOf = todayIST(now);
  for (let page = 1; ; page++) {
    const r = await positionLots(db, actor, { asOf, place: 'TRANSIT', page });
    for (const row of r.rows) out.set(row.lotId, row.valuePaise);
    if (r.rows.length === 0 || out.size >= r.total || page * 50 >= r.total) break;
  }
  return out;
}

/** custody.view (OH board) — lots held by a person on the move: runner, since, last ping, value (D's positionLots). */
export async function listInTransit(db: DbOrTx, actor: Actor): Promise<InTransitRow[]> {
  const rows = await inTransitRows(db, actor);
  const values = rows.length ? await valueInTransit(db, actor) : new Map<string, bigint | null>();
  return rows.map(({ branchId: _b, frozen: _f, ...r }) => ({ ...r, valuePaise: values.get(r.lotId) ?? null }));
}

export interface InTransitBoard {
  rows: (InTransitBoardRow & { valuePaise: bigint | null })[];
  /** D's valuation could not be read: the board still shows the gold, its runner and its time (the figures that alert). */
  valuesUnavailable: boolean;
}

/**
 * The /custody/transit board: the rows always, the values when track D's valuation answers. A failure to value is shown
 * on the board ("values could not be loaded") and logged — it never hides gold on the road. listInTransit (the contract,
 * Stage 8's daily close input) stays strict and throws instead.
 */
export async function inTransitBoard(db: DbOrTx, actor: Actor, now: Date = new Date()): Promise<InTransitBoard> {
  const rows = await inTransitRows(db, actor);
  if (!rows.length) return { rows: [], valuesUnavailable: false };
  try {
    const values = await valueInTransit(db, actor, now);
    return { rows: rows.map((r) => ({ ...r, valuePaise: values.get(r.lotId) ?? null })), valuesUnavailable: false };
  } catch (e) {
    console.error('[custody] transit board: the values could not be read', { error: errorSummary(e) });
    return { rows: rows.map((r) => ({ ...r, valuePaise: null })), valuesUnavailable: true };
  }
}
