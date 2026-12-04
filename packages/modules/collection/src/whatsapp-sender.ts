// Stage 11 · C — the WhatsApp Cloud API edge. WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID (+ WHATSAPP_BUSINESS_ACCOUNT_ID for
// template statuses); WHATSAPP_APP_SECRET signs the webhook. Without them there is no sender: everything stays with staff.
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface WhatsappSender {
  sendTemplate(i: { to: string; metaName: string; language: 'ta' | 'en'; params: string[] }): Promise<{ id: string }>;
  listTemplates(): Promise<{ name: string; language: string; status: string }[]>;
  /** A free text reply (only inside the 24-hour window). */
  sendText(i: { to: string; text: string }): Promise<{ id: string }>;
  /** A received photo / PDF / voice note. */
  downloadMedia(mediaId: string): Promise<{ bytes: Uint8Array; mime: string }>;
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
  async sendText(i: { to: string; text: string }) {
    const r = await this.call(`/${this.phoneNumberId}/messages`, { method: 'POST', body: JSON.stringify({ messaging_product: 'whatsapp', to: i.to, type: 'text', text: { body: i.text } }) });
    const id = (r.messages as { id?: string }[] | undefined)?.[0]?.id;
    if (!id) throw new WhatsappSendError('WhatsApp sent an unexpected answer.');
    return { id };
  }
  async downloadMedia(mediaId: string) {
    const meta = await this.call(`/${encodeURIComponent(mediaId)}`);
    if (typeof meta.url !== 'string' || !meta.url.startsWith('https://')) throw new WhatsappSendError('WhatsApp sent an unexpected answer.');
    const res = await fetch(meta.url, { headers: { authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new WhatsappSendError(`WhatsApp refused the file (${res.status}).`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > 10 * 1024 * 1024) throw new WhatsappSendError('The file is over 10 MB.');
    return { bytes, mime: typeof meta.mime_type === 'string' ? meta.mime_type.split(';')[0]! : 'application/octet-stream' };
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
  readonly texts: { to: string; text: string }[] = [];
  media = new Map<string, { bytes: Uint8Array; mime: string }>();
  async sendText(i: { to: string; text: string }) { this.texts.push(i); return { id: `wamid.TEXT${String(this.texts.length).padStart(10, '0')}` }; }
  async downloadMedia(mediaId: string) { const m = this.media.get(mediaId); if (!m) throw new WhatsappSendError('WhatsApp refused the file (404).'); return m; }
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
