// Stage 5 · C — re-appraisal of the collected gold (DV 5.116, 5.117): a 3a appraisal of the customer, assigned to an
// appraiser, done on the normal appraisal screen; the takeover names it.
import { and, appraisals, eq, staffRoles, takeovers, type DbOrTx } from '@mmgc/db';
import { startReappraisalInputSchema } from '@mmgc/domain';
import { ConflictError, NotFoundError, ValidationError, assertCan, parseInput, completeActionItemsByDedupeKey, createActionItem, recordAudit, type Actor } from '@mmgc/platform';

/** takeover.convert. */
export async function startReappraisal(db: DbOrTx, actor: Actor, input: unknown): Promise<{ appraisalId: string }> {
  const i = parseInput(startReappraisalInputSchema, input);
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, i.takeoverId)).for('update');
    if (!t) throw new NotFoundError('This takeover was not found.');
    assertCan(actor, 'takeover.convert', { branchId: t.branchId });
    if (t.status !== 'COLLECTED' || !t.goldLotId) throw new ConflictError('The gold is re-appraised once it has been collected.');
    if (t.reappraisalId) {
      const [prev] = await tx.select({ status: appraisals.status }).from(appraisals).where(eq(appraisals.id, t.reappraisalId));
      if (prev && prev.status !== 'CANCELLED') throw new ConflictError('A re-appraisal of this gold is already under way.');
    }
    const [isAppraiser] = await tx.select({ r: staffRoles.role }).from(staffRoles).where(and(eq(staffRoles.staffId, i.appraiserStaffId), eq(staffRoles.role, 'APPRAISER')));
    if (!isAppraiser) throw new ValidationError('Choose an appraiser.', { appraiserStaffId: 'Choose an appraiser' });
    const [a] = await tx.insert(appraisals).values({ customerId: t.customerId, branchId: t.branchId, appraiserStaffId: i.appraiserStaffId, requestedBy: actor.staffId })
      .returning({ id: appraisals.id });
    await tx.update(takeovers).set({ reappraisalId: a!.id, version: t.version + 1 }).where(eq(takeovers.id, t.id));
    await completeActionItemsByDedupeKey(tx, `takeover.reappraisalDue:${t.id}`, actor.staffId);
    await createActionItem(tx, {
      kind: 'appraisal.waiting', assigneeStaffId: i.appraiserStaffId, branchId: t.branchId, entityType: 'appraisal', entityId: a!.id,
      href: `/appraisals/${a!.id}`, params: { customer: t.ref, cid: t.ref }, dedupeKey: `appraisal.waiting:${a!.id}`,
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.reappraisal_started', entityType: 'takeover', entityId: t.id,
      after: { appraisalId: a!.id, appraiserStaffId: i.appraiserStaffId }, ip: actor.ip,
    });
    return { appraisalId: a!.id };
  });
}
