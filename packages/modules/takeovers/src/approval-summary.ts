// Stage 5 · B — the takeover approval (spec §4.4; DV 5.072–5.076). One screen: customer and KYC, each lender loan, the
// estimate per scheme, money at risk, MMGC's balances (show only) and warnings. At the step that completes the chain the
// approver decides every lender loan (approve / reject — DV 5.074); amounts are never edited (send back instead). The
// request decision, the line decisions and the takeover's status move in ONE transaction (lock order request →
// takeover → lines).
import { asc, eq, customers, lenders, requests, takeoverLenderLoans, takeoverReceipts, takeovers, inArray, type DbOrTx } from '@mmgc/db';
import { FLAGGED_LOAN_RISK_FLAGS } from '@mmgc/domain';
import { ConflictError, NotFoundError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import { z } from 'zod';
import { estimateTakeover } from './estimate';
import { getTakeover } from './takeover';
import type { ApprovalSummary } from './types';

async function takeoverOfRequest(db: DbOrTx, requestId: string) {
  const [t] = await db.select({ id: takeovers.id, branchId: takeovers.branchId }).from(takeovers).where(eq(takeovers.requestId, requestId));
  if (!t) throw new NotFoundError('This takeover was not found.');
  return t;
}

/** requests.approve.oh / requests.approve.md (the step's permission). */
export async function takeoverApprovalSummary(db: DbOrTx, actor: Actor, requestId: string): Promise<ApprovalSummary> {
  if (!can(actor, 'requests.approve.oh') && !can(actor, 'requests.approve.md') && !can(actor, 'takeover.view')) assertCan(actor, 'requests.approve.oh');
  const ref = await takeoverOfRequest(db, requestId);
  const takeover = await getTakeover(db, actor, ref.id);
  const [c] = await db.select({ riskFlags: customers.riskFlags }).from(customers).where(eq(customers.id, takeover.customerId));
  const kycVerified = !(FLAGGED_LOAN_RISK_FLAGS as readonly string[]).some((f) => c?.riskFlags.includes(f));
  const estimate = await estimateTakeover(db, actor, ref.id);
  const warnings: string[] = [];
  if (!kycVerified) warnings.push('The customer’s KYC is not verified: no lender can be paid until it is.');
  const lenderRows = takeover.lines.length
    ? await db.select({ id: lenders.id, name: lenders.name, status: lenders.status, warn: lenders.doNotTakeOver, reason: lenders.doNotTakeOverReason }).from(lenders)
      .where(inArray(lenders.id, takeover.lines.map((l) => l.lenderId)))
    : [];
  for (const l of lenderRows) {
    if (l.warn) warnings.push(`${l.name} is marked "do not take over from"${l.reason ? `: ${l.reason}` : ''}.`);
    if (l.status !== 'ACTIVE') warnings.push(`${l.name} is not checked yet: it cannot be paid until an OH or MD approves it.`);
  }
  const aiRead = takeover.lines.length
    ? await db.select({ id: takeoverReceipts.id }).from(takeoverReceipts).where(inArray(takeoverReceipts.lenderLoanId, takeover.lines.map((l) => l.id)))
    : [];
  if (takeover.lines.some((l) => l.receipts.some((r) => r.source === 'AI')) && aiRead.length) warnings.push('Some figures were read by the AI and confirmed by staff: compare them with the receipt photos.');
  if (estimate.estimate && !estimate.estimate.covers) warnings.push('The gold’s value today does not cover the money to be paid to the lenders.');
  return { takeover, kycVerified, estimate, warnings };
}

const decideTakeoverSchema = z.object({
  requestId: z.uuid(), expectedVersion: z.number().int().min(1), decision: z.enum(['APPROVE', 'RETURN', 'REJECT']),
  reason: z.string().trim().max(500).nullable(),
  lines: z.array(z.object({ lenderLoanId: z.uuid(), approved: z.boolean() })).max(50),
});

/**
 * the deciding step's permission — per-line approve / reject at the final approval (DV 5.074); amounts never changed (send
 * back instead). APPROVE at a step that completes the chain needs every lender loan decided, at least one approved → the
 * takeover APPROVED. REJECT → the takeover CANCELLED. RETURN → the raiser opens it again (reopenReturnedTakeover).
 */
export async function decideTakeoverLines(db: DbOrTx, actor: Actor, input: unknown): Promise<{ approved: number; rejected: number }> {
  const v = parseInput(decideTakeoverSchema, input);
  if (v.decision !== 'APPROVE' && (v.reason ?? '').length < 3) throw new ValidationError('Say why (at least 3 characters).', { reason: 'Say why' });
  return db.transaction(async (tx) => {
    const ref = await takeoverOfRequest(tx, v.requestId);
    const [peekReq] = await tx.select({ type: requests.type }).from(requests).where(eq(requests.id, v.requestId));
    if (peekReq?.type !== 'TAKEOVER' && peekReq?.type !== 'TAKEOVER_FUNDING') throw new NotFoundError('This takeover was not found.');
    if (v.decision === 'APPROVE' && v.lines.length > 0 && !v.lines.some((l) => l.approved)) {
      throw new ValidationError('Approve at least one lender loan, or reject the takeover.');
    }
    // decideStep locks the request first (lock order), checks the step's permission and the two-person rules.
    const step = await decideStep(tx, actor, { requestId: v.requestId, expectedVersion: v.expectedVersion, decision: v.decision, reason: v.reason });
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, ref.id)).for('update');
    if (!t || t.status !== 'SUBMITTED') throw new ConflictError('This takeover is no longer waiting for approval.');
    const lines = await tx.select().from(takeoverLenderLoans).where(eq(takeoverLenderLoans.takeoverId, t.id)).orderBy(asc(takeoverLenderLoans.id)).for('update');
    let approved = 0; let rejected = 0;
    if (step.status === 'COMPLETED') {
      const byId = new Map(v.lines.map((l) => [l.lenderLoanId, l.approved]));
      if (lines.some((l) => !byId.has(l.id))) throw new ValidationError('Approve or reject every lender loan.');
      const now = new Date();
      for (const l of lines) {
        const ok = byId.get(l.id)!;
        if (ok) approved++; else rejected++;
        await tx.update(takeoverLenderLoans).set({ approved: ok, decidedAt: now, version: l.version + 1 }).where(eq(takeoverLenderLoans.id, l.id));
      }
      if (approved === 0) throw new ValidationError('Approve at least one lender loan, or reject the takeover.');
      await tx.update(takeovers).set({ status: 'APPROVED', version: t.version + 1 }).where(eq(takeovers.id, t.id));
    } else if (step.status === 'REJECTED') {
      await tx.update(takeovers).set({ status: 'CANCELLED', cancelledBy: actor.staffId, cancelledAt: new Date(), cancelReason: `Not approved: ${v.reason}`, version: t.version + 1 })
        .where(eq(takeovers.id, t.id));
      await completeActionItemsByDedupeKey(tx, `takeover.receiptToConfirm:${t.id}`, actor.staffId);
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.decided', entityType: 'takeover', entityId: t.id,
      after: { decision: v.decision, requestStatus: step.status, approved, rejected }, reason: v.reason, ip: actor.ip,
    });
    return { approved, rejected };
  });
}
