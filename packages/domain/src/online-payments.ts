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
  const loanId = str(notes.loanId);
  return {
    event: str(b.event) ?? 'unknown',
    providerPaymentId: str(pay.id),
    amountPaise: typeof amt === 'number' && Number.isSafeInteger(amt) && amt > 0 ? BigInt(amt) : null,
    method: str(pay.method),
    capturedAt: typeof pay.created_at === 'number' ? new Date(pay.created_at * 1000) : null,
    providerLinkId: str(link.id),
    loanId: loanId && UUID.test(loanId) ? loanId : null,
  };
}

/** Whether an event is a payment the customer completed (the others are stored and ignored). */
export const isCapturedPaymentEvent = (event: string) => ['payment.captured', 'payment_link.paid', 'qr_code.credited'].includes(event);
