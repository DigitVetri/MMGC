// Owner: Stage 4 track C (worker job custody-transit-watch, */5 * * * * IST). Replace the body, keep the signature.
// Gold on the road (a lot held by a person, location STAFF) for MORE than custody.transitAlert.ohAfterMinutes → the
// lot's branch OH; more than mdAfterMinutes → the MDs (custody.transitOverdue, one open item per lot per level). The
// clock starts at the server time of the event that put the lot with the person (a new trip restarts it). Items close
// when the lot is delivered (no longer with a person) or a new trip is younger than that level's limit. Never reads
// sla.hours.goldInTransit (plan §9 conflict 4). While custody.transitAlert is unset: no alert (the board still shows
// the gold) and the MDs are asked to set it — as for every unset track C setting (custody.settingsMissing, closed when
// set). Each lot is raised on its own: one failing lot never stops the run. Writes no lot state; takes no row locks
// (createActionItem is idempotent per dedupe key, so two runs at once raise one item).
import { actionItems, and, eq, isNull, sql, type DbOrTx } from '@mmgc/db';
import type { TransitAlertSetting } from '@mmgc/domain';
import { completeActionItemsByDedupeKey, createActionItem, errorSummary } from '@mmgc/platform';
import { C_SETTING_KEYS, closeSettingsMissing, raiseSettingsMissing } from './c-common';
import { custodySettings } from './core';
import type { WatchResult } from './types';

const LEVELS = ['OH', 'MD'] as const;
type Level = (typeof LEVELS)[number];
const itemKey = (lotId: string, level: Level) => `custody.transitOverdue:${lotId}:${level}`;

/**
 * Whether gold on the road since `since` is past a level's limit at `now`: strictly MORE than the minutes (exactly at
 * the limit is not overdue). The one rule the watch and the board both use.
 */
export function isPastTransitLimit(since: Date, now: Date, rule: TransitAlertSetting, level: Level): boolean {
  return now.getTime() - since.getTime() > (level === 'OH' ? rule.ohAfterMinutes : rule.mdAfterMinutes) * 60_000;
}

/** The highest level a trip has passed (MD above OH), or null (within the limits, or no rule set). */
export function transitOverdueLevel(since: Date, now: Date, rule: TransitAlertSetting | null): Level | null {
  if (!rule) return null;
  return isPastTransitLimit(since, now, rule, 'MD') ? 'MD' : isPastTransitLimit(since, now, rule, 'OH') ? 'OH' : null;
}

/** Gold on the road > custody.transitAlert.ohAfterMinutes → OH; > mdAfterMinutes → MDs (custody.transitOverdue); closes on delivery. */
export async function runTransitWatch(db: DbOrTx, now: Date = new Date()): Promise<WatchResult> {
  const s = await custodySettings(db);
  let raised = 0;
  let closed = 0;
  const set = { 'custody.transitAlert': s.transitAlert, 'custody.runnerLocation': s.runnerLocation, 'custody.syncConflict': s.syncConflict };
  for (const key of C_SETTING_KEYS) {
    if (set[key] === null) raised += (await raiseSettingsMissing(db, key)) ? 1 : 0;
    else closed += await closeSettingsMissing(db, key);
  }

  const onRoad = await db.execute(sql`
    SELECT g.id AS lot_id, g.lot_no, g.branch_id,
           CASE WHEN e.offline THEN least(e.device_recorded_at, e.created_at) ELSE e.created_at END AS since -- offline pickup: the phone's time (C-m5)
      FROM gold_lots g JOIN custody_events e ON e.lot_id = g.id AND e.seq = g.last_event_seq
     WHERE g.location = 'STAFF'`);
  const lots = (onRoad.rows as { lot_id: string; lot_no: string; branch_id: string; since: Date | string }[])
    .map((r) => ({ lotId: r.lot_id, lotNo: r.lot_no, branchId: r.branch_id, since: new Date(r.since) }));
  const onRoadIds = new Set(lots.map((l) => l.lotId));

  // Close: delivered lots (no longer with a person).
  const open = await db.select({ dedupeKey: actionItems.dedupeKey, entityId: actionItems.entityId }).from(actionItems)
    .where(and(eq(actionItems.kind, 'custody.transitOverdue'), isNull(actionItems.doneAt)));
  for (const item of open) {
    if (item.dedupeKey && item.entityId && !onRoadIds.has(item.entityId)) closed += await completeActionItemsByDedupeKey(db, item.dedupeKey);
  }

  const rule = s.transitAlert;
  if (!rule) return { raised, closed, waitingForSettings: ['custody.transitAlert'] };
  for (const lot of lots) {
    try {
      for (const level of LEVELS) {
        if (isPastTransitLimit(lot.since, now, rule, level)) {
          const r = await createActionItem(db, {
            kind: 'custody.transitOverdue', entityType: 'gold_lot', entityId: lot.lotId, href: '/custody/transit', params: { lotNo: lot.lotNo },
            dedupeKey: itemKey(lot.lotId, level), ...(level === 'OH' ? { assigneeRole: 'OH' as const, branchId: lot.branchId } : { assigneeRole: 'MD' as const }),
          });
          if (r) raised += 1;
        } else {
          // A new trip younger than this level's limit: an item from the earlier trip no longer applies.
          closed += await completeActionItemsByDedupeKey(db, itemKey(lot.lotId, level));
        }
      }
    } catch (e) {
      console.error('[custody] transit watch: one lot failed', { lotId: lot.lotId, error: errorSummary(e) });
    }
  }
  return { raised, closed, waitingForSettings: [] };
}
