// Owner: Stage 4 track A (worker job custody-handover-watch, */5 * * * * IST). The cadence is operational; the
// thresholds are MD settings with no default (custody.handoverAlert, custody.counterToLocker): while one is unset that
// rule does not escalate and the MDs get custody.settingsMissing (closed once it is saved). Also raises the item for
// custody.unfreeze while unset (unfreezing is refused until then).
//
// Each hand-over / lot is handled in its own (sub)transaction with its row locked SKIP LOCKED — a row being received or
// moved right now is left for the next run, and one failing row never stops the run. Idempotent per level: every item
// is deduped (one open item per hand-over and level, per lot at the counter).
import { actionItems, and, custodyEvents, custodyHandovers, custodyLocations, eq, goldLots, isNull, sql, type DbOrTx } from '@mmgc/db';
import { todayIST, type CounterToLockerSetting } from '@mmgc/domain';
import { completeActionItemsByDedupeKey, createActionItem, errorSummary } from '@mmgc/platform';
import { A_SETTING_LABELS, closeSettingsMissing, raiseSettingsMissing, type ASettingKey } from './a-common';
import { custodySettings } from './core';
import type { WatchResult } from './types';

const MINUTE = 60_000;

/**
 * When gold that reached the counter at `arrivedAt` is overdue for the locker. WITHIN_MINUTES: arrival + minutes.
 * BY_TIME_OF_DAY: that time (IST) on the day it arrived — gold that arrives after it is overdue at once (the rule is
 * "in a locker before that time"; see the report's open question on late arrivals). Worked examples in the test.
 */
export function counterDueAt(arrivedAt: Date, rule: CounterToLockerSetting): Date {
  if (rule.mode === 'WITHIN_MINUTES') return new Date(arrivedAt.getTime() + rule.minutes * MINUTE);
  return new Date(`${todayIST(arrivedAt)}T${rule.time}:00+05:30`);
}

/**
 * Pending > custody.handoverAlert.receiverAfterMinutes → remind the receiver; > ohAfterMinutes → the OH
 * (custody.handoverOverdue); counter → locker overdue per custody.counterToLocker (custody.counterOverdue). Idempotent
 * per level (dedupe keys); unset settings → custody.settingsMissing for the MDs and no escalation. `now` for tests.
 */
