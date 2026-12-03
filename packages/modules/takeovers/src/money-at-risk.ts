// Stage 5 · B — money at risk (PDF §7.2): money paid to other lenders whose gold is not yet secured with MMGC. One record
// per takeover. The writers run inside the caller's transaction (lock order: … takeover → lender lines → money at risk);
// the DB is the backstop (money_at_risk_guard: opens only with a lender payout PAID in the same transaction, grows only
// with AMOUNT_ADDED, closes only with the final conversion / funding repayment, a loss → IN_RECOVERY).
import { and, asc, eq, inArray, lte, ne, or, gt, isNull, moneyAtRisk, moneyAtRiskEvents, takeovers, type DbOrTx, type Tx } from '@mmgc/db';
import { ageGroup, type MoneyAtRiskStatus } from '@mmgc/domain';
import { NotFoundError, ValidationError, can, completeActionItemsByDedupeKey, getSetting, recordAudit, type Actor } from '@mmgc/platform';
import type { MoneyAtRiskTile, MoneyAtRiskView, OpenMoneyAtRisk } from './types';

async function lockRecord(tx: DbOrTx, takeoverId: string) {
  const [m] = await tx.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, takeoverId)).for('update');
  if (!m) throw new NotFoundError('This takeover has no money at risk.');
  return m;
}

/** in the payout check (or the opening confirm) transaction; OPENED event. */
export async function openMoneyAtRiskInTx(tx: Tx, actor: Actor | null, input: { takeoverId: string; payoutId: string | null; amountPaise: bigint; openedAt: Date; kind: 'TAKEOVER' | 'FUNDED_TAKEOVER' }): Promise<{ moneyAtRiskId: string }> {
  if (input.amountPaise <= 0n) throw new ValidationError('Money at risk opens with an amount above zero.');
  const [m] = await tx.insert(moneyAtRisk).values({ takeoverId: input.takeoverId, kind: input.kind, openedAt: input.openedAt, amountPaise: input.amountPaise })
    .returning({ id: moneyAtRisk.id });
  await tx.insert(moneyAtRiskEvents).values({ moneyAtRiskId: m!.id, kind: 'OPENED', amountPaise: input.amountPaise, payoutId: input.payoutId, actorId: actor?.staffId ?? null });
  return { moneyAtRiskId: m!.id };
}

/** AMOUNT_ADDED for the next lender. */
export async function addMoneyAtRiskInTx(tx: Tx, actor: Actor, input: { takeoverId: string; payoutId: string; amountPaise: bigint }): Promise<{ moneyAtRiskId: string }> {
  if (input.amountPaise <= 0n) throw new ValidationError('Only an amount above zero is added to money at risk.');
  const m = await lockRecord(tx, input.takeoverId);
  if (m.status === 'CLOSED') throw new ValidationError('The money at risk of this takeover is already closed.');
  await tx.insert(moneyAtRiskEvents).values({ moneyAtRiskId: m.id, kind: 'AMOUNT_ADDED', amountPaise: input.amountPaise, payoutId: input.payoutId, actorId: actor.staffId });
  await tx.update(moneyAtRisk).set({ amountPaise: m.amountPaise + input.amountPaise, version: m.version + 1 }).where(eq(moneyAtRisk.id, m.id));
  return { moneyAtRiskId: m.id };
}

/** The dedupe keys of the items a money-at-risk record raises (closed with it). */
export const moneyAtRiskItemKeys = (takeoverId: string) => [`takeover.moneyAtRiskOverdue:${takeoverId}`, `takeover.lenderDelay:${takeoverId}`];

