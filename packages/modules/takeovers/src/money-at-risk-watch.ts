// Stage 5 · B — worker job takeover-money-at-risk-watch (5 * * * *, IST, every hour of every day — DV 5.110): ages each
// open money-at-risk record and escalates it by takeover.escalation (SL 5#19): 1 the raiser (DV 5.112) → 2 the raiser's
// department head → 3 OH → 4 MDs, the MD level repeating every takeover.operations.mdRepeatHours (DV 5.109). Each level
// once, in order (escalationLevelDue); per record its own transaction, rows locked SKIP LOCKED; one failing record never
// stops the run. Unset ladder → nothing escalated, records still age, takeover.settingsMissing for MDs.
import { actionItems, and, eq, inArray, isNotNull, isNull, moneyAtRisk, moneyAtRiskEvents, requests, staff, takeoverLenderLoans, takeovers, sql, type Db, type DbOrTx } from '@mmgc/db';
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
  // DV 5.072 / 5.100: the approval and lender-delay alerts (alerts only, each raised once).
  try {
    result.raised += await raiseApprovalLapses(db, now, ops.approvalValidityDays);
    result.raised += await raiseLenderDelays(db, now, ops.lenderDelay);
  } catch (e) {
    result.failed++;
    console.error('[takeover-money-at-risk-watch] approval / lender-delay alerts failed', { name: e instanceof Error ? e.name : typeof e });
  }
  void sql;
  return result;
}

/** An item raised once per key, ever (open or done): these alerts never repeat. */
async function raiseOnce(db: DbOrTx, input: Parameters<typeof createActionItem>[1] & { dedupeKey: string }): Promise<number> {
  const [seen] = await db.select({ id: actionItems.id }).from(actionItems).where(eq(actionItems.dedupeKey, input.dedupeKey)).limit(1);
  if (seen) return 0;
  return (await createActionItem(db, input)) ? 1 : 0;
}

/**
 * DV 5.072: an approved takeover with no lender paid within takeover.operations.approvalValidityDays of its approval has
 * lapsed — the OH is told to send it for approval again (alert only: a lapsed approval is not yet refused at payment).
 */
export async function raiseApprovalLapses(db: DbOrTx, now: Date, validityDays: number): Promise<number> {
  const rows = await db.select({ id: takeovers.id, ref: takeovers.ref, branchId: takeovers.branchId, approvedAt: requests.closedAt }).from(takeovers)
    .innerJoin(requests, eq(requests.id, takeovers.requestId))
    .where(and(eq(takeovers.status, 'APPROVED'), eq(requests.status, 'COMPLETED'), isNotNull(requests.closedAt)));
  let n = 0;
  for (const r of rows) {
    if (now.getTime() - r.approvedAt!.getTime() < validityDays * 86_400_000) continue;
    const [paid] = await db.select({ id: takeoverLenderLoans.id }).from(takeoverLenderLoans).where(and(eq(takeoverLenderLoans.takeoverId, r.id), isNotNull(takeoverLenderLoans.paidAt))).limit(1);
    if (paid) continue;
    n += await raiseOnce(db, {
      kind: 'takeover.approvalLapsed', assigneeRole: 'OH', branchId: r.branchId, entityType: 'takeover', entityId: r.id, href: `/takeovers/${r.id}`,
      params: { ref: r.ref, days: validityDays }, dedupeKey: `takeover.approvalLapsed:${r.id}`,
    });
  }
  return n;
}

/**
 * DV 5.100: MMGC paid the lender but the gold is not collected — the MDs after lenderDelay.mdsAfterHours from the first
 * payment, and a lawyer's letter is due after lenderDelay.lawyerLetterAfterDays (both to the MDs, once each).
 */
export async function raiseLenderDelays(db: DbOrTx, now: Date, rule: { mdsAfterHours: number; lawyerLetterAfterDays: number }): Promise<number> {
  const rows = await db.select({ id: takeovers.id, ref: takeovers.ref, branchId: takeovers.branchId, firstPaid: sql<Date>`min(${takeoverLenderLoans.paidAt})` }).from(takeovers)
    .innerJoin(takeoverLenderLoans, eq(takeoverLenderLoans.takeoverId, takeovers.id))
    .where(and(inArray(takeovers.status, ['PAYING', 'PAID']), isNull(takeovers.goldLotId), isNotNull(takeoverLenderLoans.paidAt)))
    .groupBy(takeovers.id, takeovers.ref, takeovers.branchId);
  let n = 0;
  for (const r of rows) {
    const hours = Math.floor((now.getTime() - new Date(r.firstPaid).getTime()) / 3_600_000);
    if (hours >= rule.mdsAfterHours) {
      n += await raiseOnce(db, {
        kind: 'takeover.lenderDelay', assigneeRole: 'MD', branchId: r.branchId, entityType: 'takeover', entityId: r.id, href: `/takeovers/${r.id}`,
        params: { ref: r.ref, hours }, dedupeKey: `takeover.lenderDelay:${r.id}`,
      });
    }
    if (hours >= rule.lawyerLetterAfterDays * 24) {
      n += await raiseOnce(db, {
        kind: 'takeover.lawyerLetter', assigneeRole: 'MD', branchId: r.branchId, entityType: 'takeover', entityId: r.id, href: `/takeovers/${r.id}`,
        params: { ref: r.ref, days: rule.lawyerLetterAfterDays }, dedupeKey: `takeover.lawyerLetter:${r.id}`,
      });
    }
  }
  return n;
}
