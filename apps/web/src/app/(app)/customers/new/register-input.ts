/*
 * The server side of the registration save, as a pure function (unit-tested). Everything that depends on the Aadhaar
 * Secure QR is derived from the server's own read of the QR text — never from the form:
 *  - no successful server read  → no QR status, no Aadhaar name, every phone UNCHECKED (a typed last 4 is kept);
 *  - successful read            → QR status, last 4, Aadhaar name, DOB and gender come from the QR; phones are matched
 *                                 against the QR's mobile hash; and if the name, address, pincode or care-of on the
 *                                 form differ from the QR, the QR is saved as UNVERIFIED (the record is then flagged).
 */
import { maskNameToInitials, type DuplicateCandidate, type DuplicateReason } from '@mmgc/customers';
import { normalizeMobile, type MobileMatchResult } from '@mmgc/domain';
import { ValidationError } from '@mmgc/platform';
import { qrDetailMismatches, type QrSummary } from './wizard-model';

export interface ServerQr {
  summary: QrSummary;
  matchMobile: (tenDigitMobile: string) => MobileMatchResult;
}

const str = (v: unknown) => (typeof v === 'string' ? v : null);

export function buildRegisterInput(payload: unknown, qr: ServerQr | null, now = new Date()): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new ValidationError('The form could not be read. Reload the page and try again.');
  }
  const input: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  delete input.aadhaarQr;
  input.aadhaarName = null;

  const phones = Array.isArray(input.phones) ? input.phones : [];
  const matchFor = (raw: unknown): MobileMatchResult => {
    if (!qr) return 'UNCHECKED';
    const m = normalizeMobile(String(raw ?? ''));
    if (!m) return 'UNCHECKED';
    return qr.summary.hasMobileHash ? qr.matchMobile(m) : 'NOT_IN_QR';
  };
  input.phones = phones.map((p: unknown) => {
    const phone = typeof p === 'object' && p !== null ? (p as Record<string, unknown>) : {};
    return { ...phone, aadhaarMatch: matchFor(phone.phone) };
  });

  if (qr) {
    const s = qr.summary;
    const changed = qrDetailMismatches(s, {
      fullName: str(input.fullName) ?? '', address: str(input.address) ?? '', pincode: str(input.pincode), careOf: str(input.careOf),
    });
    // A QR with only a year of birth: the typed date must be in that year, otherwise (or if unknown) not verified.
    let dobMatches = true;
    if (s.dob) input.dob = s.dob;
    else {
      const typed = str(input.dob);
      const typedYear = typed && /^\d{4}-\d{2}-\d{2}$/.test(typed) ? Number(typed.slice(0, 4)) : null;
      dobMatches = s.yearOfBirth != null && typedYear === s.yearOfBirth;
    }
    const verified = s.status === 'VERIFIED' && changed.length === 0 && dobMatches;
    input.aadhaarQr = { status: verified ? 'VERIFIED' : 'UNVERIFIED', scannedAt: now };
    input.aadhaarLast4 = s.aadhaarLast4;
    input.aadhaarName = s.name;
    if (s.gender) input.gender = s.gender;
    // A typed full Aadhaar number stays (vault); registerCustomer rejects it if its last 4 differ from the QR's.
  }
  return input;
}

/** What the save stores (idempotency result) when new duplicates appear: no full names — the wizard re-runs the check to show them. */
export interface DuplicateNotice {
  customerId: string;
  cid: string;
  initials: string;
  reasons: DuplicateReason[];
}

export function toDuplicateNotice(candidates: readonly DuplicateCandidate[]): DuplicateNotice[] {
  return candidates.map((c) => ({ customerId: c.customerId, cid: c.cid, initials: maskNameToInitials(c.fullName), reasons: c.reasons }));
}

/**
 * I9: the Aadhaar QR photo is kept as the customer's photo only when the registration is saved as VERIFIED (UIDAI
 * signature valid and the saved details match the QR). Returns the server's own decoded QR, never anything the browser
 * sent, or null.
 */
export function verifiedQrForPhoto<D>(input: Record<string, unknown>, read: { ok: true; decoded: D } | { ok: false } | null): D | null {
  const status = (input.aadhaarQr as { status?: unknown } | undefined)?.status;
  return status === 'VERIFIED' && read?.ok ? read.decoded : null;
}
