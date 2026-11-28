import { generateKeyPairSync } from 'node:crypto';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SYNTHETIC_OLD_XML_QR, TEST_QR_SIGNER_CERT_PATH, buildSecureQr, qrPng } from '@mmgc/kyc/testing';

vi.mock('server-only', () => ({}));
const { scanAadhaar } = await import('./scan');

afterEach(() => vi.unstubAllEnvs());
const withCert = () => vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', TEST_QR_SIGNER_CERT_PATH);

describe('scanAadhaar', () => {
  it('camera text, signed by the installed certificate → VERIFIED with the details and a JPEG photo', async () => {
    withCert();
    const { qrText } = await buildSecureQr();
    const r = await scanAadhaar({ qrText });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r).toMatchObject({ source: 'CAMERA', qrText, status: 'VERIFIED', unverifiedReason: null, photoFailed: false, mobileMatch: null });
    expect(r.data.name).toBe('Test Synthetic Person');
    expect(r.data.aadhaarLast4).toBe('1234');
    expect(r.photo?.mime).toBe('image/jpeg');
    const jpeg = Buffer.from(r.photo!.dataUrl.replace(/^data:image\/jpeg;base64,/, ''), 'base64');
    expect((await sharp(jpeg).metadata()).format).toBe('jpeg');
  });

  it('checks a typed mobile against the QR hash when one is sent', async () => {
    withCert();
    const { qrText } = await buildSecureQr({ mobile: '9876543210' });
    const same = await scanAadhaar({ qrText, mobile: '9876543210' });
    expect(same.ok && same.mobileMatch).toBe('MATCH');
    const other = await scanAadhaar({ qrText, mobile: '9123456780' });
    expect(other.ok && other.mobileMatch).toBe('NO_MATCH');
    const none = await scanAadhaar({ qrText: (await buildSecureQr({ mobile: null })).qrText, mobile: '9876543210' });
    expect(none.ok && none.mobileMatch).toBe('NOT_IN_QR');
  });

  it('no certificate installed → UNVERIFIED (NO_CERTIFICATE); a wrong signer → UNVERIFIED (BAD_SIGNATURE)', async () => {
    vi.stubEnv('AADHAAR_QR_CERT_PEM_PATH', '');
    const { qrText } = await buildSecureQr();
    const noCert = await scanAadhaar({ qrText });
    expect(noCert.ok && [noCert.status, noCert.unverifiedReason]).toEqual(['UNVERIFIED', 'NO_CERTIFICATE']);
    expect(noCert.ok && [noCert.photo, noCert.photoFailed]).toEqual([null, false]); // photo is never decoded unverified

    withCert();
    const wrongKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const forged = await scanAadhaar({ qrText: (await buildSecureQr({ privateKeyPem: wrongKey })).qrText });
    expect(forged.ok && [forged.status, forged.unverifiedReason]).toEqual(['UNVERIFIED', 'BAD_SIGNATURE']);
    expect(forged.ok && forged.photo).toBeNull();
  });

  it('old XML QR / other QR → a reason, and the text is never echoed back', async () => {
    const xml = await scanAadhaar({ qrText: SYNTHETIC_OLD_XML_QR });
    expect(xml).toEqual({ ok: false, source: 'CAMERA', reason: 'OLD_XML_QR' });
    expect(await scanAadhaar({ qrText: 'upi://pay?pa=test@bank' })).toEqual({ ok: false, source: 'CAMERA', reason: 'NOT_SECURE_QR' });
  });

  it('an unreadable photo does not block the scan', async () => {
    withCert();
    const { qrText } = await buildSecureQr({ photo: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]) });
    const r = await scanAadhaar({ qrText });
    expect(r.ok && [r.status, r.photo, r.photoFailed]).toEqual(['VERIFIED', null, true]);
  });

  it('uploaded image → reads the QR in it (source UPLOAD)', async () => {
    withCert();
    const { qrText } = await buildSecureQr();
    const r = await scanAadhaar({ file: { bytes: await qrPng(qrText), type: 'image/png' } });
    expect(r.ok && [r.source, r.status, r.qrText === qrText]).toEqual(['UPLOAD', 'VERIFIED', true]);
  });

  it('uploads without a QR, or of the wrong type → a reason', async () => {
    const blank = new Uint8Array(await sharp({ create: { width: 300, height: 200, channels: 3, background: '#ffffff' } }).png().toBuffer());
    expect(await scanAadhaar({ file: { bytes: blank, type: 'image/png' } })).toEqual({ ok: false, source: 'UPLOAD', reason: 'NO_QR_FOUND' });
    expect(await scanAadhaar({ file: { bytes: new TextEncoder().encode('hello'), type: 'text/plain' } }))
      .toEqual({ ok: false, source: 'UPLOAD', reason: 'UNSUPPORTED_TYPE' });
  });
});
