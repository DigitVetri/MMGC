// Stage 11 · C — the WhatsApp Cloud API edge. WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID (+ WHATSAPP_BUSINESS_ACCOUNT_ID for
// template statuses); WHATSAPP_APP_SECRET signs the webhook. Without them there is no sender: everything stays with staff.
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface WhatsappSender {
  sendTemplate(i: { to: string; metaName: string; language: 'ta' | 'en'; params: string[] }): Promise<{ id: string }>;
  listTemplates(): Promise<{ name: string; language: string; status: string }[]>;
}
export class WhatsappSendError extends Error {}

export class CloudApiSender implements WhatsappSender {
  constructor(private readonly token: string, private readonly phoneNumberId: string, private readonly wabaId: string | null, private readonly base = 'https://graph.facebook.com/v21.0') {}
  private async call(path: string, init: RequestInit = {}) {
    const res = await fetch(`${this.base}${path}`, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(15_000) });
    const json = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) throw new WhatsappSendError(`WhatsApp refused (${res.status}).`);
    return json;
  }
  async sendTemplate(i: { to: string; metaName: string; language: 'ta' | 'en'; params: string[] }) {
    const r = await this.call(`/${this.phoneNumberId}/messages`, { method: 'POST', body: JSON.stringify({
      messaging_product: 'whatsapp', to: i.to, type: 'template',
      template: { name: i.metaName, language: { code: i.language }, components: i.params.length ? [{ type: 'body', parameters: i.params.map((text) => ({ type: 'text', text })) }] : [] },
    }) });
    const id = (r.messages as { id?: string }[] | undefined)?.[0]?.id;
    if (!id) throw new WhatsappSendError('WhatsApp sent an unexpected answer.');
    return { id };
  }
  async listTemplates() {
    if (!this.wabaId) return [];
    const r = await this.call(`/${this.wabaId}/message_templates?limit=200&fields=name,language,status`);
    return ((r.data ?? []) as { name: string; language: string; status: string }[]).map((t) => ({ name: t.name, language: t.language, status: t.status }));
  }
}

export class FakeWhatsappSender implements WhatsappSender {
  readonly sent: { to: string; metaName: string; language: string; params: string[] }[] = [];
  templates: { name: string; language: string; status: string }[] = [];
  failFor = new Set<string>();
  async sendTemplate(i: { to: string; metaName: string; language: 'ta' | 'en'; params: string[] }) {
    if (this.failFor.has(i.to)) throw new WhatsappSendError('WhatsApp refused (400).');
    this.sent.push(i); return { id: `wamid.FAKE${String(this.sent.length).padStart(10, '0')}` };
  }
  async listTemplates() { return this.templates; }
}

export function getWhatsappSender(): WhatsappSender | null {
  const { WHATSAPP_TOKEN: token, WHATSAPP_PHONE_NUMBER_ID: phone, WHATSAPP_BUSINESS_ACCOUNT_ID: waba } = process.env;
  return token && phone ? new CloudApiSender(token, phone, waba ?? null) : null;
}

/** Meta's X-Hub-Signature-256: "sha256=" + hex HMAC-SHA256 of the raw body with the app secret. */
export function verifyMetaSignature(rawBody: string | Uint8Array, header: string | null, secret: string | undefined): boolean {
  const sig = header?.startsWith('sha256=') ? header.slice(7) : null;
  if (!sig || !secret || !/^[0-9a-f]{64}$/i.test(sig)) return false;
  return timingSafeEqual(createHmac('sha256', secret).update(rawBody).digest(), Buffer.from(sig, 'hex'));
}
