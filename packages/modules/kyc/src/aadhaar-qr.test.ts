import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AadhaarQrError, decodeSecureQr, matchAadhaarMobile, readAadhaarQr, uidaiCertificates, verifySecureQrSignature,
} from './aadhaar-qr';
import {
  SYNTHETIC_FIELDS, SYNTHETIC_OLD_XML_QR, TEST_QR_SIGNER_CERT_PATH, TEST_QR_SIGNER_CERT_PEM, buildSecureQr, bytesToBigDecimal,
  payloadToQrText,
} from './testing';

const CERTS = [TEST_QR_SIGNER_CERT_PEM];

/** The QR text of the same compressed stream with its last 20 bytes missing (header intact). */
function truncatedStream(qrText: string): string {
  let hex = BigInt(qrText).toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const bytes = Buffer.from(hex, 'hex');
  return bytesToBigDecimal(bytes.subarray(0, bytes.length - 20));
}

describe('decodeSecureQr — V2 layout', () => {
  it('reads every text field, the photo, the mobile hash and the signature split', async () => {
    const qr = await buildSecureQr();
    const d = decodeSecureQr(qr.qrText);
    expect(d.data).toEqual({
      version: 'V2',
      referenceId: SYNTHETIC_FIELDS.referenceId,
      aadhaarLast4: '1234',
      name: 'Test Synthetic Person',
      dob: '1985-08-15',
      yearOfBirth: 1985,
      gender: 'F',
      careOf: 'D/O: Test Synthetic Parent',
      house: '12A',
      street: 'First Test Street',
      landmark: 'Near Test Temple',
      location: 'Test Nagar',
      vtc: 'Coimbatore',
      postOffice: 'Test Nagar',
      subDistrict: 'Coimbatore North',
      district: 'Coimbatore',
      state: 'Tamil Nadu',
      pincode: '641001',
      address: '12A, First Test Street, Near Test Temple, Test Nagar, Coimbatore, Coimbatore North, Tamil Nadu - 641001',
      hasMobileHash: true,
      hasEmailHash: false,
    });
    expect(Buffer.from(d.photoJp2!)).toEqual(Buffer.from(qr.photo!));
    expect(d.mobileHashHex).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.from(d.signedBytes)).toEqual(Buffer.from(qr.signedBytes));
    expect(d.signature).toHaveLength(256);
    expect(Buffer.from(d.signature)).toEqual(Buffer.from(qr.signature));
  });

  it('accepts zlib as well as gzip compression', async () => {
    const qr = await buildSecureQr({ compression: 'zlib' });
    expect(decodeSecureQr(qr.qrText).data.name).toBe('Test Synthetic Person');
  });

  it('splits email and mobile hashes when both are present (indicator 3: email, then mobile, then signature)', async () => {
    const both = await buildSecureQr({ email: 'test@example.invalid' });
    const d = decodeSecureQr(both.qrText);
    expect(d.data.hasEmailHash).toBe(true);
    expect(d.data.hasMobileHash).toBe(true);
    expect(Buffer.from(d.photoJp2!)).toEqual(Buffer.from(both.photo!));
    expect(matchAadhaarMobile('9876543210', d)).toBe('MATCH');
  });

  it('email only (indicator 1): no mobile hash', async () => {
    const d = decodeSecureQr((await buildSecureQr({ email: 'test@example.invalid', mobile: null })).qrText);
    expect(d.data.hasEmailHash).toBe(true);
    expect(d.data.hasMobileHash).toBe(false);
    expect(d.mobileHashHex).toBeNull();
  });

  it('no photo → photoJp2 null', async () => {
    const d = decodeSecureQr((await buildSecureQr({ photo: null, mobile: null })).qrText);
    expect(d.photoJp2).toBeNull();
  });

  it('a photo containing 0xFF bytes is not split into fields', async () => {
    const photo = new Uint8Array([0xff, 0x4f, 0xff, 0x51, 0xff, 0xff, 1, 2, 3, 0xff]);
    const d = decodeSecureQr((await buildSecureQr({ photo })).qrText);
    expect(Buffer.from(d.photoJp2!)).toEqual(Buffer.from(photo));
    expect(d.data.pincode).toBe('641001');
  });

  it('dates: DD/MM/YYYY accepted; impossible or year-only dates → null', async () => {
    const slash = decodeSecureQr((await buildSecureQr({ fields: { dob: '01/02/1990' } })).qrText);
    expect(slash.data.dob).toBe('1990-02-01');
    for (const dob of ['31-02-1990', '1990', '']) {
      expect(decodeSecureQr((await buildSecureQr({ fields: { dob } })).qrText).data.dob).toBeNull();
    }
  });

  it('year of birth: from a full date, or from a year-only DOB (UIDAI prints only the year for some residents)', async () => {
    const full = decodeSecureQr((await buildSecureQr({ fields: { dob: '17-05-1980' } })).qrText).data;
    expect(full).toMatchObject({ dob: '1980-05-17', yearOfBirth: 1980 });
    const yearOnly = decodeSecureQr((await buildSecureQr({ fields: { dob: '1980' } })).qrText).data;
    expect(yearOnly).toMatchObject({ dob: null, yearOfBirth: 1980 });
    for (const dob of ['', '31-02-1990', '0000', '19800', 'abcd', '2999']) {
      expect(decodeSecureQr((await buildSecureQr({ fields: { dob } })).qrText).data.yearOfBirth, dob).toBeNull();
    }
  });

  it('gender: M / F / T, anything else → null; address skips empty and repeated parts', async () => {
    const d = decodeSecureQr((await buildSecureQr({
      fields: { gender: 'X', landmark: '', street: '', location: 'Coimbatore', subDistrict: 'coimbatore' },
    })).qrText);
    expect(d.data.gender).toBeNull();
    expect(d.data.address).toBe('12A, Coimbatore, Test Nagar, Tamil Nadu - 641001');
    expect(decodeSecureQr((await buildSecureQr({ fields: { gender: 'M' } })).qrText).data.gender).toBe('M');
    expect(decodeSecureQr((await buildSecureQr({ fields: { gender: 'T' } })).qrText).data.gender).toBe('T');
  });
});

