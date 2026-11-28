import { describe, expect, it } from 'vitest';
import { buildRegisterInput, type ServerQr } from './register-input';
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
});
