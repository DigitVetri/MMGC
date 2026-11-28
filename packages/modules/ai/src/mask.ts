export type SampleKind = 'AUTO' | 'NAME' | 'PHONE' | 'AADHAAR' | 'PAN' | 'ACCOUNT' | 'AMOUNT' | 'DATE' | 'TEXT';

const DATE_RES = [
  /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/,
  /^\d{4}-\d{2}-\d{2}([ T].*)?$/,
  /^\d{1,2}[ -][A-Za-z]{3,9}[ -]\d{2,4}$/,
];
/** A number written like money: optional ₹ / Rs / INR, plain digits or Western/Indian grouping, optional paise. */
const AMOUNT_RE = /^(₹|Rs\.?|INR)?\s*-?(\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?:,\d{2})*,\d{3})(\.\d{1,2})?$/i;
const INDIAN_GROUPING_RE = /^\d{1,2}(?:,\d{2})+,\d{3}$/;

/**
 * Kept as an amount: up to 8 integer digits, or a longer number only when it is clearly money (has ₹/Rs/INR, paise,
 * or Indian grouping such as 12,34,56,789). A bare run of 9+ digits could be a phone, Aadhaar or account number.
 */
function isAmount(v: string): boolean {
  const m = AMOUNT_RE.exec(v);
  if (!m) return false;
  const integer = m[2]!;
  if (integer.replace(/,/g, '').length <= 8) return true;
  return Boolean(m[1]) || Boolean(m[3]) || INDIAN_GROUPING_RE.test(integer);
}
const PAN_RE = /^[A-Za-z]{5}\d{4}[A-Za-z]$/;

const initials = (v: string) =>
  v
    .split(/[\s.]+/)
    .filter(Boolean)
    .map((w) => `${w[0]!.toUpperCase()}.`)
    .join(' ');

const digitsToX = (v: string) => v.replace(/\d/g, 'X');

/** Words become initials, digits become X, separators stay (shape is kept, content is not). One pass, so X is never re-read. */
const maskText = (v: string) => v.replace(/[\p{L}\p{M}]+|\d/gu, (m) => (/\d/.test(m) ? 'X' : `${m[0]!.toUpperCase()}.`));

/**
 * Masks one cell before it is shown to the AI (spec §1, AI privacy): names -> initials; digits of phone, Aadhaar,
 * PAN and account numbers -> X; amounts and dates kept. AUTO guesses the kind from the value (used before columns
 * are mapped).
 */
export function maskSample(value: string, kind: SampleKind = 'AUTO'): string {
  const v = value.trim();
  if (v === '') return '';
  switch (kind) {
    case 'NAME': return initials(v);
    case 'PHONE':
    case 'AADHAAR':
    case 'ACCOUNT': return digitsToX(v);
    case 'PAN': return v.replace(/[A-Za-z0-9]/g, 'X');
    case 'AMOUNT':
    case 'DATE': return v;
    case 'TEXT': return maskText(v);
    case 'AUTO': {
      if (DATE_RES.some((re) => re.test(v)) || isAmount(v)) return v;
      if (PAN_RE.test(v)) return 'X'.repeat(v.length);
      if (/^[\d\s-]+$/.test(v)) return digitsToX(v);
      if (/^[\p{L}\p{M}\s.]+$/u.test(v)) return initials(v);
      return maskText(v);
    }
  }
}

/** Masks each column's samples (AUTO) and keeps at most `perColumn` non-empty ones. */
export function maskSamples(samples: Record<string, string[]>, perColumn = 5): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [header, values] of Object.entries(samples)) {
    out[header] = values.map((x) => maskSample(String(x))).filter((x) => x !== '').slice(0, perColumn);
  }
  return out;
}

/** Digit runs (spaces/hyphens allowed inside) and PAN-shaped words inside free text. */
const DIGIT_RUN_RE = /\d(?:[\d -]*\d)?/g;
const PAN_WORD_RE = /\b[A-Za-z]{5}\d{4}[A-Za-z]\b/g;

/**
 * Masks the identifiers inside an issue message before it goes to the AI (defence in depth: callers already pass
 * masked examples). maskSample's rules are applied to every PAN-shaped word and to every digit run of 9 or more
 * digits (phone, Aadhaar, account); words, short numbers (row numbers, amounts) and punctuation are kept so the
 * explanation still makes sense.
 */
export function maskIssueExample(text: string): string {
  return text
    .replace(PAN_WORD_RE, (m) => maskSample(m, 'PAN'))
    .replace(DIGIT_RUN_RE, (m) => (m.replace(/\D/g, '').length >= 9 ? maskSample(m, 'AADHAAR') : m));
}
