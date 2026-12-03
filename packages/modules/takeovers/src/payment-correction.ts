// Stage 5 · B — correcting a recorded lender payment (spec §4.9): a TAKEOVER_PAYMENT_CORRECTION request (OH up to
// takeover.approvalLimits.paymentCorrection, an MD above — the chain); once COMPLETED, Accounts carry it out: the original
// TAKEOVER_PAYOUT is reversed and the correct amount posted again (never an edit). Money at risk keeps its recorded amount
// (it only grows — DB); a correction upwards adds the difference.
import { eq, concerns, ledgerAccounts, payouts, requests, takeoverLenderLoans, takeovers, type DbOrTx, type Tx } from '@mmgc/db';
import { requestPaymentCorrectionInputSchema, todayIST } from '@mmgc/domain';
import { ensureTakeoverReceivableAccount, post, reverse } from '@mmgc/ledger';
import { ConflictError, NotFoundError, ValidationError, assertCan, can, parseInput, recordAudit, type Actor } from '@mmgc/platform';
import { closeToCompleteItem, raiseRequest } from '@mmgc/workflow';
import { z } from 'zod';
import { addMoneyAtRiskInTx } from './money-at-risk';

/** takeover.pay.prepare. */
export async function requestPaymentCorrection(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'takeover.pay.prepare');
  const v = parseInput(requestPaymentCorrectionInputSchema, input);
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(payouts).where(eq(payouts.id, v.payoutId));
    if (!p || p.purpose !== 'TAKEOVER_LENDER' || !p.takeoverLenderLoanId || !can(actor, 'takeover.pay.prepare', { branchId: p.branchId })) throw new NotFoundError('This payout was not found.');
    if (p.status !== 'PAID') throw new ValidationError('Only a paid lender payout is corrected.');
    const correct = BigInt(v.correctAmountPaise);
    if (correct === p.amountPaise) throw new ValidationError('The correct amount is the same as the amount paid.');
    const [x] = await tx.select({ takeoverId: takeoverLenderLoans.takeoverId }).from(takeoverLenderLoans).where(eq(takeoverLenderLoans.id, p.takeoverLenderLoanId));
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, x!.takeoverId));
    const diff = correct > p.amountPaise ? correct - p.amountPaise : p.amountPaise - correct;
    const r = await raiseRequest(tx, actor, {
      type: 'TAKEOVER_PAYMENT_CORRECTION', customerId: t!.customerId, branchId: t!.branchId, amountPaise: diff.toString(),
      data: { takeoverId: t!.id, payoutId: p.id, correctAmountPaise: correct.toString(), amountPaise: diff.toString(), reason: v.reason },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.correction_requested', entityType: 'payout', entityId: p.id,
      after: { requestId: r.requestId, paidPaise: p.amountPaise, correctPaise: correct }, reason: v.reason, ip: actor.ip,
    });
    return { requestId: r.requestId, ref: r.ref };
  });
}

/** takeover.pay.prepare — on the COMPLETED request. */
export async function completePaymentCorrection(db: DbOrTx, actor: Actor, input: unknown): Promise<{ reversalTransactionId: string; correctedTransactionId: string | null }> {
  assertCan(actor, 'takeover.pay.prepare');
  const v = parseInput(z.object({ requestId: z.uuid() }), input);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requests).where(eq(requests.id, v.requestId)).for('update');
    if (!r || r.type !== 'TAKEOVER_PAYMENT_CORRECTION' || !can(actor, 'takeover.pay.prepare', { branchId: r.branchId })) throw new NotFoundError('This request was not found.');
    if (r.status !== 'COMPLETED') throw new ValidationError('This correction is not approved yet.');
    const d = r.data as { takeoverId: string; payoutId: string; correctAmountPaise: string; reason: string };
    const [p] = await tx.select().from(payouts).where(eq(payouts.id, d.payoutId));
    if (!p?.ledgerTransactionId) throw new NotFoundError('This payout was not found.');
    const [t] = await tx.select().from(takeovers).where(eq(takeovers.id, d.takeoverId)).for('update');
    const rev = await reverse(tx, actor, { transactionId: p.ledgerTransactionId, reason: `Payment correction ${r.ref}: ${d.reason}`, businessDate: todayIST() })
      .catch((e: unknown) => { if (e instanceof ConflictError) throw new ConflictError('This correction was already carried out.'); throw e; });
    const correct = BigInt(d.correctAmountPaise);
    let correctedTransactionId: string | null = null;
    if (correct > 0n) {
      const [c] = await tx.select({ id: concerns.id, code: concerns.code }).from(concerns).where(eq(concerns.id, t!.concernId));
      const receivable = await ensureTakeoverReceivableAccount(tx, { concernId: c!.id, concernCode: c!.code });
      const [src] = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, p.sourceAccountId));
      const posted = await post(tx, actor, {
        kind: 'TAKEOVER_PAYOUT', businessDate: todayIST(), narration: `Takeover ${t!.ref}: corrected lender payment (${r.ref})`, branchId: t!.branchId, concernId: c!.id,
        loanId: null, takeoverId: t!.id, source: { type: 'request', id: r.id },
        entries: [
          { accountCode: receivable.code, side: 'DR', amountPaise: correct, loanId: null, memo: null },
          { accountCode: src!.code, side: 'CR', amountPaise: correct, loanId: null, memo: null },
        ],
      });
      correctedTransactionId = posted.transactionId;
    }
    if (correct > p.amountPaise) await addMoneyAtRiskInTx(tx as Tx, actor, { takeoverId: t!.id, payoutId: p.id, amountPaise: correct - p.amountPaise });
    await closeToCompleteItem(tx, r.id, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'takeover.correction_done', entityType: 'payout', entityId: p.id,
      after: { requestId: r.id, reversalTransactionId: rev.transactionId, correctedTransactionId, correctPaise: correct }, ip: actor.ip,
    });
    return { reversalTransactionId: rev.transactionId, correctedTransactionId };
  });
}
