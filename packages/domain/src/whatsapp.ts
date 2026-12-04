// Stage 11 · C — WhatsApp sending rules (DV 11.128–11.131): hours, daily cap, consent; Meta's numbered variables.
import { z } from 'zod';

/** whatsapp.consent (REQUIRED): who may get messages by the API. Unset → only customers whose consent is recorded. */
export const whatsappConsentSchema = z.object({ api: z.enum(['RECORDED_CONSENT_ONLY', 'ALL_WITH_WHATSAPP']) }).strict();
export type WhatsappConsent = z.infer<typeof whatsappConsentSchema>;

/** whatsapp.rules (DV 11.128–11.130): sending hours (IST, receipts any time) and messages a day per customer (receipts not counted). */
export const whatsappRulesSchema = z.object({ fromHour: z.number().int().min(0).max(23), toHour: z.number().int().min(1).max(24), perDay: z.number().int().min(1).max(10) }).strict()
  .refine((v) => v.fromHour < v.toHour, 'The hours must start before they end.');
export type WhatsappRules = z.infer<typeof whatsappRulesSchema>;

/** The IST hour of a moment. */
export const istHour = (now: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(now));

export function inSendWindow(now: Date, kind: string, rules: WhatsappRules): boolean {
  if (kind === 'RECEIPT') return true;
  const h = istHour(now);
  return h >= rules.fromHour && h < rules.toHour;
}

/** Whether the API may message this customer: an explicit "no" always stops it; under RECORDED_CONSENT_ONLY a "yes" is needed. */
export function consentAllows(setting: WhatsappConsent | null, latest: boolean | null): boolean {
  if (latest === false) return false;
  return (setting?.api ?? 'RECORDED_CONSENT_ONLY') === 'ALL_WITH_WHATSAPP' ? true : latest === true;
}

/** A template's {field} values in the order they appear — Meta's {{1}}, {{2}}, … */
export function templateParams(body: string, values: Record<string, string>): string[] {
  return [...body.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!.trim()).filter((f) => f in values).map((f) => values[f]!.replace(/\s*\n\s*/g, ' ').trim() || '—');
}

/** An Indian mobile as WhatsApp wants it (91 + 10 digits), or null. */
export function waNumber(phone: string | null | undefined): string | null {
  const d = (phone ?? '').replace(/\D/g, '');
  const ten = d.length === 12 && d.startsWith('91') ? d.slice(2) : d.length === 11 && d.startsWith('0') ? d.slice(1) : d;
  return /^[6-9]\d{9}$/.test(ten) ? `91${ten}` : null;
}

const RANK: Record<string, number> = { QUEUED: 0, SENT: 1, DELIVERED: 2, READ: 3 };
/** Statuses only move forward (a late "sent" after "delivered" is ignored); "failed" ends a message that has not been read. */
export function nextWhatsappStatus(current: string, reported: 'sent' | 'delivered' | 'read' | 'failed'): string | null {
  if (!(current in RANK)) return null;
  if (reported === 'failed') return current === 'READ' ? null : 'FAILED';
  const want = reported.toUpperCase();
  return RANK[want]! > RANK[current]! ? want : null;
}
