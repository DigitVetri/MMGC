import { normalizeMobile } from '@mmgc/domain';

/**
 * One search box for name / CID / S.No / phone. A mobile number becomes a phone search (the server matches its
 * lookup hash); everything else is text. Sent by POST only — never in the URL.
 */
export function customerSearchQuery(text: string): { q?: string; phone?: string } {
  const t = text.trim();
  if (t === '') return {};
  if (/^[+\d\s-]+$/.test(t) && normalizeMobile(t)) return { phone: t };
  return { q: t };
}