/** in the final conversion / repayment transaction; CLOSED event; the takeover CLOSED; items closed (DB checks the gold at COMMIT). */
export async function closeMoneyAtRiskInTx(tx: Tx, actor: Actor, input: { takeoverId: string; conversionId: string | null; repaymentId: string | null }): Promise<{ moneyAtRiskId: string }> {
  if ((input.conversionId === null) === (input.repaymentId === null)) throw new ValidationError('Money at risk closes with its conversion or its final repayment.');
  const [t] = await tx.select({ status: takeovers.status, version: takeovers.version }).from(takeovers).where(eq(takeovers.id, input.takeoverId)).for('update');
  if (!t) throw new NotFoundError('This takeover was not found.');
  const m = await lockRecord(tx, input.takeoverId);
  if (m.status === 'CLOSED') throw new ValidationError('The money at risk of this takeover is already closed.');
  const now = new Date();
  await tx.insert(moneyAtRiskEvents).values({ moneyAtRiskId: m.id, kind: 'CLOSED', actorId: actor.staffId });
  await tx.update(moneyAtRisk).set({
    status: 'CLOSED', closedAt: now, closingConversionId: input.conversionId, closingRepaymentId: input.repaymentId, version: m.version + 1,
  }).where(eq(moneyAtRisk.id, m.id));
  if (t.status !== 'CLOSED') await tx.update(takeovers).set({ status: 'CLOSED', closedAt: now, version: t.version + 1 }).where(eq(takeovers.id, input.takeoverId));
  for (const k of moneyAtRiskItemKeys(input.takeoverId)) await completeActionItemsByDedupeKey(tx, k, actor.staffId);
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'money_at_risk.closed', entityType: 'takeover', entityId: input.takeoverId,
    before: { status: m.status, amountPaise: m.amountPaise }, after: { status: 'CLOSED', conversionId: input.conversionId, repaymentId: input.repaymentId }, ip: actor.ip,
  });
  return { moneyAtRiskId: m.id };
}

/** LOSS_APPROVED event; IN_RECOVERY (never closed by a loss). */
export async function markMoneyAtRiskInRecoveryInTx(tx: Tx, actor: Actor, input: { takeoverId: string; lossRequestId: string }): Promise<{ moneyAtRiskId: string }> {
  const [t] = await tx.select({ status: takeovers.status, version: takeovers.version }).from(takeovers).where(eq(takeovers.id, input.takeoverId)).for('update');
  if (!t) throw new NotFoundError('This takeover was not found.');
  const m = await lockRecord(tx, input.takeoverId);
  if (m.status !== 'OPEN') throw new ValidationError('Only open money at risk goes into recovery.');
  await tx.insert(moneyAtRiskEvents).values({ moneyAtRiskId: m.id, kind: 'LOSS_APPROVED', note: `Loss request ${input.lossRequestId}`, actorId: actor.staffId });
  await tx.update(moneyAtRisk).set({ status: 'IN_RECOVERY', inRecoveryAt: new Date(), version: m.version + 1 }).where(eq(moneyAtRisk.id, m.id));
  if (t.status !== 'IN_RECOVERY') await tx.update(takeovers).set({ status: 'IN_RECOVERY', version: t.version + 1 }).where(eq(takeovers.id, input.takeoverId));
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: 'money_at_risk.in_recovery', entityType: 'takeover', entityId: input.takeoverId,
    before: { status: m.status }, after: { status: 'IN_RECOVERY', lossRequestId: input.lossRequestId }, ip: actor.ip,
  });
  return { moneyAtRiskId: m.id };
}

/** Stage 7 treasury / forecast read (no actor: a system read): records open at `asOf` (opened by then, not closed by then). */
export async function openMoneyAtRisk(db: DbOrTx, asOf: Date): Promise<OpenMoneyAtRisk> {
  const rows = await db.select({ takeoverId: moneyAtRisk.takeoverId, amountPaise: moneyAtRisk.amountPaise, openedAt: moneyAtRisk.openedAt, status: moneyAtRisk.status })
    .from(moneyAtRisk)
    .where(and(lte(moneyAtRisk.openedAt, asOf), or(isNull(moneyAtRisk.closedAt), gt(moneyAtRisk.closedAt, asOf))))
    .orderBy(asc(moneyAtRisk.openedAt));
  const records = rows.map((r) => ({ ...r, status: (r.status === 'CLOSED' ? 'OPEN' : r.status) as MoneyAtRiskStatus }));
  return { asOf, totalPaise: records.reduce((a, r) => a + r.amountPaise, 0n), records };
}

