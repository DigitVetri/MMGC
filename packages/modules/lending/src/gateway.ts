// Stage 11 · A — the payment gateway edge. Modules call the interface only; network calls never run inside a database
// transaction. Razorpay needs RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET (links) and RAZORPAY_WEBHOOK_SECRET (webhooks);
// without them there is no gateway and the screens say so. Secrets are never logged.
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface CreateLinkInput { amountPaise: bigint; referenceId: string; description: string; expireBy: Date; customer: { name: string; contact: string | null }; notes: Record<string, string> }
export interface PaymentGateway {
  readonly provider: string;
  createPaymentLink(input: CreateLinkInput): Promise<{ id: string; shortUrl: string }>;
  cancelPaymentLink(id: string): Promise<void>;
  refund(providerPaymentId: string, amountPaise: bigint, notes: Record<string, string>): Promise<{ id: string }>;
}
export class GatewayError extends Error {}

export class RazorpayGateway implements PaymentGateway {
  readonly provider = 'RAZORPAY';
  constructor(private readonly keyId: string, private readonly keySecret: string, private readonly base = 'https://api.razorpay.com/v1') {}
  private async call(path: string, body: unknown) {
    const res = await fetch(`${this.base}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}` },
      body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(15_000),
    });
    const json = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) throw new GatewayError(`The payment gateway refused (${res.status}).`);
    return json;
  }
  async createPaymentLink(i: CreateLinkInput) {
    const r = await this.call('/payment_links', {
      amount: Number(i.amountPaise), currency: 'INR', reference_id: i.referenceId, description: i.description, expire_by: Math.floor(i.expireBy.getTime() / 1000),
      customer: { name: i.customer.name, ...(i.customer.contact ? { contact: i.customer.contact } : {}) }, notify: { sms: false, email: false }, notes: i.notes,
    });
    if (typeof r.id !== 'string' || typeof r.short_url !== 'string') throw new GatewayError('The payment gateway sent an unexpected answer.');
    return { id: r.id, shortUrl: r.short_url };
  }
  async cancelPaymentLink(id: string) { await this.call(`/payment_links/${encodeURIComponent(id)}/cancel`, {}); }
  async refund(paymentId: string, amountPaise: bigint, notes: Record<string, string>) {
    const r = await this.call(`/payments/${encodeURIComponent(paymentId)}/refund`, { amount: Number(amountPaise), speed: 'normal', notes });
    if (typeof r.id !== 'string') throw new GatewayError('The payment gateway sent an unexpected answer.');
    return { id: r.id };
  }
}

/** Tests and the demo: links are made up; nothing leaves the machine. */
export class FakeGateway implements PaymentGateway {
  readonly provider = 'RAZORPAY';
  readonly created: CreateLinkInput[] = []; readonly cancelled: string[] = [];
  private n = 0;
  async createPaymentLink(i: CreateLinkInput) { this.created.push(i); this.n += 1; const id = `plink_fake${String(this.n).padStart(6, '0')}${i.referenceId.slice(0, 6)}`; return { id, shortUrl: `https://rzp.io/i/${id}` }; }
  async cancelPaymentLink(id: string) { this.cancelled.push(id); }
  readonly refunds: { paymentId: string; amountPaise: bigint }[] = [];
  failRefunds = false;
  async refund(paymentId: string, amountPaise: bigint) {
    if (this.failRefunds) throw new GatewayError('The payment gateway refused (400).');
    this.refunds.push({ paymentId, amountPaise }); return { id: `rfnd_fake${String(this.refunds.length).padStart(8, '0')}` };
  }
}

export function getPaymentGateway(): PaymentGateway | null {
  const { RAZORPAY_KEY_ID: id, RAZORPAY_KEY_SECRET: secret } = process.env;
  return id && secret ? new RazorpayGateway(id, secret) : null;
}

/** Razorpay's webhook signature: hex HMAC-SHA256 of the raw body with the webhook secret (constant-time compare). */
export function verifyRazorpaySignature(rawBody: string | Uint8Array, signature: string | null, secret: string | undefined): boolean {
  if (!signature || !secret || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const want = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(want, Buffer.from(signature, 'hex'));
}
