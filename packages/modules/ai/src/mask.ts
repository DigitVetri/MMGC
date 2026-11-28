export type SampleKind = 'AUTO' | 'NAME' | 'PHONE' | 'AADHAAR' | 'PAN' | 'ACCOUNT' | 'AMOUNT' | 'DATE' | 'TEXT';

const DATE_RES = [
  /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/,
  /^\d{4}-\d{2}-\d{2}([ T].*)?$/,
  /^\d{1,2}[ -][A-Za-z]{3,9}[ -]\d{2,4}$/,
];
/** Up to 8 integer digits (bigger runs could be a phone or Aadhaar), optional Indian/Western grouping and decimals. */
const AMOUNT_RE = /^[₹]?\s*-?(\d{1,8}|\d{1,3}(,\d{2,3})+)(\.\d{1,2})?$/;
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
      if (DATE_RES.some((re) => re.test(v)) || AMOUNT_RE.test(v)) return v;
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