async function ageGroupHours(db: DbOrTx): Promise<[number, number, number]> {
  return (await getSetting(db, 'takeover.operations')).ageGroupHours;
}

/**
 * moneyAtRisk.view (MDs, OH, Accounts — branch-scoped by the permission); a raiser sees their own cases (DV 5.115).
 * Open and in-recovery records by default, oldest first; filter by age group or status.
 */
export async function listMoneyAtRisk(db: DbOrTx, actor: Actor, filter: { ageGroup?: 0 | 1 | 2 | 3; status?: string }, now: Date = new Date()): Promise<MoneyAtRiskView[]> {
  const viewer = can(actor, 'moneyAtRisk.view');
  if (!viewer && !can(actor, 'takeover.raise')) return [];
  const status: MoneyAtRiskStatus[] = filter.status === 'CLOSED' || filter.status === 'IN_RECOVERY' || filter.status === 'OPEN' ? [filter.status] : ['OPEN', 'IN_RECOVERY'];
  const rows = await db.select({ m: moneyAtRisk, ref: takeovers.ref, branchId: takeovers.branchId, raisedBy: takeovers.raisedBy }).from(moneyAtRisk)
    .innerJoin(takeovers, eq(takeovers.id, moneyAtRisk.takeoverId))
    .where(and(inArray(moneyAtRisk.status, status), viewer ? undefined : eq(takeovers.raisedBy, actor.staffId)))
    .orderBy(asc(moneyAtRisk.openedAt)).limit(500);
  const groups = await ageGroupHours(db);
  return rows
    .filter((r) => (viewer ? can(actor, 'moneyAtRisk.view', { branchId: r.branchId }) : true))
    .map((r) => {
      const end = r.m.closedAt ?? now;
      return {
        id: r.m.id, takeoverId: r.m.takeoverId, takeoverRef: r.ref, kind: r.m.kind, status: r.m.status, amountPaise: r.m.amountPaise, openedAt: r.m.openedAt,
        ageHours: Math.max(0, Math.floor((end.getTime() - r.m.openedAt.getTime()) / 3_600_000)), ageGroup: ageGroup(r.m.openedAt, end, groups),
        escalationLevel: r.m.escalationLevel, ownerStaffId: r.raisedBy,
      };
    })
    .filter((r) => filter.ageGroup === undefined || r.ageGroup === filter.ageGroup);
}

/** moneyAtRisk.view — the home MoneyAtRiskCard (Stage 6 moves it to the dashboard): open + in recovery, by age group. */
export async function moneyAtRiskTile(db: DbOrTx, actor: Actor, now: Date = new Date()): Promise<MoneyAtRiskTile> {
  const rows = await listMoneyAtRisk(db, actor, {}, now);
  const byAgeGroup: [bigint, bigint, bigint, bigint] = [0n, 0n, 0n, 0n];
  const countByAgeGroup: [number, number, number, number] = [0, 0, 0, 0];
  for (const r of rows) { byAgeGroup[r.ageGroup] += r.amountPaise; countByAgeGroup[r.ageGroup] += 1; }
  return { totalPaise: byAgeGroup.reduce((a, b) => a + b, 0n), count: rows.length, byAgeGroup, countByAgeGroup };
}

/** The record of one takeover (for its page), or null before any lender is paid. */
export async function moneyAtRiskOfTakeover(db: DbOrTx, takeoverId: string) {
  const [m] = await db.select().from(moneyAtRisk).where(and(eq(moneyAtRisk.takeoverId, takeoverId), ne(moneyAtRisk.status, 'CLOSED')));
  return m ?? null;
}
