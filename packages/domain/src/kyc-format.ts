const strip = (s: string) => s.replace(/[\s-]+/g, '');

export const normaliseIfsc = (s: string) => strip(s).toUpperCase();
/** Indian bank branch code: 4 letters, a zero, then 6 letters or digits (e.g. SBIN0001234). */
export const isValidIfsc = (s: string) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(normaliseIfsc(s));

export const normalisePan = (s: string) => strip(s).toUpperCase();
/** Permanent Account Number: 5 letters, 4 digits, 1 letter (e.g. ABCPE1234F). */
export const isValidPan = (s: string) => /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(normalisePan(s));

export const normaliseAadhaar = (s: string) => strip(s);

// Verhoeff tables (dihedral group D5), used by UIDAI for the Aadhaar check digit.
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

function verhoeffValid(digits: string): boolean {
  let c = 0;
  const rev = digits.split('').reverse();
  for (let i = 0; i < rev.length; i++) c = D[c]![P[i % 8]![Number(rev[i])]!]!;
  return c === 0;
}

/** 12 digits, not starting with 0 or 1, with a valid Verhoeff check digit. Spaces and dashes are ignored. */
export function isValidAadhaar(s: string): boolean {
  const d = normaliseAadhaar(s);
  return /^[2-9]\d{11}$/.test(d) && verhoeffValid(d);
}

export const isValidPincode = (s: string) => /^[1-9]\d{5}$/.test(strip(s));
export const isValidBankAccount = (s: string) => /^\d{9,18}$/.test(strip(s));

const last4 = (s: string) => strip(s).slice(-4);

/** "XXXX XXXX 1234" — from the full number or just its last 4 digits. */
export function maskAadhaar(valueOrLast4: string): string {
  const l = last4(valueOrLast4);
  return `XXXX XXXX ${l.length === 4 ? l : 'XXXX'}`;
}

/** "XXXXXX234F" — from the full PAN or its last 4 characters. */
export function maskPan(valueOrLast4: string): string {
  const l = last4(valueOrLast4).toUpperCase();
  return `XXXXXX${l.length === 4 ? l : 'XXXX'}`;
}

/** "XXXX9012" — from the full account number or its last 4 digits. */
export function maskAccount(valueOrLast4: string): string {
  const l = last4(valueOrLast4);
  return `XXXX${l.length === 4 ? l : 'XXXX'}`;
}
