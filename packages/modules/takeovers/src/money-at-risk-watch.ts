// Stage 5 · B — worker job takeover-money-at-risk-watch (5 * * * *, IST, every hour of every day — DV 5.110): ages each
// open money-at-risk record and escalates it by takeover.escalation (SL 5#19): 1 the raiser (DV 5.112) → 2 the raiser's
// department head → 3 OH → 4 MDs, the MD level repeating every takeover.operations.mdRepeatHours (DV 5.109). Each level
// once, in order (escalationLevelDue); per record its own transaction, rows locked SKIP LOCKED; one failing record never
// stops the run. Unset ladder → nothing escalated, records still age, takeover.settingsMissing for MDs.
import { and, eq, moneyAtRisk, moneyAtRiskEvents, staff, takeovers, sql, type Db } from '@mmgc/db';
import { escalationLevelDue, type Role } from '@mmgc/domain';
import { SettingNotSetError, createActionItem, getSetting } from '@mmgc/platform';
import { requireTakeoverSetting } from './settings';
import type { WatchResult } from './types';

/** system. */
export async function runMoneyAtRiskWatch(db: Db, now: Date = new Date()): Promise<WatchResult> {
  const result: WatchResult = { checked: 0, raised: 0, failed: 0, settingsMissing: [] };
  let ladder;
  try {
    ladder = await requireTakeoverSetting(db, 'takeover.escalation');
  } catch (e) {
    if (e instanceof SettingNotSetError || (e as { name?: string }).name === 'SettingNotSetError') { result.settingsMissing.push('takeover.escalation'); return result; }
    throw e;
  }
  const ops = await getSetting(db, 'takeover.operations');
  const open = await db.select({ id: moneyAtRisk.id }).from(moneyAtRisk).where(eq(moneyAtRisk.status, 'OPEN'));
  for (const { id } of open) {
    result.checked++;
    try {
      const raised = await db.transaction(async (tx) => {
        const [m] = await tx.select().from(moneyAtRisk).where(and(eq(moneyAtRisk.id, id), eq(moneyAtRisk.status, 'OPEN'))).for('update', { skipLocked: true });
        if (!m) return false;
        const due = escalationLevelDue(m.openedAt, now, ladder, m.escalationLevel, m.lastEscalatedAt, ops.mdRepeatHours);
        if (!due) return false;
        const [t] = await tx.select({ id: takeovers.id, ref: takeovers.ref, branchId: takeovers.branchId, raisedBy: takeovers.raisedBy }).from(takeovers).where(eq(takeovers.id, m.takeoverId));
        await tx.insert(moneyAtRiskEvents).values({ moneyAtRiskId: m.id, kind: 'ESCALATED', level: due.level, note: due.repeat ? 'repeat' : null, actorId: null, at: now });
        await tx.update(moneyAtRisk).set({ escalationLevel: due.level, lastEscalatedAt: now, version: m.version + 1 }).where(eq(moneyAtRisk.id, m.id));
        const hours = Math.floor((now.getTime() - m.openedAt.getTime()) / 3_600_000);
        let assignee: { assigneeStaffId?: string; assigneeRole?: Role } = { assigneeRole: 'OH' };
        if (due.level === 1) assignee = { assigneeStaffId: t!.raisedBy };
        if (due.level === 2) {
          const [raiser] = await tx.select({ department: staff.department }).from(staff).where(eq(staff.id, t!.raisedBy));
          const [head] = raiser ? await tx.select({ id: staff.id }).from(staff)
            .where(and(eq(staff.department, raiser.department), eq(staff.isDepartmentHead, true), eq(staff.active, true))).limit(1) : [];
          assignee = head ? { assigneeStaffId: head.id } : { assigneeRole: 'OH' };
        }
        if (due.level === 4) assignee = { assigneeRole: 'MD' };
        await createActionItem(tx, {
          kind: 'takeover.moneyAtRiskOverdue', ...assignee, branchId: t!.branchId, entityType: 'takeover', entityId: t!.id, href: `/takeovers/${t!.id}`,
          params: { ref: t!.ref, hours }, dedupeKey: `takeover.moneyAtRiskOverdue:${t!.id}:${due.level}${due.repeat ? `:${now.toISOString().slice(0, 13)}` : ''}`,
        });
        return true;
      });
      if (raised) result.raised++;
    } catch (e) {
      result.failed++;
      console.error('[takeover-money-at-risk-watch] one record failed', { id, name: e instanceof Error ? e.name : typeof e });
    }
  }
  void sql;
  return result;
}
