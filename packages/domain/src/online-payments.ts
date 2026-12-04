// Stage 11 · A — online payments: the link rules (MMGC's choice, REQUIRED) and reading a gateway webhook body.
import { z } from 'zod';

/** onlinePayments.links (REQUIRED): what amount a link asks for and how long it stays open (DV 11.020 suggests 7 days). */
export const onlinePaymentLinksSchema = z.object({
  amount: z.enum(['DUE_NOW', 'STAFF_ENTERS']),
  validityDays: z.number().int().min(1).max(30),
}).strict();
export type OnlinePaymentLinks = z.infer<typeof onlinePaymentLinksSchema>;

export interface GatewayEventFacts {
  event: string;
  providerPaymentId: string | null;
  amountPaise: bigint | null;
  method: string | null;
  capturedAt: Date | null;
  providerLinkId: string | null;
  loanId: string | null;
  /** refund.* events */
  providerRefundId: string | null;
  refundPaymentId: string | null;
  /** payment.dispute.* events */
  dispute: { id: string; paymentId: string; amountPaise: bigint; reasonCode: string | null } | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

/**
 * The facts of a Razorpay webhook body (payment.captured, payment_link.paid, qr_code.credited): the payment id, amount
 * (paise, integer), method, capture time, link id and the loan id MMGC put in the notes. Nothing else is kept.
 */
export function razorpayEventFacts(body: unknown): GatewayEventFacts {
  const b = obj(body); const p = obj(b.payload);
  const pay = obj(obj(p.payment).entity); const link = obj(obj(p.payment_link).entity); const qr = obj(obj(p.qr_code).entity);
  const notes = { ...obj(qr.notes), ...obj(link.notes), ...obj(pay.notes) };
  const amt = pay.amount;
  const refund = obj(obj(p.refund).entity); const dispute = obj(obj(p.dispute).entity);
  const dAmt = dispute.amount;
  const loanId = str(notes.loanId);
  return {
    event: str(b.event) ?? 'unknown',
    providerPaymentId: str(pay.id),
    amountPaise: typeof amt === 'number' && Number.isSafeInteger(amt) && amt > 0 ? BigInt(amt) : null,
    method: str(pay.method),
    capturedAt: typeof pay.created_at === 'number' ? new Date(pay.created_at * 1000) : null,
    providerLinkId: str(link.id),
    loanId: loanId && UUID.test(loanId) ? loanId : null,
    providerRefundId: str(refund.id),
    refundPaymentId: str(refund.payment_id),
    dispute: str(dispute.id) && str(dispute.payment_id) && typeof dAmt === 'number' && Number.isSafeInteger(dAmt) && dAmt > 0
      ? { id: str(dispute.id)!, paymentId: str(dispute.payment_id)!, amountPaise: BigInt(dAmt), reasonCode: str(dispute.reason_code) } : null,
  };
}

/** Whether an event is a payment the customer completed (the others are stored and ignored). */
export const isCapturedPaymentEvent = (event: string) => ['payment.captured', 'payment_link.paid', 'qr_code.credited'].includes(event);

/** onlinePayments.refunds (REQUIRED): above this amount the OH or an MD decides a refund (else another Accounts person). */
export const onlineRefundsSchema = z.object({ ohAbovePaise: z.string().regex(/^\d{1,13}$/, 'Enter an amount.') }).strict();

/** A dispute event's status (payment.dispute.created / under_review / won / lost / closed). */
export function disputeStatusOf(event: string): 'OPEN' | 'UNDER_REVIEW' | 'WON' | 'LOST' | 'CLOSED' | null {
  const m: Record<string, 'OPEN' | 'UNDER_REVIEW' | 'WON' | 'LOST' | 'CLOSED'> = {
    'payment.dispute.created': 'OPEN', 'payment.dispute.under_review': 'UNDER_REVIEW', 'payment.dispute.action_required': 'OPEN',
    'payment.dispute.won': 'WON', 'payment.dispute.lost': 'LOST', 'payment.dispute.closed': 'CLOSED',
  };
  return m[event] ?? null;
}
