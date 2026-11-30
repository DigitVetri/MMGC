// Owner: T3. Pure helpers for document files and the fields read from them (no database).
import {
  isIsoDate, isValidBankAccount, isValidIfsc, isValidPan, isValidPincode, maskAccount, maskAadhaar, maskPan, nameSimilarity,
  normaliseIfsc, normalisePan, todayIST, NAME_MATCH_THRESHOLD, type DocumentType,
} from '@mmgc/domain';
import { DOCUMENT_SCHEMAS } from '@mmgc/ai';
import { ValidationError, scrubText } from '@mmgc/platform';

/** True when the first bytes are what the declared file type should start with (never trust the browser's type alone). */
export function fileLooksLike(bytes: Uint8Array, mime: string): boolean {
  const starts = (sig: readonly number[], at = 0) => sig.every((b, i) => bytes[at + i] === b);
  switch (mime) {
    case 'image/jpeg': return starts([0xff, 0xd8, 0xff]);
    case 'image/png': return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/webp': return starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8);
    case 'application/pdf': return starts([0x25, 0x50, 0x44, 0x46, 0x2d]);
    default: return false;
  }
}

/** The allowed type the bytes really are (JPEG, PNG, WebP, PDF), whatever the browser claimed; null for anything else. */
export function sniffDocumentMime(bytes: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf' | null {
  for (const m of ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const) if (fileLooksLike(bytes, m)) return m;
  return null;
}

