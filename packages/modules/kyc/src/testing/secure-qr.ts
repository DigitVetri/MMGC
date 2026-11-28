/**
 * TEST ONLY — builds synthetic UIDAI-style Secure QR payloads signed with a throwaway key, so tests never need real
 * Aadhaar data or UIDAI's private key. The layout mirrors the decoder in ../aadhaar-qr.ts (see the spec notes there).
 * The bundled key pair in ./fixtures is a self-signed test certificate ("MMGC-360 TEST ONLY"); it is never trusted
 * outside tests (the app trusts only the certificate files named by AADHAAR_QR_CERT_PEM_PATH).
 */
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { deflateSync, gzipSync } from 'node:zlib';

const FIXTURES = new URL('./fixtures/', import.meta.url);
/** Path of the synthetic signer's X.509 certificate (PEM) — point AADHAAR_QR_CERT_PEM_PATH here in E2E. */
export const TEST_QR_SIGNER_CERT_PATH = fileURLToPath(new URL('test-qr-signer.cert.pem', FIXTURES));
export const TEST_QR_SIGNER_CERT_PEM = readFileSync(TEST_QR_SIGNER_CERT_PATH, 'utf8');
export const TEST_QR_SIGNER_KEY_PEM = readFileSync(fileURLToPath(new URL('test-qr-signer.key.pem', FIXTURES)), 'utf8');

export interface SyntheticQrFields {
  referenceId: string;
  name: string;
  /** As printed in the QR: DD-MM-YYYY. */
  dob: string;
  gender: string;
  careOf: string;
  district: string;
  landmark: string;
  house: string;
  location: string;
  pincode: string;
  postOffice: string;
  state: string;
  street: string;
  subDistrict: string;
  vtc: string;
  /** V2 only: last 4 digits of the registered mobile. */
  mobileLast4: string;
}

/** Obviously synthetic person (no real Aadhaar data). */
export const SYNTHETIC_FIELDS: SyntheticQrFields = {
  referenceId: '123420261128103000123',
  name: 'Test Synthetic Person',
  dob: '15-08-1985',
  gender: 'F',
  careOf: 'D/O: Test Synthetic Parent',
  district: 'Coimbatore',
  landmark: 'Near Test Temple',
  house: '12A',
  location: 'Test Nagar',
  pincode: '641001',
  postOffice: 'Test Nagar',
  state: 'Tamil Nadu',
  street: 'First Test Street',
  subDistrict: 'Coimbatore North',
  vtc: 'Coimbatore',
  mobileLast4: '3210',
};

export interface BuildSecureQrOptions {
  fields?: Partial<SyntheticQrFields>;
  /** 'V2' (default) writes the version field and the mobile-last-4 field; null builds the oldest (unversioned) layout. */
  version?: string | null;
  mobile?: string | null;
  email?: string | null;
  /** JPEG 2000 bytes; default a tiny synthetic gradient (see syntheticJp2). null = no photo. */
  photo?: Uint8Array | null;
  privateKeyPem?: string;
  compression?: 'gzip' | 'zlib';
}

export interface BuiltSecureQr {
  qrText: string;
  /** Decompressed payload: signed bytes followed by the 256-byte signature. */
  payload: Uint8Array;
  signedBytes: Uint8Array;
  signature: Uint8Array;
  photo: Uint8Array | null;
}

/** The UIDAI mobile/email hash rule: SHA-256 hex, re-hashed (hex string) N times, N = last Aadhaar digit (0 → 1). */
export function syntheticContactHash(value: string, referenceId: string): Buffer {
  const n = Math.max(1, Number(referenceId[3] ?? '1'));
  let hex = value;
  for (let i = 0; i < n; i++) hex = createHash('sha256').update(hex, 'utf8').digest('hex');
  return Buffer.from(hex, 'hex');
}

/** Big-endian bytes → base-10 string (the Secure QR text). */
export function bytesToBigDecimal(bytes: Uint8Array): string {
  return BigInt(`0x${Buffer.from(bytes).toString('hex')}`).toString(10);
}

/** Compresses a decompressed payload and renders it as the QR's decimal text. */
export function payloadToQrText(payload: Uint8Array, compression: 'gzip' | 'zlib' = 'gzip'): string {
  return bytesToBigDecimal(compression === 'gzip' ? gzipSync(payload) : deflateSync(payload));
}

