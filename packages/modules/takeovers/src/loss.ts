// Stage 5 · C — loss (spec §4.9): TAKEOVER_LOSS request (MD; both MDs per takeover.lossApproval); once approved the money at
// risk goes IN_RECOVERY (never closed by a loss) and the case is handed to recovery (openRecoveryCaseFromTakeover).
import { and, eq, moneyAtRisk, requests, sql, takeovers, type DbOrTx } from '@mmgc/db';
import { requestTakeoverLossInputSchema } from '@mmgc/domain';
import { ConflictError, NotFoundError, ValidationError, assertCan, createActionItem, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { closeToCompleteItem, raiseRequest } from '@mmgc/workflow';
import { z } from 'zod';
import { markMoneyAtRiskInRecoveryInTx } from './money-at-risk';
import { openRecoveryCaseFromTakeover } from './recovery-hook';
import { assertNoPreparedLenderPayout } from './back-out';

/** takeover.loss.request. */
export async function requestTakeoverLoss(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  const i = parseInput(requestTakeoverLossInputSchema, input);
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, i.takeoverId)).for('update');
    if (!t) throw new NotFoundError('This takeover was not found.');
    assertCan(actor, 'takeover.loss.request', { branchId: t.branchId });
    const [m] = await tx.select().from(moneyAtRisk).where(eq(moneyAtRisk.takeoverId, t.id));
    if (!m || m.status !== 'OPEN') throw new ValidationError('A loss is recorded only while money paid to lenders is still at risk.');
    await assertNoPreparedLenderPayout(tx, t.id, 'a loss is recorded');
    const [open] = await tx.select({ id: requests.id }).from(requests).where(and(eq(requests.type, 'TAKEOVER_LOSS'), eq(requests.status, 'PENDING'), sql`${requests.data}->>'takeoverId' = ${t.id}`));
    if (open) throw new ConflictError('A loss request for this takeover is already waiting.');
    const r = await raiseRequest(tx, actor, {
      type: 'TAKEOVER_LOSS', customerId: t.customerId, amountPaise: m.amountPaise.toString(),
      data: { takeoverId: t.id, cause: i.cause, amountPaise: m.amountPaise.toString(), reason: i.reason },
    });
    await createActionItem(tx, {
      kind: 'takeover.lossToDecide', assigneeRole: 'MD', entityType: 'takeover', entityId: t.id, href: `/approvals?request=${r.requestId}`,
      params: { ref: t.ref }, dedupeKey: `takeover.lossToDecide:${t.id}`,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.loss_requested', entityType: 'takeover', entityId: t.id, after: { requestId: r.requestId, cause: i.cause, amountPaise: m.amountPaise }, reason: i.reason, ip: actor.ip });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/** takeover.loss.request — on the COMPLETED request. */
export async function completeTakeoverLoss(db: DbOrTx, actor: Actor, input: unknown): Promise<{ moneyAtRiskId: string }> {
  const { requestId } = parseInput(z.object({ requestId: z.uuid() }), input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requests).where(eq(requests.id, requestId)).for('update');
    if (!r || r.type !== 'TAKEOVER_LOSS') throw new NotFoundError('This request was not found.');
    assertCan(actor, 'takeover.loss.request', { branchId: r.branchId });
    if (r.status !== 'COMPLETED' || r.withdrawnAt) throw new ConflictError('The loss has not been approved.');
    const takeoverId = (r.data as { takeoverId: string }).takeoverId;
    const [t] = await tx.select({ ref: takeovers.ref, branchId: takeovers.branchId }).from(takeovers).where(eq(takeovers.id, takeoverId));
    await tx.select({ id: takeovers.id }).from(takeovers).where(eq(takeovers.id, takeoverId)).for('update');
    await assertNoPreparedLenderPayout(tx, takeoverId, 'the loss is applied');
    const m = await markMoneyAtRiskInRecoveryInTx(tx, actor, { takeoverId, lossRequestId: r.id });
    await openRecoveryCaseFromTakeover(tx, { takeoverId, takeoverRef: t!.ref, branchId: t!.branchId, lossRequestId: r.id, amountPaise: r.amountPaise ?? 0n });
    await closeToCompleteItem(tx, r.id, actor.staffId);
    return m;
  });
}
