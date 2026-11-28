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
