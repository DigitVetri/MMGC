import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_QR_SIGNER_CERT_PATH, buildSecureQr } from '@mmgc/kyc/testing';

vi.mock('server-only', () => ({}));

import { mobileMatch, readQr } from './qr';
import { buildRegisterInput } from './register-input';

// T7 wiring: T2's year-only DOB rule must work with what T1's decoder really returns (not a hand-made summary).
const saved = process.env.AADHAAR_QR_CERT_PEM_PATH;
beforeAll(() => { process.env.AADHAAR_QR_CERT_PEM_PATH = TEST_QR_SIGNER_CERT_PATH; });
afterAll(() => {
  if (saved === undefined) delete process.env.AADHAAR_QR_CERT_PEM_PATH;
  else process.env.AADHAAR_QR_CERT_PEM_PATH = saved;
});

async function saveWith(dobOnQr: string, typedDob: string | null) {
  const { qrText } = await buildSecureQr({ fields: { dob: dobOnQr } });
  const read = readQr(qrText);
  if (!read.ok) throw new Error(`QR not read: ${read.reason}`);
  const serverQr = { summary: read.summary, matchMobile: (m: string) => mobileMatch(read, m) };
  const payload = {
    fullName: read.summary.name, address: read.summary.address, pincode: read.summary.pincode, careOf: read.summary.careOf,
    dob: typedDob, phones: [],
  };
  return { read, input: buildRegisterInput(payload, serverQr) };
}

describe('readQr + buildRegisterInput with a real signed QR', () => {
  it('a year-only QR gives yearOfBirth; a typed DOB in that year stays VERIFIED and keeps the typed date', async () => {
    const { read, input } = await saveWith('1980', '1980-05-17');
    expect(read.ok && read.summary).toMatchObject({ status: 'VERIFIED', dob: null, yearOfBirth: 1980 });
    expect(input.aadhaarQr).toMatchObject({ status: 'VERIFIED' });
    expect(input.dob).toBe('1980-05-17');
  });

  it('a year-only QR with a typed DOB in another year (or none) is saved UNVERIFIED', async () => {
    expect((await saveWith('1980', '1981-05-17')).input.aadhaarQr).toMatchObject({ status: 'UNVERIFIED' });
    expect((await saveWith('1980', null)).input.aadhaarQr).toMatchObject({ status: 'UNVERIFIED' });
  });

  it('a full-date QR forces its own DOB', async () => {
    const { read, input } = await saveWith('17-05-1980', '1999-01-01');
    expect(read.ok && read.summary).toMatchObject({ dob: '1980-05-17', yearOfBirth: 1980 });
    expect(input).toMatchObject({ dob: '1980-05-17', aadhaarQr: { status: 'VERIFIED' } });
  });
});
