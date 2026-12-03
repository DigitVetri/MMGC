'use server';
// Owner: 3b track A. Server actions of the counter payment, receipts, reversals, back-dated payments, customer credit,
// imported-loan schemes and opening corrections. Every mutation is keyed (I6: the business write and its key commit in
// one transaction, through the body's `db`); the quote is read-only (no key). Amounts arrive as rupees and are parsed
// to paise here (bigint only from then on).
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { MoneyParseError, parseRupees } from '@mmgc/domain';
import {
  applyImportedScheme, paymentDetail, assignImportedScheme, completeAdjustment, completeOpeningCorrection, expectedSplitOf, generateDocumentJob, quotePayment,
  requestAdjustment, requestBackdatedPayment, requestOpeningCorrection, requestPaymentReversal, requestRefund, reversePayment, takePayment,
  type PaymentQuote,
} from '@mmgc/lending';
import { ValidationError } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { gatedAction, runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { parseExpectedSplit } from './expected-split';

/** Rupees typed by a person → paise (string), or a plain error on that field. */
function paiseOf(fd: FormData, field: string): string {
  try {
    const p = parseRupees(str(fd, field));
    if (p <= 0n) throw new MoneyParseError(str(fd, field), 'Enter an amount above zero');
    return p.toString();
  } catch (e) {
    if (e instanceof MoneyParseError) throw new ValidationError(e.message, { [field]: e.message });
    throw e;
  }
}
const opt = (fd: FormData, k: string) => (str(fd, k).trim() === '' ? null : str(fd, k).trim());

/** The quote as the browser receives it (paise as strings). */
export interface QuoteWire {
  loanId: string;
  businessDate: string;
  amountPaise: string;
  lines: { bucket: string; paise: string }[];
  excessPaise: string;
  explain: string[];
  dues: { bucket: string; paise: string }[];
  outstandingPaise: string;
  cashBlockAtPaise: string;
  creditPaise: string;
  choiceNeeded: boolean;
  paysOff: boolean;
  expectedSplit: Record<string, string>;
  /** Stage 6 · F: the approved waiver the split was planned with (posted with the payment). */
  waiverRequestId: string | null;
}

const wire = (q: PaymentQuote, amountPaise: string, waiverRequestId: string | null = null): QuoteWire => ({
  loanId: q.loanId, businessDate: q.businessDate, amountPaise,
  lines: q.plan.lines.map((l) => ({ bucket: l.bucket, paise: l.paise.toString() })), excessPaise: q.plan.excessPaise.toString(), explain: q.plan.explain,
  dues: q.dues.outstanding.map((d) => ({ bucket: d.bucket, paise: d.paise.toString() })), outstandingPaise: q.dues.totalOutstandingPaise.toString(),
  cashBlockAtPaise: q.cashBlockAtPaise.toString(), creditPaise: q.creditPaise.toString(),
  choiceNeeded: q.plan.excessPaise > 0n && q.plan.lines.length === 0, paysOff: q.paysOff, // P-M17: the service's flag
  expectedSplit: expectedSplitOf(q), waiverRequestId,
});

/** payments.post: the split before confirming (read-only, so no idempotency key; the form posts it back as expectedSplit). */
export async function quotePaymentAction(_p: ActionState<QuoteWire>, fd: FormData): Promise<ActionState<QuoteWire>> {
  return runAction(async () => {
    const user = await requireUser({ permission: 'payments.post', forAction: true });
    const amountPaise = paiseOf(fd, 'amount');
    const choice = opt(fd, 'excessChoice');
    const waiverRequestId = opt(fd, 'waiverRequestId');
    const q = await quotePayment(getDb(), user.actor, { loanId: str(fd, 'loanId'), amountPaise, excessChoice: choice, waiverRequestId });
    return { data: wire(q, amountPaise, waiverRequestId) };
  });
}

/** payments.post: posts the confirmed payment (keyed; one transaction). Returns the receipt to open. */
export async function takePaymentAction(_p: ActionState<{ paymentId: string; receiptNo: string }>, fd: FormData): Promise<ActionState<{ paymentId: string; receiptNo: string }>> {
  return gatedAction({ permission: 'payments.post', idempotency: { form: fd, action: 'payments.take' } }, async (user, db) => {
    const t = await getTranslations('payments');
    const loanId = str(fd, 'loanId');
    const expectedSplit = parseExpectedSplit(str(fd, 'expectedSplit'), t('form.quoteFirst'));
    const r = await takePayment(db, user.actor, {
      loanId, amountPaise: str(fd, 'amountPaise'), mode: str(fd, 'mode'), reference: opt(fd, 'reference'),
      proofDocumentId: str(fd, 'mode') === 'CASH' ? null : opt(fd, 'proofDocumentId'),
      excessChoice: opt(fd, 'excessChoice'), expectedSplit, receivingAccountId: opt(fd, 'receivingAccountId'),
      waiverRequestId: opt(fd, 'waiverRequestId'),
    });
    revalidatePath(`/loans/${loanId}`);
    revalidatePath('/payments');
    return { message: t('form.posted', { receipt: r.receiptNo }), data: { paymentId: r.paymentId, receiptNo: r.receiptNo } };
  });
}

/** payments.post: posts an APPROVED back-dated payment exactly as approved (the split must still be the approved one). */
export async function postBackdatedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payments.post', idempotency: { form: fd, action: 'payments.postBackdated' } }, async (user, db) => {
    const t = await getTranslations('payments');
    const loanId = str(fd, 'loanId');
    const r = await takePayment(db, user.actor, {
      loanId, amountPaise: str(fd, 'amountPaise'), mode: str(fd, 'mode'), reference: opt(fd, 'reference'), proofDocumentId: null,
      businessDate: str(fd, 'businessDate'), backdateRequestId: str(fd, 'requestId'), excessChoice: opt(fd, 'excessChoice'),
      expectedSplit: parseExpectedSplit(str(fd, 'expectedSplit'), t('form.quoteFirst')), receivingAccountId: opt(fd, 'receivingAccountId'),
    });
    revalidatePath(`/loans/${loanId}`);
    return { message: t('form.posted', { receipt: r.receiptNo }) };
  });
}

