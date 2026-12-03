// Stage 5 · D — worker job takeover-funding-watch (10 * * * *, IST): a funding not repaid by its expected date (end of that
// IST day) alarms the OH after takeoverFunding.alerts.ohAfterHoursLate, the MDs after mdsAfterHoursLate, and repeats every
// repeatEveryHours until repaid (DV 5.159–5.161). One transaction per funding; idempotent per (funding, level, repeat slot).
import { eq, inArray, takeoverFundings, takeovers, type Db } from '@mmgc/db';
import { fundingLateLevel } from '@mmgc/domain';
import { createActionItem, getSetting } from '@mmgc/platform';
import type { WatchResult } from './types';

/** system. */
export async function runFundingWatch(db: Db, now: Date = new Date()): Promise<WatchResult> {
  const out: WatchResult = { checked: 0, raised: 0, failed: 0, settingsMissing: [] };
  if ((await getSetting(db, 'takeoverFunding.enabled').catch(() => null)) !== true) return out;
  const alerts = await getSetting(db, 'takeoverFunding.alerts');
  const open = await db.select({ id: takeoverFundings.id }).from(takeoverFundings).where(inArray(takeoverFundings.status, ['AWAITING', 'PART_REPAID', 'LATE']));
  for (const { id } of open) {
    out.checked += 1;
    try {
      const raised = await db.transaction(async (tx) => {
        const [f] = await tx.select().from(takeoverFundings).where(eq(takeoverFundings.id, id)).for('update', { skipLocked: true });
        if (!f || !['AWAITING', 'PART_REPAID', 'LATE'].includes(f.status)) return false;
        const expectedAt = new Date(`${f.expectedOn}T23:59:59+05:30`);
        const due = fundingLateLevel(expectedAt, now, alerts, f.lateLevel, f.lastLateAlertAt);
        if (!due) return false;
        const [t] = await tx.select({ ref: takeovers.ref, branchId: takeovers.branchId }).from(takeovers).where(eq(takeovers.id, f.takeoverId));
        await tx.update(takeoverFundings).set({ lateLevel: Math.max(f.lateLevel, due.level), lastLateAlertAt: now, status: 'LATE', version: f.version + 1 }).where(eq(takeoverFundings.id, f.id));
        const hours = Math.floor((now.getTime() - expectedAt.getTime()) / 3_600_000);
        await createActionItem(tx, {
          kind: 'takeover.fundingRepaymentLate', ...(due.level === 1 ? { assigneeRole: 'OH' as const, branchId: t!.branchId } : { assigneeRole: 'MD' as const }),
          entityType: 'takeover', entityId: f.takeoverId, href: `/takeovers/${f.takeoverId}`, params: { ref: t!.ref, hours },
          dedupeKey: `takeover.fundingRepaymentLate:${f.takeoverId}:${due.level}:${Math.floor(now.getTime() / 3_600_000 / alerts.repeatEveryHours)}`,
        });
        return true;
      });
      if (raised) out.raised += 1;
    } catch (e) {
      out.failed += 1;
      console.error('[takeover-funding-watch] one funding failed', { id, name: e instanceof Error ? e.name : typeof e });
    }
  }
  return out;
}
