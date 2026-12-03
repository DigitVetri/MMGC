// Stage 5 · C — back-out after payment (takeover.backOut, S5-Q1): the customer walks away after MMGC paid the lender. The
// takeover is marked BACKED_OUT with what the customer owes (amount paid + interest from the payment day at the setting's
// rate + charges) and the OH is told. The repayment and the gold's return are not built yet (the DB closes money at
// risk only once the takeover's gold is collected and released — see the C report).
import { eq, moneyAtRisk, takeovers, type DbOrTx } from '@mmgc/db';
import { daysBetween, divHalfUp, recordBackOutInputSchema, takeoverSettingsSnapshotSchema, todayIST } from '@mmgc/domain';
import { ConflictError, NotFoundError, ValidationError, assertCan, createActionItem, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import type { ConversionResult } from './types';

/** What a backed-out customer owes today (snapshot rules; arithmetic: paid × bps × days / (10 000 × 30), half up). */
export async function backOutDue(db: DbOrTx, takeoverId: string, today = todayIST()): Promise<{ paidPaise: bigint; interestPaise: bigint; chargesPaise: bigint; totalPaise: bigint; days: number } | null> {
  const [t] = await db.select().from(takeovers).where(eq(takeovers.id, takeoverId));
  const [m] = await db.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, takeoverId));
  if (!t || !m || !t.settingsSnapshot) return null;
  const rule = takeoverSettingsSnapshotSchema.parse(t.settingsSnapshot).backOut;
  const days = Math.max(0, daysBetween(todayIST(m.openedAt), today));
  const interestPaise = divHalfUp(m.amountPaise * BigInt(rule.interestBpsPerMonth) * BigInt(days), 10_000n * 30n);
  const chargesPaise = rule.charges.kind === 'FIXED' ? BigInt(rule.charges.paise) : 0n;
  return { paidPaise: m.amountPaise, interestPaise, chargesPaise, totalPaise: m.amountPaise + interestPaise + chargesPaise, days };
}

/** takeover.backOut. */
export async function recordBackOut(db: DbOrTx, actor: Actor, input: unknown): Promise<{ takeoverId: string }> {
  const i = parseInput(recordBackOutInputSchema, input);
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, i.takeoverId)).for('update');
    if (!t) throw new NotFoundError('This takeover was not found.');
    assertCan(actor, 'takeover.backOut', { branchId: t.branchId });
    if (!['PAYING', 'PAID', 'COLLECTED', 'REAPPRAISED'].includes(t.status)) throw new ConflictError('A back-out is recorded only after a lender has been paid and before the conversion.');
    const due = await backOutDue(tx, t.id);
    if (!due) throw new ValidationError('No lender of this takeover has been paid.');
    const now = new Date();
    await tx.update(takeovers).set({ status: 'BACKED_OUT', backedOutBy: actor.staffId, backedOutAt: now, backOutReason: i.reason, version: t.version + 1 }).where(eq(takeovers.id, t.id));
    await createActionItem(tx, {
      kind: 'takeover.backOutDue', assigneeRole: 'OH', branchId: t.branchId, entityType: 'takeover', entityId: t.id, href: `/takeovers/${t.id}`,
      params: { ref: t.ref }, dedupeKey: `takeover.backOutDue:${t.id}`,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.backed_out', entityType: 'takeover', entityId: t.id, before: { status: t.status }, after: { status: 'BACKED_OUT', ...due }, reason: i.reason, ip: actor.ip });
    return { takeoverId: t.id };
  });
}

/** takeover.backOut — the customer repays (not built yet: needs the collected gold's return to the customer). */
export async function recordBackOutRepayment(_db: DbOrTx, actor: Actor, _input: unknown): Promise<ConversionResult> {
  assertCan(actor, 'takeover.backOut');
  throw new ValidationError('Recording the customer\'s repayment after a back-out is not built yet.');
}