describe('decodeSecureQr — versions and text encoding', () => {
  it('accepts only V2 and the unversioned layout; any other version → CORRUPT', async () => {
    for (const version of ['V3', 'V4', 'V1']) {
      expect(readAadhaarQr((await buildSecureQr({ version })).qrText, { certificatesPem: CERTS })).toEqual({ ok: false, reason: 'CORRUPT' });
    }
  });

  it('decodes fields as ISO-8859-1, like UIDAI reference readers', async () => {
    const qr = await buildSecureQr({ fields: { name: 'Test Sé Person' } }); // builder writes ISO-8859-1 (é = 0xE9)
    expect(Buffer.from(qr.signedBytes).includes(Buffer.from([0x53, 0xe9, 0x20]))).toBe(true);
    const d = decodeSecureQr(qr.qrText);
    expect(d.data.name).toBe('Test Sé Person');
    expect(verifySecureQrSignature(d, CERTS)).toBe('VALID');
  });
});

describe('decodeSecureQr — oldest (unversioned) secure layout', () => {
  it('reads the 16 fields that start with the email/mobile indicator, then the photo', async () => {
    const qr = await buildSecureQr({ version: null });
    const d = decodeSecureQr(qr.qrText);
    expect(d.data.version).toBeNull();
    expect(d.data.referenceId).toBe(SYNTHETIC_FIELDS.referenceId);
    expect(d.data.vtc).toBe('Coimbatore');
    expect(Buffer.from(d.photoJp2!)).toEqual(Buffer.from(qr.photo!));
    expect(verifySecureQrSignature(d, CERTS)).toBe('VALID');
  });
});