export async function requestBackdateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payments.backdate.request', idempotency: { form: fd, action: 'payments.backdateRequest' } }, async (user, db) => {
    const t = await getTranslations('payments');
    const r = await requestBackdatedPayment(db, user.actor, {
      loanId: str(fd, 'loanId'), businessDate: str(fd, 'businessDate'), amountPaise: paiseOf(fd, 'amount'), mode: str(fd, 'mode'),
      reference: opt(fd, 'reference'), excessChoice: opt(fd, 'excessChoice'), reason: str(fd, 'reason'),
      // Final review m-A3: the proof is uploaded with the request; the posting takes it from the approved request.
      proofDocumentId: str(fd, 'mode') === 'CASH' ? null : opt(fd, 'proofDocumentId'),
    });
    revalidatePath(`/loans/${str(fd, 'loanId')}`);
    return { message: t('backdate.raised', { ref: r.ref }) };
  });
}

export async function requestReversalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payments.reverse.request', idempotency: { form: fd, action: 'payments.reversalRequest' } }, async (user, db) => {
    const t = await getTranslations('payments');
    const r = await requestPaymentReversal(db, user.actor, { paymentId: str(fd, 'paymentId'), reason: str(fd, 'reason') });
    revalidatePath(`/payments/${str(fd, 'paymentId')}`);
    return { message: t('reversal.raised', { ref: r.ref }) };
  });
}

export async function applyReversalAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ idempotency: { form: fd, action: 'payments.reverse' } }, async (user, db) => {
    const t = await getTranslations('payments');
    await reversePayment(db, user.actor, { requestId: str(fd, 'requestId') });
    revalidatePath(`/payments/${str(fd, 'paymentId')}`);
    return { message: t('reversal.done') };
  });
}

/** "Prepare the receipt again" — unkeyed on purpose: the PDF and storage work never runs inside a keyed transaction (I6). */
export async function regenerateReceiptAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'payments.post', idempotency: false }, async (user, db) => {
    const t = await getTranslations('payments');
    // Only a receipt this person may see (branch scope), and only that receipt's own job.
    const p = await paymentDetail(db, user.actor, str(fd, 'paymentId'));
    if (!p || p.receiptJobId !== str(fd, 'jobId')) throw new ValidationError(t('detail.notFound'));
    await generateDocumentJob(db, p.receiptJobId);
    revalidatePath(`/payments/${str(fd, 'paymentId')}`);
    return { message: t('receipt.ready') };
  });
}

