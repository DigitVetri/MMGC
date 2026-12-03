// Stage 5 · B — the customer's acknowledgement of payment (DV 5.090): its data, its document_jobs generator (registered
// by index.ts), and the wa.me message the takeover page offers once it is filed.
import { and, branches, customers, documentJobs, eq, lenders, payouts, takeoverLenderLoans, takeovers, desc, type DbOrTx } from '@mmgc/db';
import { latestFinalTemplate, loadBranding, renderDataSha256, renderTakeoverAck, NO_FINAL_TAKEOVER_ACK_MESSAGE, type TakeoverAckData } from '@mmgc/pdf';
import { registerDocumentGenerator } from '@mmgc/lending';
import { ValidationError } from '@mmgc/platform';

export async function takeoverAckData(db: DbOrTx, takeoverId: string): Promise<{ data: TakeoverAckData; language: 'en' | 'ta'; raisedBy: string }> {
  const [row] = await db.select({ t: takeovers, branchName: branches.name, name: customers.fullName, cid: customers.cid, language: customers.preferredLanguage })
    .from(takeovers).innerJoin(branches, eq(branches.id, takeovers.branchId)).innerJoin(customers, eq(customers.id, takeovers.customerId))
    .where(eq(takeovers.id, takeoverId));
  if (!row) throw new ValidationError('This takeover was not found.');
  const lines = await db.select({ lender: lenders.name, loanNo: takeoverLenderLoans.lenderLoanNo, amount: payouts.amountPaise, mode: payouts.mode, reference: payouts.reference, paidAt: takeoverLenderLoans.paidAt })
    .from(takeoverLenderLoans).innerJoin(lenders, eq(lenders.id, takeoverLenderLoans.lenderId)).innerJoin(payouts, eq(payouts.id, takeoverLenderLoans.payoutId))
    .where(eq(takeoverLenderLoans.takeoverId, takeoverId)).orderBy(takeoverLenderLoans.lineNo);
  const day = (d: Date | null) => (d ?? new Date()).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const paidOn = lines.map((l) => day(l.paidAt)).sort();
  return {
    data: {
      branchName: row.branchName, customer: { name: row.name, cid: row.cid }, takeoverRef: row.t.ref, paymentDate: paidOn.at(-1) ?? day(null),
      lenders: lines.map((l) => ({ lender: l.lender, loanNo: l.loanNo ?? '—', amountPaise: l.amount, mode: l.mode, reference: l.reference, paidOn: day(l.paidAt) })),
      totalPaise: lines.reduce((s, l) => s + l.amount, 0n),
    },
    language: row.language === 'ta' ? 'ta' : 'en', raisedBy: row.t.raisedBy,
  };
}

registerDocumentGenerator('TAKEOVER_ACK', async (db, job) => {
  const { data, language, raisedBy } = await takeoverAckData(db, job.sourceId);
  const template = await latestFinalTemplate(db, 'TAKEOVER_ACK', language);
  if (!template) throw new ValidationError(NO_FINAL_TAKEOVER_ACK_MESSAGE);
  const bytes = await renderTakeoverAck(data, template, { language: template.language, draft: false, branding: await loadBranding(db) });
  return { bytes, isDraft: false, templateVersionId: template.id, dataSha256: renderDataSha256(data), filedBy: raisedBy };
});

/** takeover.view — the acknowledgement as the takeover page shows it: queued (waiting for a FINAL template or the worker) or filed. */
export async function takeoverAckState(db: DbOrTx, takeoverId: string): Promise<{ queued: boolean; documentId: string | null; customerCid: string; totalPaise: bigint } | null> {
  const [row] = await db.select({ customerId: takeovers.customerId, cid: customers.cid }).from(takeovers).innerJoin(customers, eq(customers.id, takeovers.customerId)).where(eq(takeovers.id, takeoverId));
  if (!row) return null;
  const [job] = await db.select({ documentId: documentJobs.documentId }).from(documentJobs)
    .where(and(eq(documentJobs.sourceType, 'takeover'), eq(documentJobs.sourceId, takeoverId), eq(documentJobs.kind, 'TAKEOVER_ACK'))).orderBy(desc(documentJobs.createdAt)).limit(1);
  if (!job) return null;
  const paid = await db.select({ amount: payouts.amountPaise }).from(takeoverLenderLoans).innerJoin(payouts, eq(payouts.id, takeoverLenderLoans.payoutId)).where(eq(takeoverLenderLoans.takeoverId, takeoverId));
  return { queued: true, documentId: job.documentId ?? null, customerCid: row.cid, totalPaise: paid.reduce((s, p) => s + p.amount, 0n) };
}