describe('decodeSecureQr — malformed input throws AadhaarQrError with a code (never the data)', () => {
  const code = (text: string) => {
    try {
      decodeSecureQr(text);
      return 'no error';
    } catch (e) {
      expect(e).toBeInstanceOf(AadhaarQrError);
      expect((e as Error).message).not.toMatch(/\d{6,}/);
      return (e as AadhaarQrError).code;
    }
  };
  it('classifies the input', async () => {
    expect(code('hello world')).toBe('NOT_SECURE_QR');
    expect(code('')).toBe('NOT_SECURE_QR');
    expect(code('9876543210')).toBe('NOT_SECURE_QR'); // a number that is not compressed data
    expect(code(SYNTHETIC_OLD_XML_QR)).toBe('OLD_XML_QR');
    expect(code(`  ${SYNTHETIC_OLD_XML_QR.replace('<?xml version="1.0" encoding="UTF-8"?>', '')}`)).toBe('OLD_XML_QR');
    expect(code('1'.repeat(30_000))).toBe('NOT_SECURE_QR'); // far larger than any QR can hold
    const qr = await buildSecureQr();
    expect(code(truncatedStream(qr.qrText))).toBe('CORRUPT'); // the compressed stream is cut short
    expect(code(payloadToQrText(new Uint8Array(100)))).toBe('CORRUPT'); // too short for a signature
    expect(code(payloadToQrText(new Uint8Array([...Buffer.from('7\xffonly two fields'), ...new Uint8Array(256)])))).toBe('CORRUPT');
  });
});

describe('verifySecureQrSignature', () => {
  it('valid signature with the configured certificate → VALID', async () => {
    const d = decodeSecureQr((await buildSecureQr()).qrText);
    expect(verifySecureQrSignature(d, CERTS)).toBe('VALID');
  });

  it('accepts a bare public key PEM and tries every certificate (rotation)', async () => {
    const d = decodeSecureQr((await buildSecureQr()).qrText);
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const spki = new X509Certificate(TEST_QR_SIGNER_CERT_PEM).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(verifySecureQrSignature(d, [other, spki])).toBe('VALID');
  });

  it('one changed byte anywhere (text, photo, hash, signature) → never VALID', async () => {
    const qr = await buildSecureQr();
    const photoAt = Buffer.from(qr.payload).indexOf(Buffer.from(qr.photo!)) + 20;
    for (const at of [0, 1, 3, 40, photoAt, qr.signedBytes.length - 1, qr.payload.length - 1]) {
      const tampered = new Uint8Array(qr.payload);
      tampered[at] = tampered[at]! ^ 0x01;
      const r = readAadhaarQr(payloadToQrText(tampered), { certificatesPem: CERTS });
      expect(r.ok ? r.signature : r.reason, `byte ${at}`).not.toBe('VALID');
    }
    // a change inside a text field still decodes, and is rejected by the signature
    const tampered = new Uint8Array(qr.payload);
    tampered[40] = tampered[40]! ^ 0x01;
    expect(verifySecureQrSignature(decodeSecureQr(payloadToQrText(tampered)), CERTS)).toBe('INVALID');
  });

  it('a name changed in the data → INVALID', async () => {
    const qr = await buildSecureQr();
    const at = Buffer.from(qr.payload).indexOf('Synthetic');
    const tampered = Buffer.from(qr.payload);
    tampered.write('Synthetix', at, 'utf8');
    expect(verifySecureQrSignature(decodeSecureQr(payloadToQrText(tampered)), CERTS)).toBe('INVALID');
  });

  it('signed with a different key → INVALID', async () => {
    const wrong = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const d = decodeSecureQr((await buildSecureQr({ privateKeyPem: wrong })).qrText);
    expect(verifySecureQrSignature(d, CERTS)).toBe('INVALID');
  });

  it('no certificates, or unusable ones → INVALID (never throws)', async () => {
    const d = decodeSecureQr((await buildSecureQr()).qrText);
    expect(verifySecureQrSignature(d, [])).toBe('INVALID');
    expect(verifySecureQrSignature(d, ['not a pem', '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'])).toBe('INVALID');
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(verifySecureQrSignature(d, [ec])).toBe('INVALID');
  });
});

