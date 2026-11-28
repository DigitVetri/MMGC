/*
 * The server side of the registration save, as a pure function (unit-tested). Everything that depends on the Aadhaar
 * Secure QR is derived from the server's own read of the QR text — never from the form:
 *  - no successful server read  → no QR status, no Aadhaar name, every phone UNCHECKED (a typed last 4 is kept);
 *  - successful read            → QR status, last 4, Aadhaar name, DOB and gender come from the QR; phones are matched
 *                                 against the QR's mobile hash; and if the name, address, pincode or care-of on the
 *                                 form differ from the QR, the QR is saved as UNVERIFIED (the record is then flagged).
 */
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
    input.aadhaarQr = { status: s.status === 'VERIFIED' && changed.length === 0 ? 'VERIFIED' : 'UNVERIFIED', scannedAt: now };
    input.aadhaarLast4 = s.aadhaarLast4;
    input.aadhaarName = s.name;
    if (s.dob) input.dob = s.dob;
    if (s.gender) input.gender = s.gender;
    // A typed full Aadhaar number stays (vault); registerCustomer rejects it if its last 4 differ from the QR's.
  }
  return input;
}
