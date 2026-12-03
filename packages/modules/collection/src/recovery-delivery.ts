// Stage 6 · E2 — recovered gold handed to its outside buyer (DV 4.158: the buyer's signed receipt photographed with the
// gold and our weighing). A custody hand-over RECOVERY_SALE_DELIVERY: the holder starts it on their phone; a second staff
// member, on another phone, weighs, photographs (the buyer's signed receipt with the gold) and records the receipt
// (RELEASE_TO_BUYER; the lot RELEASED when the weight matches, frozen otherwise). The sale is then DELIVERED.
import { z } from 'zod';
import { and, eq, recoveryCases, recoverySales, type DbOrTx, type Tx } from '@mmgc/db';
import { geoSchema } from '@mmgc/domain';
import { registerBuyerDeliveryRecorder, registerReleaseGate, startHandover, type ReleaseAuthorisation } from '@mmgc/custody';
import { ConflictError, NotFoundError, assertCan, can, parseInput, recordAudit, type Actor } from '@mmgc/platform';

/**
 * custody.handover.give — the person holding the gold starts its delivery to the buyer of a recovery sale waiting for it;
 * `receiverStaffId` (another person, on another phone) records the buyer's receipt with the weighing and photos.
 */
export async function handOverToBuyer(db: DbOrTx, actor: Actor, input: unknown): Promise<{ handoverId: string }> {
  const i = parseInput(z.object({ saleId: z.uuid(), receiverStaffId: z.uuid(), geo: geoSchema.default({ status: 'UNAVAILABLE', reason: null }) }), input);
  assertCan(actor, 'custody.handover.give');
  const [row] = await db.select({ s: recoverySales, branchId: recoveryCases.branchId }).from(recoverySales)
    .innerJoin(recoveryCases, eq(recoveryCases.id, recoverySales.caseId)).where(eq(recoverySales.id, i.saleId));
  if (!row || !can(actor, 'custody.handover.give', { branchId: row.branchId })) throw new NotFoundError('This sale was not found.');
  if (row.s.status !== 'AWAITING_DELIVERY') throw new ConflictError('This sale\'s gold is not waiting to be handed to a buyer.');
  const h = await startHandover(db, actor, {
    lotId: row.s.lotId, purpose: 'RECOVERY_SALE_DELIVERY', to: { kind: 'EXTERNAL_BUYER', locationId: null, staffId: i.receiverStaffId, role: null },
    giverPhotoKeys: [], geo: i.geo, jewelIds: null,
  });
  return { handoverId: h.handoverId };
}

/** Release gate: RECOVERY_SALE_DELIVERY is allowed for the lot of a sale waiting for delivery. */
export async function recoveryDeliveryGate(tx: Tx, input: { lotId: string; purpose: string }): Promise<ReleaseAuthorisation | null> {
  if (input.purpose !== 'RECOVERY_SALE_DELIVERY') return null;
  const [s] = await tx.select({ id: recoverySales.id }).from(recoverySales).where(and(eq(recoverySales.lotId, input.lotId), eq(recoverySales.status, 'AWAITING_DELIVERY')));
  return s ? { requestId: null, jewelIds: null } : null;
}

/** The receipt within tolerance: the sale is DELIVERED (in the receipt's transaction). */
export async function recordRecoveryDelivery(tx: Tx, actor: Actor, input: { lotId: string; handoverId: string }): Promise<void> {
  const [s] = await tx.select().from(recoverySales).where(and(eq(recoverySales.lotId, input.lotId), eq(recoverySales.status, 'AWAITING_DELIVERY'))).for('update');
  if (!s) throw new NotFoundError('The recovery sale of this lot was not found.');
  await tx.update(recoverySales).set({ status: 'DELIVERED' }).where(eq(recoverySales.id, s.id));
  await recordAudit(tx, { actorStaffId: actor.staffId, action: 'recovery.delivered', entityType: 'recovery_case', entityId: s.caseId, after: { saleId: s.id, handoverId: input.handoverId }, ip: actor.ip });
}

registerReleaseGate(recoveryDeliveryGate);
registerBuyerDeliveryRecorder(recordRecoveryDelivery);