export async function buildSecureQr(opts: BuildSecureQrOptions = {}): Promise<BuiltSecureQr> {
  const f = { ...SYNTHETIC_FIELDS, ...opts.fields };
  const version = opts.version === undefined ? 'V2' : opts.version;
  const mobile = opts.mobile === undefined ? '9876543210' : opts.mobile;
  const email = opts.email ?? null;
  const photo = opts.photo === undefined ? await syntheticJp2() : opts.photo;
  const indicator = (email ? 1 : 0) + (mobile ? 2 : 0);
  const text = [
    ...(version ? [version] : []),
    String(indicator), f.referenceId, f.name, f.dob, f.gender, f.careOf, f.district, f.landmark, f.house, f.location,
    f.pincode, f.postOffice, f.state, f.street, f.subDistrict, f.vtc,
    ...(version ? [f.mobileLast4] : []),
  ];
  const parts: Buffer[] = [];
  for (const t of text) parts.push(Buffer.from(t, 'latin1'), Buffer.from([0xff])); // ISO-8859-1, as UIDAI encodes
  if (photo) parts.push(Buffer.from(photo));
  if (email) parts.push(syntheticContactHash(email, f.referenceId));
  if (mobile) parts.push(syntheticContactHash(mobile, f.referenceId));
  const signedBytes = Buffer.concat(parts);
  const signature = sign('sha256', signedBytes, createPrivateKey(opts.privateKeyPem ?? TEST_QR_SIGNER_KEY_PEM));
  const payload = Buffer.concat([signedBytes, signature]);
  return {
    qrText: payloadToQrText(payload, opts.compression),
    payload: new Uint8Array(payload),
    signedBytes: new Uint8Array(signedBytes),
    signature: new Uint8Array(signature),
    photo: photo ?? null,
  };
}

/** The old (pre-2018) unsigned Aadhaar QR: plain XML. Synthetic values only. */
export const SYNTHETIC_OLD_XML_QR =
  '<?xml version="1.0" encoding="UTF-8"?><PrintLetterBarcodeData uid="999999990019" name="Test Synthetic Person" ' +
  'gender="F" yob="1985" co="D/O: Test Synthetic Parent" vtc="Coimbatore" dist="Coimbatore" state="Tamil Nadu" pc="641001"/>';

type Lib = { J2KEncoder: new () => J2KEncoder };
interface J2KEncoder {
  getDecodedBuffer(info: { width: number; height: number; bitsPerSample: number; componentCount: number; isSigned: boolean; isUsingColorSpace: boolean }): Uint8Array;
  setQuality(lossless: boolean, quality: number): void;
  encode(): void;
  getEncodedBuffer(): Uint8Array;
}
let encoderLib: Promise<Lib> | null = null;

/**
 * A small synthetic JPEG 2000 codestream (a colour gradient), like the photo inside a Secure QR.
 * `wrap: 'jp2'` puts it in a minimal JP2 file (signature + ftyp + jp2h/ihdr/colr + jp2c boxes).
 */
export async function syntheticJp2(opts: { width?: number; height?: number; wrap?: 'j2k' | 'jp2'; sycc?: boolean } = {}): Promise<Uint8Array> {
  const width = opts.width ?? 48;
  const height = opts.height ?? 60;
  encoderLib ??= (createRequire(import.meta.url)('@cornerstonejs/codec-openjpeg') as (m: object) => Promise<Lib>)({ print() {}, printErr() {} });
  const lib = await encoderLib;
  const enc = new lib.J2KEncoder();
  const raw = enc.getDecodedBuffer({ width, height, bitsPerSample: 8, componentCount: 3, isSigned: false, isUsingColorSpace: false });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      raw[i] = (x * 5) & 0xff;
      raw[i + 1] = (y * 4) & 0xff;
      raw[i + 2] = 128;
    }
  }
  enc.setQuality(false, 0);
  enc.encode();
  const codestream = new Uint8Array(enc.getEncodedBuffer());
  return opts.wrap === 'jp2' ? wrapJp2(codestream, width, height, opts.sycc ? 18 : 16) : codestream;
}

function box(type: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}

function wrapJp2(codestream: Uint8Array, width: number, height: number, enumcs: number): Uint8Array {
  const ihdr = Buffer.alloc(14);
  ihdr.writeUInt32BE(height, 0);
  ihdr.writeUInt32BE(width, 4);
  ihdr.writeUInt16BE(3, 8); // components
  ihdr[10] = 7; // 8 bits, unsigned
  ihdr[11] = 7; // compression type: JPEG 2000
  const colr = Buffer.alloc(7);
  colr[0] = 1; // enumerated colour space
  colr.writeUInt32BE(enumcs, 3); // 16 = sRGB, 18 = sYCC
  return new Uint8Array(Buffer.concat([
    box('jP  ', Buffer.from([0x0d, 0x0a, 0x87, 0x0a])),
    box('ftyp', Buffer.concat([Buffer.from('jp2 ', 'latin1'), Buffer.alloc(4), Buffer.from('jp2 ', 'latin1')])),
    box('jp2h', Buffer.concat([box('ihdr', ihdr), box('colr', colr)])),
    box('jp2c', Buffer.from(codestream)),
  ]));
}
