// Stage 5 · D — the gold to the new lender: a Stage 4 hand-over (TAKEOVER_FUNDING_DELIVERY, staff → EXTERNAL_LENDER) started
// by the holder and received by a second staff on another phone (RELEASE_TO_LENDER, lot RELEASED), allowed per
// takeoverFunding.commitment (the commitment filed when required; after the money is in MMGC's bank, or against the
// transfer proof). The receipt records the hand-over on the funding and settles it when already repaid.
import { eq, takeoverFundingRepayments, takeoverFundings, takeovers, type DbOrTx, type Tx } from '@mmgc/db';
import { geoSchema } from '@mmgc/domain';
import { startHandover, type ReleaseAuthorisation } from '@mmgc/custody';
import { ConflictError, NotFoundError, completeActionItemsByDedupeKey, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { z } from 'zod';
import { assertFundingEnabled, commitmentNeeded } from './funding';
import { closeFundedTakeoverInTx } from './funding-repayments';
import { requireTakeoverSetting } from './settings';

/** custody.handover.give — the holder starts the delivery; `receiverStaffId` receives it on their own phone. */
export async function handOverToNewLender(db: DbOrTx, actor: Actor, input: unknown): Promise<{ handoverId: string }> {
  const i = parseInput(z.object({ fundingId: z.uuid(), receiverStaffId: z.uuid(), geo: geoSchema.default({ status: 'UNAVAILABLE', reason: null }) }), input);
  await assertFundingEnabled(db);
  const [row] = await db.select({ t: takeovers }).from(takeoverFundings).innerJoin(takeovers, eq(takeovers.id, takeoverFundings.takeoverId)).where(eq(takeoverFundings.id, i.fundingId));
  if (!row) throw new NotFoundError('This funding was not found.');
  // Who may give is custody's rule (the person carrying the lot, or the branch's custody staff); the release gate decides
  // whether the funding allows it yet.
  if (!row.t.goldLotId) throw new ConflictError('The gold has not been collected from the old lender yet.');
  const h = await startHandover(db, actor, {
    lotId: row.t.goldLotId, purpose: 'TAKEOVER_FUNDING_DELIVERY', to: { kind: 'EXTERNAL_LENDER', locationId: null, staffId: i.receiverStaffId, role: null },
    giverPhotoKeys: [], geo: i.geo, jewelIds: null,
  });
  return { handoverId: h.handoverId };
}

/** release gate answer for TAKEOVER_FUNDING_DELIVERY. */
export async function fundingDeliveryAuthorisation(tx: Tx, input: { lotId: string }): Promise<ReleaseAuthorisation | null> {
  const [t] = await tx.select().from(takeovers).where(eq(takeovers.goldLotId, input.lotId));
  if (!t) return null;
  const [f] = await tx.select().from(takeoverFundings).where(eq(takeoverFundings.takeoverId, t.id));
  if (!f || f.handoverId || ['CONVERTED_TO_LOAN', 'IN_RECOVERY'].includes(f.status)) return null;
  if (!f.commitmentDocumentId && await commitmentNeeded(tx, f.expectedPaise)) return null;
  const rule = (await requireTakeoverSetting(tx, 'takeoverFunding.commitment')).handOver;
  if (rule === 'AFTER_PAYMENT_IN_BANK' && f.status !== 'REPAID') return null;
  if (rule === 'AGAINST_TRANSFER_PROOF') {
    const [r] = await tx.select({ id: takeoverFundingRepayments.id }).from(takeoverFundingRepayments).where(eq(takeoverFundingRepayments.fundingId, f.id)).limit(1);
    if (!r) return null;
  }
  return { requestId: t.requestId, jewelIds: null };
}

/** Registered with custody (registerDeliveryRecorder): the delivery received within tolerance. */
export async function recordDeliveryToNewLender(tx: Tx, actor: Actor, input: { lotId: string; handoverId: string }): Promise<void> {
  const [t] = await tx.select().from(takeovers).where(eq(takeovers.goldLotId, input.lotId)).for('update');
  if (!t) throw new NotFoundError('The takeover of this lot was not found.');
  const [f] = await tx.select().from(takeoverFundings).where(eq(takeoverFundings.takeoverId, t.id)).for('update');
  if (!f) throw new NotFoundError('The funding of this takeover was not found.');
  await tx.update(takeoverFundings).set({ handoverId: input.handoverId, handedOverAt: new Date(), version: f.version + 1 }).where(eq(takeoverFundings.id, f.id));
  await completeActionItemsByDedupeKey(tx, `takeover.fundingHandOverReady:${t.id}`, actor.staffId);
  const [h] = await tx.execute(sqlGiver(input.handoverId)).then((r) => r.rows as { from_staff_id: string }[]);
  const closed = await closeFundedTakeoverInTx(tx, actor, { fundingId: f.id, preparedBy: h?.from_staff_id ?? f.createdBy, repaymentId: null });
  await recordAudit(tx, { actorStaffId: actor.staffId, action: 'takeover.funding_delivered', entityType: 'takeover', entityId: t.id, after: { fundingId: f.id, handoverId: input.handoverId, moneyAtRiskClosed: closed }, ip: actor.ip });
}

import { sql } from '@mmgc/db';
const sqlGiver = (handoverId: string) => sql`SELECT from_staff_id FROM custody_handovers WHERE id = ${handoverId}`;