/** A file name safe to show and to put in a Content-Disposition header: no paths, control characters or quotes. */
export function safeFileName(name: string | null | undefined): string | null {
  if (!name) return null;
  const base = name.split(/[\\/]/).pop() ?? '';
  // Minor 2 + m3: an e-Aadhaar or a passbook is often saved under its number; never keep an Aadhaar, PAN or account
  // number in the stored name (joined by _ or - too).
  // eslint-disable-next-line no-control-regex
  const clean = maskNumbersInText(scrubText(base.replace(/[\u0000-\u001f\u007f"]/g, ''))).trim().slice(0, 120);
  return clean || null;
}

const AADHAAR_RE = /(?<![0-9A-Za-z])\d{4}\s?\d{4}\s?\d{4}(?![0-9A-Za-z])/g;
const PAN_RE = /(?<![0-9A-Za-z])[A-Za-z]{5}\d{4}[A-Za-z](?![0-9A-Za-z])/g;
const LONG_DIGITS_RE = /\d(?:[\s-]?\d){8,17}/g;

/** Masks anything that looks like a full Aadhaar, PAN or account number inside free text. */
export function maskNumbersInText(s: string): string {
  return s
    .replace(AADHAAR_RE, (m) => maskAadhaar(m))
    .replace(PAN_RE, (m) => (isValidPan(m) ? maskPan(m) : m))
    .replace(LONG_DIGITS_RE, (m) => maskAccount(m.replace(/\D/g, '')));
}

/**
 * The copy of read fields that may be stored on a document (documents.extracted): last 4 / masked values only.
 * Full numbers go to the vault (storeKycSecret), never here.
 */
export function maskExtractedForStorage(fields: Record<string, string | null>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [k, raw] of Object.entries(fields)) {
    const v = raw === null ? null : raw.trim() || null;
    if (v === null) { out[k] = null; continue; }
    if (k === 'aadhaarLast4') {
      const digits = v.replace(/\D/g, '');
      out[k] = digits.length >= 4 ? digits.slice(-4) : null;
    } else if (k === 'pan') {
      out[k] = maskPan(v.replace(/[^A-Za-z0-9]/g, ''));
    } else if (k === 'accountNumber') {
      out[k] = maskAccount(v.replace(/\D/g, ''));
    } else {
      out[k] = maskNumbersInText(v);
    }
  }
  return out;
}

/** Field names a person can confirm for each document type (AI schema fields where the AI can read it). */
export function documentFieldNames(type: DocumentType): readonly string[] {
  switch (type) {
    case 'AADHAAR': return DOCUMENT_SCHEMAS.AADHAAR_CARD.fields;
    case 'PAN': return DOCUMENT_SCHEMAS.PAN_CARD.fields;
    case 'PASSBOOK': return DOCUMENT_SCHEMAS.PASSBOOK.fields;
    case 'CHEQUE': return DOCUMENT_SCHEMAS.CHEQUE.fields;
    case 'VOTER_ID': case 'DRIVING_LICENCE': case 'PASSPORT': return ['name', 'dob'];
    case 'PHOTO': case 'OTHER': return [];
    // Stage 3a: generated loan PDFs and payout proofs carry no fields a person confirms.
    case 'LOAN_AGREEMENT': case 'APPRAISAL_SLIP': case 'PAYOUT_RECEIPT': case 'PAYMENT_PROOF': return [];
  }
}

/** Below this an AI-read field is highlighted for the person to check (every field is still confirmed). */
export const LOW_CONFIDENCE = 0.8;

const MASKED_PAN = /^X{6}\d{3}[A-Z]$/;
const MASKED_ACCOUNT = /^X{4}\d{4}$/;

export interface VaultEntry {
  kind: 'PAN' | 'BANK_ACCOUNT';
  value: string;
  ifsc?: string | null;
  bankName?: string | null;
}

/**
 * Validates person-confirmed fields for a document type. Returns what may be stored on the document (masked) and the
 * full values that go to the vault. Throws ValidationError naming each bad field.
 */
export function prepareConfirmedFields(
  type: DocumentType,
  input: Record<string, unknown>,
): { stored: Record<string, string | null>; vault: VaultEntry[] } {
  const allowed = documentFieldNames(type);
  const errors: Record<string, string> = {};
  const clean: Record<string, string | null> = {};
  for (const [k, raw] of Object.entries(input)) {
    if (!allowed.includes(k)) { errors[k] = 'This field does not belong to this document.'; continue; }
    if (raw !== null && typeof raw !== 'string') { errors[k] = 'Enter text.'; continue; }
    const v = raw === null ? null : raw.trim() || null;
    if (v !== null && v.length > (k === 'address' ? 300 : 120)) { errors[k] = 'This is too long.'; continue; }
    clean[k] = v;
  }
  const set = (k: string, v: string | null) => { clean[k] = v; };
  for (const [k, v] of Object.entries(clean)) {
    if (v === null) continue;
    switch (k) {
      case 'dob':
        if (!isIsoDate(v) || v < '1900-01-01' || v > todayIST()) errors[k] = 'Enter the date of birth as a real past date.';
        break;
      case 'gender': {
        const g = ({ m: 'M', male: 'M', f: 'F', female: 'F', t: 'T', transgender: 'T' } as Record<string, string>)[v.toLowerCase()];
        if (g) set(k, g); else errors[k] = 'Enter M, F or T.';
        break;
      }
      case 'pincode':
        if (isValidPincode(v)) set(k, v.replace(/\s+/g, '')); else errors[k] = 'Enter a 6-digit pincode.';
        break;
      case 'aadhaarLast4': {
        const d = v.replace(/\D/g, '');
        if (d.length === 4 || d.length === 12) set(k, d.slice(-4)); else errors[k] = 'Enter the last 4 digits of the Aadhaar number.';
        break;
      }
      case 'pan':
        if (MASKED_PAN.test(v.toUpperCase())) set(k, v.toUpperCase());
        else if (isValidPan(v)) set(k, normalisePan(v));
        else errors[k] = 'Enter a valid PAN like ABCPE1234F.';
        break;
      case 'ifsc':
        if (isValidIfsc(v)) set(k, normaliseIfsc(v)); else errors[k] = 'Enter a valid IFSC like SBIN0001234.';
        break;
      case 'accountNumber': {
        const d = v.replace(/[\s-]+/g, '');
        if (MASKED_ACCOUNT.test(d.toUpperCase())) set(k, d.toUpperCase());
        else if (isValidBankAccount(d)) set(k, d);
        else errors[k] = 'Enter a bank account number of 9 to 18 digits.';
        break;
      }
    }
  }
  if (Object.keys(errors).length) throw new ValidationError('Please correct the highlighted fields.', errors);
  const vault: VaultEntry[] = [];
  if (clean.pan && !MASKED_PAN.test(clean.pan)) vault.push({ kind: 'PAN', value: clean.pan });
  if (clean.accountNumber && !MASKED_ACCOUNT.test(clean.accountNumber)) {
    vault.push({ kind: 'BANK_ACCOUNT', value: clean.accountNumber, ifsc: clean.ifsc ?? null, bankName: clean.bankName ?? null });
  }
  return { stored: maskExtractedForStorage(clean), vault };
}

/** The field holding the person's name on each document type. */
export const NAME_FIELD: Partial<Record<DocumentType, string>> = {
  AADHAAR: 'name', PAN: 'name', VOTER_ID: 'name', DRIVING_LICENCE: 'name', PASSPORT: 'name', PASSBOOK: 'accountHolderName', CHEQUE: 'accountHolderName',
};

export interface MismatchInput {
  /** Compared with the full name and the name on the Aadhaar only (a nickname is not an identity name). */
  customer: { fullName: string; aadhaarName: string | null; dob: string | null };
  documents: { type: DocumentType; extracted: Record<string, unknown> | null }[];
}

/**
 * Name / DOB mismatches between a customer's documents and the customer record (or, without a DOB on record, the
 * first document that has one). Returns codes like 'NAME:PAN', 'DOB:AADHAAR' (sorted, unique). Pure.
 */
export function findMismatches({ customer, documents }: MismatchInput): string[] {
  const names = [customer.fullName, customer.aadhaarName].filter((n): n is string => !!n?.trim());
  const out = new Set<string>();
  let refDob = customer.dob;
  for (const d of documents) {
    const ex = d.extracted ?? {};
    const nameKey = NAME_FIELD[d.type];
    const name = nameKey ? ex[nameKey] : null;
    if (typeof name === 'string' && name.trim() && !names.some((n) => nameSimilarity(n, name) >= NAME_MATCH_THRESHOLD)) out.add(`NAME:${d.type}`);
    const dob = ex.dob;
    if (typeof dob === 'string' && isIsoDate(dob)) {
      if (refDob === null) refDob = dob;
      else if (dob !== refDob) out.add(`DOB:${d.type}`);
    }
  }
  return [...out].sort();
}