export async function runHandoverWatch(db: DbOrTx, now?: Date): Promise<WatchResult> {
  const at = now ?? new Date();
  const s = await custodySettings(db);
  const result: WatchResult = { raised: 0, closed: 0, waitingForSettings: [] };
  const values: Record<ASettingKey, unknown> = {
    'custody.handoverAlert': s.handoverAlert, 'custody.counterToLocker': s.counterToLocker, 'custody.unfreeze': s.unfreeze,
    'custody.weightToleranceMg': s.toleranceSet ? s.weightToleranceMg : null,
  };
  for (const key of Object.keys(A_SETTING_LABELS) as ASettingKey[]) {
    if (values[key] === null) {
      if (await raiseSettingsMissing(db, key)) result.raised++;
      // The tolerance never makes anything wait: it reads 0 mg while unset (any difference freezes).
      if (key !== 'custody.weightToleranceMg') result.waitingForSettings.push(key);
    } else {
      result.closed += await closeSettingsMissing(db, key);
    }
  }
  const raise = async (fn: () => Promise<{ id: string } | null>) => { if (await fn()) result.raised++; };
  const safely = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      console.error('[custody-handover-watch] row skipped', { what, error: errorSummary(e) });
    }
  };

  // Unreceived hand-overs: remind the receiver, then tell the OH.
  const alert = s.handoverAlert;
  if (alert) {
    const due = new Date(at.getTime() - alert.receiverAfterMinutes * MINUTE);
    const pending = await db.select({ id: custodyHandovers.id }).from(custodyHandovers)
      .where(and(eq(custodyHandovers.status, 'PENDING_RECEIPT'), sql`${custodyHandovers.startedAt} < ${due}`));
    for (const { id } of pending) {
      await safely(`hand-over ${id}`, () => db.transaction(async (tx) => {
        const [h] = await tx.select({
          id: custodyHandovers.id, ref: custodyHandovers.ref, startedAt: custodyHandovers.startedAt, toStaffId: custodyHandovers.toStaffId, toRole: custodyHandovers.toRole,
          lotId: custodyHandovers.lotId, toBranch: custodyLocations.branchId, status: custodyHandovers.status,
        }).from(custodyHandovers).leftJoin(custodyLocations, eq(custodyLocations.id, custodyHandovers.toLocationId))
          .where(eq(custodyHandovers.id, id)).for('update', { of: custodyHandovers, skipLocked: true });
        if (!h || h.status !== 'PENDING_RECEIPT') return;
        const [lot] = await tx.select({ lotNo: goldLots.lotNo, branchId: goldLots.branchId }).from(goldLots).where(eq(goldLots.id, h.lotId));
        const ageMin = (at.getTime() - h.startedAt.getTime()) / MINUTE;
        const item = { kind: 'custody.handoverOverdue', entityType: 'custody_handover', entityId: h.id, href: `/custody/handovers/${h.id}`, params: { ref: h.ref, lotNo: lot!.lotNo } };
        if (ageMin > alert.receiverAfterMinutes) {
          await raise(() => createActionItem(tx, {
            ...item, ...(h.toStaffId ? { assigneeStaffId: h.toStaffId } : { assigneeRole: h.toRole!, branchId: h.toBranch }), dedupeKey: `custody.handoverOverdue:${h.id}:RECEIVER`,
          }));
        }
        if (ageMin > alert.ohAfterMinutes) {
          await raise(() => createActionItem(tx, { ...item, assigneeRole: 'OH', branchId: h.toBranch ?? lot!.branchId, dedupeKey: `custody.handoverOverdue:${h.id}:OH` }));
        }
      }));
    }
  }

  // Gold at the counter past the MD's rule → the branch OH. Frozen gold waits for its verification instead.
  const rule = s.counterToLocker;
  if (rule) {
    const atCounter = await db.select({ id: goldLots.id }).from(goldLots)
      .where(and(eq(goldLots.location, 'COUNTER'), eq(goldLots.frozen, false), sql`${goldLots.status} <> 'RELEASED'`));
    for (const { id } of atCounter) {
      await safely(`lot ${id}`, () => db.transaction(async (tx) => {
        const [lot] = await tx.select({
          id: goldLots.id, lotNo: goldLots.lotNo, location: goldLots.location, frozen: goldLots.frozen, seq: goldLots.lastEventSeq, branchId: custodyLocations.branchId,
        }).from(goldLots).innerJoin(custodyLocations, eq(custodyLocations.id, goldLots.locationId))
          .where(eq(goldLots.id, id)).for('update', { of: goldLots, skipLocked: true });
        if (!lot || lot.location !== 'COUNTER' || lot.frozen) return;
        const [arrival] = await tx.select({ at: custodyEvents.createdAt }).from(custodyEvents)
          .where(and(eq(custodyEvents.lotId, lot.id), eq(custodyEvents.seq, lot.seq)));
        if (!arrival || at <= counterDueAt(arrival.at, rule)) return;
        await raise(() => createActionItem(tx, {
          kind: 'custody.counterOverdue', assigneeRole: 'OH', branchId: lot.branchId, entityType: 'gold_lot', entityId: lot.id, href: `/custody/lots/${lot.id}`,
          params: { lotNo: lot.lotNo }, dedupeKey: `custody.counterOverdue:${lot.id}`,
        }));
      }));
    }
  }

  // Sweep: items whose condition has cleared some other way (the services close them on receive / cancel / move).
  const stale = await db.select({ key: actionItems.dedupeKey }).from(actionItems)
    .where(and(isNull(actionItems.doneAt), sql`(
      (${actionItems.kind} IN ('custody.handoverPending', 'custody.handoverOverdue') AND NOT EXISTS (
        SELECT 1 FROM ${custodyHandovers} WHERE ${custodyHandovers.id}::text = ${actionItems.entityId} AND ${custodyHandovers.status} = 'PENDING_RECEIPT'))
      OR (${actionItems.kind} = 'custody.counterOverdue' AND NOT EXISTS (
        SELECT 1 FROM ${goldLots} WHERE ${goldLots.id}::text = ${actionItems.entityId} AND ${goldLots.location} = 'COUNTER' AND NOT ${goldLots.frozen}))
    )`));
  for (const { key } of stale) if (key) result.closed += await completeActionItemsByDedupeKey(db, key);
  return result;
}