describe('uidaiCertificates — from AADHAAR_QR_CERT_PEM_PATH (ops installs the UIDAI file; nothing is downloaded)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('unset → no certificates', () => {
    vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', '');
    expect(uidaiCertificates()).toEqual([]);
  });

  it('reads PEM files and DER (.cer) files; several paths separated by commas; missing files are skipped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mmgc-cert-'));
    const der = join(dir, 'uidai_offline_publickey.cer');
    writeFileSync(der, new X509Certificate(TEST_QR_SIGNER_CERT_PEM).raw);
    const twoInOne = join(dir, 'bundle.pem');
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    writeFileSync(twoInOne, `${other}\n${TEST_QR_SIGNER_CERT_PEM}`);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', `${der}, ${join(dir, 'missing.pem')},${twoInOne}`);
    const certs = uidaiCertificates();
    expect(certs).toHaveLength(3);
    expect(certs.every((c) => c.startsWith('-----BEGIN '))).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    const d = decodeSecureQr((await buildSecureQr()).qrText);
    expect(verifySecureQrSignature(d, [certs[0]!])).toBe('VALID'); // the DER certificate
  });

  it('in production the committed TEST signer key is never trusted — as a certificate, renamed DER, or a bare public key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mmgc-cert-'));
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const real = join(dir, 'uidai.pem');
    writeFileSync(real, other);
    const der = join(dir, 'renamed.cer');
    writeFileSync(der, new X509Certificate(TEST_QR_SIGNER_CERT_PEM).raw);
    const spki = join(dir, 'public.pem');
    writeFileSync(spki, new X509Certificate(TEST_QR_SIGNER_CERT_PEM).publicKey.export({ type: 'spki', format: 'pem' }).toString());
    const pkcs1 = join(dir, 'rsa-public.pem');
    writeFileSync(pkcs1, new X509Certificate(TEST_QR_SIGNER_CERT_PEM).publicKey.export({ type: 'pkcs1', format: 'pem' }).toString());
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('AADHAAR_QR_TEST_SIGNER', 'allow'); // no opt-in exists: ignored
    vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', [TEST_QR_SIGNER_CERT_PATH, der, spki, pkcs1, real].join(','));
    expect(uidaiCertificates()).toEqual([other.trim()]);
    expect(uidaiCertificates()).toEqual([other.trim()]);
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
    vi.stubEnv('NODE_ENV', 'test');
    expect(uidaiCertificates()).toHaveLength(5); // unit tests may use it
  });

  it('parsed certificates are cached by path + modification time; a replaced file is picked up', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mmgc-cert-'));
    const file = join(dir, 'uidai.pem');
    const k1 = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    writeFileSync(file, k1);
    vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', file);
    expect(uidaiCertificates()).toEqual([k1.trim()]);
    const later = new Date(Date.now() + 5_000);
    writeFileSync(file, TEST_QR_SIGNER_CERT_PEM);
    utimesSync(file, later, later);
    expect(uidaiCertificates()).toEqual([TEST_QR_SIGNER_CERT_PEM.trim()]);
  });

  it('a missing file is warned about once, not on every scan', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', join(tmpdir(), `mmgc-missing-${Date.now()}.pem`));
    uidaiCertificates();
    uidaiCertificates();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('readAadhaarQr uses the configured certificates by default', async () => {
    vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', TEST_QR_SIGNER_CERT_PATH);
    const r = readAadhaarQr((await buildSecureQr()).qrText);
    expect(r.ok && r.signature).toBe('VALID');
  });
});

