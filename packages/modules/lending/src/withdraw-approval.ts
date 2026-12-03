// Final review P-I3: withdraw an approval that can no longer be carried out. An approved (COMPLETED) request whose work a
// service does (part release, renewal, back-dated payment, reversal, credit adjustment, opening correction, imported
// scheme) stays COMPLETED for ever (a closed request is never reopened), so a stale one — the gold rate fell, the amount
// moved, the customer changed their mind — used to block the screen for a new request. The raiser or a holder of the
// type's completion permission withdraws it (reason required, audited); the completing services then refuse it and the
// screens offer a new request.
import { z } from 'zod';
import { and, eq, loanEvents, loans, payments, requests, sql, type DbOrTx, type Tx } from '@mmgc/db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, can, parseInput, type Actor } from '@mmgc/platform';
import { markApprovalWithdrawn, requestTypeEntry } from '@mmgc/workflow';

const withdrawInput = z.object({
  requestId: z.uuid('This request was not found.'),
  reason: z.string().trim().min(3, 'Say why the approval is withdrawn (at least 3 characters)').max(500, 'Keep the reason under 500 characters'),
}).strict();

/** Whether the approved request's work was already carried out (then it cannot be withdrawn). */
async function carriedOut(tx: DbOrTx, r: { id: string; type: string; loanId: string | null }): Promise<boolean> {
  if (r.type === 'PAYMENT_BACKDATE') {
    return (await tx.select({ id: payments.id }).from(payments).where(eq(payments.backdateRequestId, r.id)).limit(1)).length > 0;
  }
  if (r.type === 'IMPORTED_SCHEME_ASSIGN') {
    if (!r.loanId) return false;
    const [l] = await tx.select({ schemeId: loans.schemeId }).from(loans).where(eq(loans.id, r.loanId));
    return Boolean(l?.schemeId);
  }
  // Part release, renewal, reversal, credit adjustment, opening correction: their loan event names the request.
  return (await tx.select({ id: loanEvents.id }).from(loanEvents).where(sql`${loanEvents.payload}->>'requestId' = ${r.id}`).limit(1)).length > 0;
}

/**
 * The raiser, or a holder of the type's completion permission in the request's branch: `{ requestId, reason }` →
 * the approval is withdrawn (workflow markApprovalWithdrawn). Refused for a request that is not approved, not finished by
 * a service (payout types are cancelled on the Payouts screen), already withdrawn, or already carried out.
 */
export async function withdrawApprovedRequest(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  const v = parseInput(withdrawInput, input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select({
      id: requests.id, type: requests.type, status: requests.status, branchId: requests.branchId, raisedBy: requests.raisedBy, loanId: requests.loanId,
      withdrawnAt: requests.withdrawnAt,
    }).from(requests).where(eq(requests.id, v.requestId)).for('update');
    if (!r || !can(actor, 'requests.view', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
    const entry = requestTypeEntry(r.type);
    if (entry.completion.by !== 'SERVICE') throw new ValidationError('This request is finished on the Payouts screen; cancel its payout there.');
    if (r.raisedBy !== actor.staffId && !can(actor, entry.completion.permission, { branchId: r.branchId })) {
      throw new ForbiddenError('Only the person who raised this request, or someone who may carry it out, can withdraw its approval.');
    }
    if (r.status !== 'COMPLETED') throw new ConflictError('Only an approved request can be withdrawn. Cancel or close it on the Approvals screen.');
    if (r.withdrawnAt) throw new ConflictError('This approval was already withdrawn.');
    if (await carriedOut(tx, r)) throw new ConflictError('This request was already carried out; its approval cannot be withdrawn.');
    const { ref } = await markApprovalWithdrawn(tx as Tx, actor, r.id, v.reason);
    return { requestId: r.id, ref };
  });
}
