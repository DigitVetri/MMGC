import { describe, expect, it } from 'vitest';
import { buildRegisterInput, toDuplicateNotice, type ServerQr } from './register-input';
import type { QrSummary } from './wizard-model';

const SUMMARY: QrSummary = {
  status: 'VERIFIED', name: 'Kumar Ramasamy', dob: '1980-05-17', gender: 'MALE', careOf: 'S/O Ramasamy',
  address: '12, Gandhi Street, Coimbatore', pincode: '641001', aadhaarLast4: '9876', hasMobileHash: true,
};
const qr = (over: Partial<QrSummary> = {}, match: 'MATCH' | 'NO_MATCH' = 'MATCH'): ServerQr => ({
  summary: { ...SUMMARY, ...over }, matchMobile: () => match,
});
const payload = (over: Record<string, unknown> = {}) => ({
  fullName: 'Kumar Ramasamy', aadhaarName: 'FORGED', aadhaarLast4: '1111', dob: '1999-09-09', gender: 'FEMALE',
  address: '12, Gandhi Street, Coimbatore', pincode: '641001', careOf: 'S/O Ramasamy',
  aadhaarQr: { status: 'VERIFIED', scannedAt: '2026-01-01T00:00:00Z' },
  phones: [{ phone: '9876543210', isPrimary: true, whatsapp: true, aadhaarMatch: 'MATCH' }],
  ...over,
});

describe('buildRegisterInput (server side of the save)', () => {
  it('without a server-read QR: no QR status, no Aadhaar name, every phone UNCHECKED; a typed last 4 is kept', () => {
    const r = buildRegisterInput(payload(), null);
    expect(r.aadhaarQr).toBeUndefined();
    expect(r.aadhaarName).toBeNull();
    expect(r.aadhaarLast4).toBe('1111');
    expect(r.dob).toBe('1999-09-09');
    expect(r.phones).toEqual([{ phone: '9876543210', isPrimary: true, whatsapp: true, aadhaarMatch: 'UNCHECKED' }]);
  });

  it('with a verified QR: identity fields come from the QR, phones are matched on the server', () => {
    const r = buildRegisterInput(payload(), qr());
    expect(r).toMatchObject({ aadhaarLast4: '9876', aadhaarName: 'Kumar Ramasamy', dob: '1980-05-17', gender: 'MALE' });
    expect(r.aadhaarQr).toMatchObject({ status: 'VERIFIED' });
    expect((r.phones as { aadhaarMatch: string }[])[0]!.aadhaarMatch).toBe('MATCH');
    expect((buildRegisterInput(payload(), qr({ hasMobileHash: false })).phones as { aadhaarMatch: string }[])[0]!.aadhaarMatch).toBe('NOT_IN_QR');
  });

  it('a verified QR whose name, address, pincode or care-of was changed is saved as UNVERIFIED', () => {
    expect(buildRegisterInput(payload({ address: '  12, gandhi   street, COIMBATORE ' }), qr()).aadhaarQr).toMatchObject({ status: 'VERIFIED' });
    for (const over of [{ fullName: 'Kumar R' }, { address: '99 Other Road' }, { pincode: '641002' }, { careOf: 'W/O Someone' }]) {
      expect(buildRegisterInput(payload(over), qr()).aadhaarQr, JSON.stringify(over)).toMatchObject({ status: 'UNVERIFIED' });
    }
    expect(buildRegisterInput(payload(), qr({ status: 'UNVERIFIED' })).aadhaarQr).toMatchObject({ status: 'UNVERIFIED' });
  });

  it('rejects a payload that is not an object', () => {
    expect(() => buildRegisterInput([], null)).toThrow();
    expect(() => buildRegisterInput('x', null)).toThrow();
  });

  it('a QR with only a year of birth stays VERIFIED only when the typed DOB has that year', () => {
    const yearOnly = (y: number | null) => qr({ dob: null, yearOfBirth: y });
    const same = buildRegisterInput(payload({ dob: '1980-05-17' }), yearOnly(1980));
    expect(same.aadhaarQr).toMatchObject({ status: 'VERIFIED' });
    expect(same.dob).toBe('1980-05-17');
    expect(buildRegisterInput(payload({ dob: '1981-05-17' }), yearOnly(1980)).aadhaarQr).toMatchObject({ status: 'UNVERIFIED' });
    expect(buildRegisterInput(payload({ dob: null }), yearOnly(1980)).aadhaarQr).toMatchObject({ status: 'UNVERIFIED' });
    expect(buildRegisterInput(payload({ dob: '1980-05-17' }), yearOnly(null)).aadhaarQr).toMatchObject({ status: 'UNVERIFIED' });
  });
});

describe('toDuplicateNotice (stored as the idempotent action result)', () => {
  it('keeps only ids, CIDs, initials and reasons — never full names', () => {
    const n = toDuplicateNotice([{ customerId: 'c1', cid: 'CID0001', fullName: 'Selvi Murugan', sameBranch: true, reasons: ['SAME_PHONE'], nameScore: 0.9 }]);
    expect(n).toEqual([{ customerId: 'c1', cid: 'CID0001', initials: 'S. M.', reasons: ['SAME_PHONE'] }]);
    expect(JSON.stringify(n)).not.toContain('Selvi');
  });
});

describe('verifiedQrForPhoto (I9)', () => {
  it('keeps the QR photo only for a registration saved as VERIFIED, from the server read', async () => {
    const { verifiedQrForPhoto } = await import('./register-input');
    const decoded = { photoJp2: new Uint8Array([1]) };
    expect(verifiedQrForPhoto({ aadhaarQr: { status: 'VERIFIED' } }, { ok: true, decoded })).toBe(decoded);
    expect(verifiedQrForPhoto({ aadhaarQr: { status: 'UNVERIFIED' } }, { ok: true, decoded })).toBeNull();
    expect(verifiedQrForPhoto({}, { ok: true, decoded })).toBeNull();
    expect(verifiedQrForPhoto({ aadhaarQr: { status: 'VERIFIED' } }, { ok: false })).toBeNull();
    expect(verifiedQrForPhoto({ aadhaarQr: { status: 'VERIFIED' } }, null)).toBeNull();
  });
});