describe('readAadhaarQr — never throws', () => {
  it('ok + VALID / INVALID, or ok:false with a reason', async () => {
    const qr = await buildSecureQr();
    const good = readAadhaarQr(qr.qrText, { certificatesPem: CERTS });
    expect(good.ok && good.signature).toBe('VALID');
    expect(good.ok && good.decoded.data.aadhaarLast4).toBe('1234');

    const unsigned = readAadhaarQr(qr.qrText, { certificatesPem: [] });
    expect(unsigned.ok && unsigned.signature).toBe('INVALID');

    expect(readAadhaarQr(SYNTHETIC_OLD_XML_QR)).toEqual({ ok: false, reason: 'OLD_XML_QR' });
    expect(readAadhaarQr('https://example.invalid/not-aadhaar')).toEqual({ ok: false, reason: 'NOT_SECURE_QR' });
    expect(readAadhaarQr(truncatedStream(qr.qrText))).toEqual({ ok: false, reason: 'CORRUPT' });
    expect(readAadhaarQr(undefined as unknown as string)).toEqual({ ok: false, reason: 'NOT_SECURE_QR' });
  });

  it('bytesToBigDecimal round-trips through the decoder (big decimal → bytes)', async () => {
    const qr = await buildSecureQr();
    expect(bytesToBigDecimal(Buffer.from(BigInt(qr.qrText).toString(16), 'hex'))).toBe(qr.qrText);
  });
});

describe('matchAadhaarMobile — SHA-256 repeated N times, N = last Aadhaar digit (referenceId[3]); 0 and 1 → once', () => {
  it('MATCH for the registered mobile, NO_MATCH for another', async () => {
    const d = decodeSecureQr((await buildSecureQr()).qrText); // last digit 4 → hashed 4 times
    expect(matchAadhaarMobile('9876543210', d)).toBe('MATCH');
    expect(matchAadhaarMobile('9876543211', d)).toBe('NO_MATCH');
  });

  it('accepts +91 / spaces / leading 0; rejects malformed numbers as NO_MATCH', async () => {
    const d = decodeSecureQr((await buildSecureQr()).qrText);
    expect(matchAadhaarMobile('+91 98765 43210', d)).toBe('MATCH');
    expect(matchAadhaarMobile('09876543210', d)).toBe('MATCH');
    expect(matchAadhaarMobile('98765', d)).toBe('NO_MATCH');
  });

  it.each([
    ['0', 1], ['1', 1], ['2', 2], ['9', 9],
  ])('last digit %s → %i rounds', async (digit) => {
    const referenceId = `123${digit}20261128103000123`;
    const d = decodeSecureQr((await buildSecureQr({ fields: { referenceId } })).qrText);
    expect(d.data.aadhaarLast4).toBe(`123${digit}`);
    expect(matchAadhaarMobile('9876543210', d)).toBe('MATCH');
  });

  it('rounds really differ: a hash made with the wrong round count does not match', async () => {
    const d = decodeSecureQr((await buildSecureQr({ fields: { referenceId: '123320261128103000123' } })).qrText);
    const once = decodeSecureQr((await buildSecureQr({ fields: { referenceId: '123120261128103000123' } })).qrText);
    expect(d.mobileHashHex).not.toBe(once.mobileHashHex);
  });

  it('known answer: last Aadhaar digit 3 → sha256 hex applied 3 times (reference id ends in 5, not 3)', async () => {
    const d = decodeSecureQr((await buildSecureQr({ fields: { referenceId: '123320261128103000125' } })).qrText);
    expect(d.mobileHashHex).toBe('452731fff430ee488fd77e6e17633f84a0555369e17d7b1f6182ed2399473439');
    expect(matchAadhaarMobile('9876543210', d)).toBe('MATCH');
  });

  it('NOT_IN_QR when the QR carries no mobile hash', async () => {
    const d = decodeSecureQr((await buildSecureQr({ mobile: null })).qrText);
    expect(matchAadhaarMobile('9876543210', d)).toBe('NOT_IN_QR');
  });
});
