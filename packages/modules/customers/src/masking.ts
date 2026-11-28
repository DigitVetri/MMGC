/** "XXXXXX3210" — a phone for audit rows, timeline summaries and logs (never the full number there). */
export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  return `XXXXXX${d.slice(-4).padStart(4, 'X')}`;
}

/** "98XXXX3210" — a phone partly hidden for lists (the full number is shown only on the customer's own page). */
export function maskPhonePartial(phone: string): string {
  const d = phone.replace(/\D/g, '');
  if (d.length < 6) return maskPhone(d);
  return `${d.slice(0, 2)}${'X'.repeat(d.length - 6)}${d.slice(-4)}`;
}

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** "S. M." — a name reduced to initials (first grapheme of each word, so Tamil letters keep their vowel sign). */
export function maskNameToInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => `${segmenter.segment(w)[Symbol.iterator]().next().value?.segment.toUpperCase() ?? ''}.`)
    .join(' ');
}

/** 10-digit Indian mobiles (optionally +91 / 91 / 0 prefixed, spaces or dashes between digits) inside free text. */
const MOBILE_IN_TEXT = /(?<!\d)(?:\+?91[\s-]?|0)?[6-9](?:[\s-]?\d){9}(?!\d)/g;

/**
 * Replaces every mobile number in a typed reason with "XXXXXX3210" before it is stored, audited or put on the timeline
 * (the platform audit scrub covers Aadhaar and PAN; phones are T2's to remove).
 */
export function scrubPhones(text: string): string {
  return text.replace(MOBILE_IN_TEXT, (m) => maskPhone(m));
}