export async function requestAdjustmentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'adjustment.request', idempotency: { form: fd, action: 'credit.adjustmentRequest' } }, async (user, db) => {
    const t = await getTranslations('payments');
    const r = await requestAdjustment(db, user.actor, { toLoanId: str(fd, 'toLoanId'), amountPaise: paiseOf(fd, 'amount'), reason: str(fd, 'reason') });
    revalidatePath(`/customers/${str(fd, 'cid')}`);
    return { message: t('credit.adjustmentRaised', { ref: r.ref }) };
  });
}

export async function applyAdjustmentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ idempotency: { form: fd, action: 'credit.adjust' } }, async (user, db) => {
    const t = await getTranslations('payments');
    await completeAdjustment(db, user.actor, { requestId: str(fd, 'requestId') });
    revalidatePath(`/customers/${str(fd, 'cid')}`);
    return { message: t('credit.adjustmentApplied') };
  });
}

export async function requestRefundAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'credit.refund.request', idempotency: { form: fd, action: 'credit.refundRequest' } }, async (user, db) => {
    const t = await getTranslations('payments');
    const r = await requestRefund(db, user.actor, {
      customerId: str(fd, 'customerId'), concernId: str(fd, 'concernId'), amountPaise: paiseOf(fd, 'amount'), mode: str(fd, 'mode'), reason: str(fd, 'reason'),
    });
    revalidatePath(`/customers/${str(fd, 'cid')}`);
    return { message: t('credit.refundRaised', { ref: r.ref }) };
  });
}

export async function assignSchemeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'importedLoans.assignScheme', idempotency: { form: fd, action: 'importedLoans.assign' } }, async (user, db) => {
    const t = await getTranslations('importedLoans');
    const [schemeId, version] = str(fd, 'scheme').split(':');
    const r = await assignImportedScheme(db, user.actor, {
      loanId: str(fd, 'loanId'), schemeId: schemeId ?? '', schemeVersion: version ?? '', openingAnchor: opt(fd, 'openingAnchor') ?? undefined, reason: str(fd, 'reason'),
    });
    revalidatePath('/admin/imported-loans');
    revalidatePath(`/loans/${r.loanId}`);
    revalidatePath('/');
    // One MD alone, applied at once (product owner 3 Dec).
    return { message: t('assigned') };
  });
}

export async function applySchemeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'importedLoans.assignScheme', idempotency: { form: fd, action: 'importedLoans.apply' } }, async (user, db) => {
    const t = await getTranslations('importedLoans');
    await applyImportedScheme(db, user.actor, { requestId: str(fd, 'requestId') });
    revalidatePath('/admin/imported-loans');
    return { message: t('applied') };
  });
}

export async function requestOpeningCorrectionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'openingCorrection.request', idempotency: { form: fd, action: 'openingCorrection.request' } }, async (user, db) => {
    const t = await getTranslations('importedLoans');
    const amount = (k: string) => (str(fd, k).trim() === '' ? '0' : (() => {
      try { return parseRupees(str(fd, k)).toString(); } catch (e) {
        if (e instanceof MoneyParseError) throw new ValidationError(e.message, { [k]: e.message });
        throw e;
      }
    })());
    const r = await requestOpeningCorrection(db, user.actor, {
      loanId: str(fd, 'loanId'), direction: opt(fd, 'direction') ?? undefined, principalPaise: amount('principal'), interestPaise: amount('interest'),
      reason: str(fd, 'reason'),
    });
    revalidatePath(`/loans/${str(fd, 'loanId')}`);
    return { message: t('correction.raised', { ref: r.ref }) };
  });
}

export async function applyOpeningCorrectionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return gatedAction({ permission: 'openingCorrection.request', idempotency: { form: fd, action: 'openingCorrection.apply' } }, async (user, db) => {
    const t = await getTranslations('importedLoans');
    await completeOpeningCorrection(db, user.actor, { requestId: str(fd, 'requestId') });
    revalidatePath(`/loans/${str(fd, 'loanId')}`);
    return { message: t('correction.applied') };
  });
}
