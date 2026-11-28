// Owner: T1. Aadhaar Secure QR journeys on /aadhaar/scan (the scanner component the registration wizard embeds).
// All QR codes are synthetic, signed with the test-only key in @mmgc/kyc/testing. When the server trusts that test
// certificate (AADHAAR_QR_CERT_PEM_PATH = TEST_QR_SIGNER_CERT_PATH), signed QRs read as verified; otherwise as
// "not verified: certificate not installed". The E2E server is a production build, so it also needs
// AADHAAR_QR_TEST_SIGNER=allow to trust the test signer.
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { chromium, devices, expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { SYNTHETIC_OLD_XML_QR, buildSecureQr, qrPdf, qrPhotoJpeg, qrPng } from '@mmgc/kyc/testing';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

const CERT_INSTALLED = !!process.env.AADHAAR_QR_CERT_PEM_PATH && process.env.AADHAAR_QR_TEST_SIGNER === 'allow';
const VERIFIED = "Verified: the QR is signed by UIDAI.";

async function openScanner(page: Page) {
  await loginAs(page, E2E.operations);
  await page.goto('/aadhaar/scan');
  await expect(page.getByRole('heading', { level: 1, name: 'Check an Aadhaar QR' })).toBeVisible();
}

async function upload(page: Page, name: string, mimeType: string, buffer: Uint8Array) {
  await page.getByLabel('Upload photo or PDF').setInputFiles({ name, mimeType, buffer: Buffer.from(buffer) });
}

async function expectSignedVerdict(page: Page) {
  if (CERT_INSTALLED) await expect(page.getByText(VERIFIED)).toBeVisible();
  else await expect(page.getByText(/UIDAI's certificate is not installed on this system/)).toBeVisible();
}

test('upload a photo of a signed Secure QR: details, masked Aadhaar, photo and the mobile check', async ({ page }) => {
  const { qrText } = await buildSecureQr({ mobile: '9876543210' });
  await openScanner(page);
  await page.getByLabel('Mobile number to check').fill('9876543210');
  await upload(page, 'aadhaar-back.jpg', 'image/jpeg', await qrPhotoJpeg(qrText));
  await expectSignedVerdict(page);
  const summary = page.getByRole('region', { name: 'Details in the QR' });
  await expect(summary.getByText('Test Synthetic Person', { exact: true })).toBeVisible();
  await expect(summary.getByText('XXXX XXXX 1234')).toBeVisible();
  await expect(summary.getByText('1985-08-15')).toBeVisible();
  await expect(summary.getByText('Matches the Aadhaar-linked mobile')).toBeVisible();
  // The QR's photo is decoded only for a verified QR.
  if (CERT_INSTALLED) await expect(summary.getByRole('img', { name: 'Photo of Test Synthetic Person from the Aadhaar QR' })).toBeVisible();
  else await expect(summary.getByText('The photo is shown only for a verified QR. Take a new photo of the customer.')).toBeVisible();
  // No QR data or Aadhaar digits in the address bar.
  expect(page.url()).not.toMatch(/\d{6,}/);
});

test('a PDF with the QR on page 1 is read; another mobile does not match', async ({ page }) => {
  const { qrText } = await buildSecureQr({ mobile: '9876543210' });
  await openScanner(page);
  await page.getByLabel('Mobile number to check').fill('9123456780');
  await upload(page, 'e-aadhaar.pdf', 'application/pdf', await qrPdf(qrText));
  await expectSignedVerdict(page);
  await expect(page.getByText('Does not match the Aadhaar-linked mobile')).toBeVisible();
});

test('a QR signed with another key is "not verified"; the old XML QR and non-QR files explain what to do', async ({ page }) => {
  test.skip(!CERT_INSTALLED, 'needs the test certificate installed on the server to tell a bad signature from a missing certificate');
  const wrongKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const forged = await buildSecureQr({ privateKeyPem: wrongKey, fields: { name: 'Forged Synthetic Person' } });
  await openScanner(page);
  await upload(page, 'forged.png', 'image/png', await qrPng(forged.qrText));
  await expect(page.getByText(/signature does not match UIDAI's certificate/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Details in the QR' }).getByText('Not verified')).toBeVisible();

  await page.getByRole('button', { name: 'Scan again' }).click();
  await upload(page, 'old.png', 'image/png', await qrPng(SYNTHETIC_OLD_XML_QR));
  await expect(page.getByText(/This is the old Aadhaar QR, which cannot be verified/)).toBeVisible();

  await page.getByRole('button', { name: 'Scan again' }).click();
  const blank = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#f4f1ea' } }).png().toBuffer();
  await upload(page, 'blank.png', 'image/png', blank);
  await expect(page.getByText(/No QR code was found in this file/)).toBeVisible();
});

/** A short YUV4MPEG2 clip of the QR on a white 1280×720 frame, for Chromium's fake camera. */
async function qrY4m(text: string): Promise<string> {
  const W = 1280;
  const H = 720;
  const qr = await sharp(await qrPng(text, { scale: 4, margin: 4 })).resize({ height: 700, kernel: 'nearest' }).toBuffer();
  const rgb = await sharp({ create: { width: W, height: H, channels: 3, background: '#ffffff' } })
    .composite([{ input: qr, gravity: 'center' }]).removeAlpha().raw().toBuffer();
  const y = Buffer.alloc(W * H);
  const u = Buffer.alloc((W / 2) * (H / 2), 128);
  const v = Buffer.alloc((W / 2) * (H / 2), 128);
  for (let i = 0; i < W * H; i++) y[i] = Math.round(0.299 * rgb[i * 3]! + 0.587 * rgb[i * 3 + 1]! + 0.114 * rgb[i * 3 + 2]!);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), y, u, v]);
  const dir = join(tmpdir(), 'mmgc-e2e-aadhaar');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `qr-${Date.now()}.y4m`);
  writeFileSync(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F5:1 Ip A1:1 C420jpeg\n`), ...Array(5).fill(frame)]));
  return path;
}

test('camera: a QR held up to the camera is read (zxing-wasm fallback, .wasm from our own origin)', async ({ baseURL }) => {
  const { qrText } = await buildSecureQr();
  const browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${await qrY4m(qrText)}`],
  });
  try {
    // Same device profile as the functional project, so this sign-in looks like every other one (user agent etc.).
    const context = await browser.newContext({ ...devices['Desktop Chrome'], baseURL, viewport: { width: 1440, height: 900 } });
    await context.grantPermissions(['camera'], { origin: baseURL });
    const page = await context.newPage();
    const wasm = page.waitForResponse((r) => r.url().endsWith('/api/aadhaar/zxing-reader.wasm'));
    await openScanner(page);
    await page.getByRole('button', { name: 'Scan with camera' }).click();
    expect((await wasm).status()).toBe(200);
    await expectSignedVerdict(page);
    await expect(page.getByRole('region', { name: 'Details in the QR' }).getByText('Camera')).toBeVisible();
  } finally {
    await browser.close();
  }
});
