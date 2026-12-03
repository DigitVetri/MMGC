// Stage 5 · C — the custody release gate for TAKEOVER_COLLECTION (dispatched by release-gate.ts): the lot's customer's
// open takeover is PAID, every approved lender loan paid and its lender's confirmation recorded (DV 5.084).
import { and, eq, goldLots, inArray, takeoverLenderLoans, takeovers, type Tx } from '@mmgc/db';
import type { ReleaseAuthorisation } from '@mmgc/custody';

export async function collectionReleaseAuthorisation(tx: Tx, input: { lotId: string }): Promise<ReleaseAuthorisation | null> {
  const [lot] = await tx.select({ customerId: goldLots.customerId, ownerKind: goldLots.ownerKind }).from(goldLots).where(eq(goldLots.id, input.lotId));
  if (!lot?.customerId || lot.ownerKind !== 'TAKEOVER') return null;
  const [t] = await tx.select({ id: takeovers.id, status: takeovers.status, requestId: takeovers.requestId }).from(takeovers)
    .where(and(eq(takeovers.customerId, lot.customerId), inArray(takeovers.status, ['PAID', 'PAYING', 'APPROVED'])));
  if (!t || t.status !== 'PAID') return null;
  const lines = await tx.select().from(takeoverLenderLoans).where(eq(takeoverLenderLoans.takeoverId, t.id));
  const approved = lines.filter((l) => l.approved);
  if (approved.length === 0 || approved.some((l) => l.paidPaise === null || l.lenderConfirmedAt === null)) return null;
  return { requestId: t.requestId, jewelIds: null };
}
