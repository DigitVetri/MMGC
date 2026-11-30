// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { messages } from '@/i18n/messages';
import { AadhaarQrScanner } from './aadhaar-qr-scanner';
import type { AadhaarScanResult } from './scan-types';

const DATA = {
  version: 'V2', referenceId: '123420261128103000123', aadhaarLast4: '1234', name: 'Test Synthetic Person', dob: '1985-08-15', yearOfBirth: 1985,
  gender: 'F' as const, careOf: '', house: '', street: '', landmark: '', location: '', vtc: '', postOffice: '', subDistrict: '',
  district: '', state: 'Tamil Nadu', pincode: '641001', address: 'Tamil Nadu - 641001', hasMobileHash: true, hasEmailHash: false,
};
const VERIFIED: AadhaarScanResult = {
  ok: true, source: 'UPLOAD', qrText: '1'.repeat(200), status: 'VERIFIED', unverifiedReason: null, data: DATA,
  photo: null, photoFailed: false, mobileMatch: 'MATCH',
};

const fetchMock = vi.fn();
const reply = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

beforeEach(() => vi.stubGlobal('fetch', fetchMock));
afterEach(() => { cleanup(); fetchMock.mockReset(); vi.unstubAllGlobals(); });

function ui(onResult = vi.fn(), mobile?: string) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <AadhaarQrScanner onResult={onResult} mobile={mobile} />
    </NextIntlClientProvider>,
  );
  return onResult;
}
const upload = async (file: File) => {
  await act(async () => { fireEvent.change(screen.getByLabelText('Upload photo or PDF'), { target: { files: [file] } }); });
};
const jpeg = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'aadhaar.jpg', { type: 'image/jpeg' });

describe('AadhaarQrScanner', () => {
  it('offers the camera and an upload, both labelled', () => {
    ui();
    expect(screen.getByRole('button', { name: 'Scan with camera' })).toBeTruthy();
    expect(screen.getByLabelText('Upload photo or PDF').getAttribute('accept')).toBe('image/jpeg,image/png,image/webp,application/pdf');
  });

  it('uploads the file (with the mobile to check), shows the verdict and hands the result to the caller', async () => {
    reply(VERIFIED);
    const onResult = ui(vi.fn(), '9876543210');
    await upload(jpeg());
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('/api/aadhaar/decode');
    expect(init.method).toBe('POST');
    const sent = init.body as FormData;
    expect((sent.get('file') as File).name).toBe('aadhaar.jpg');
    expect(sent.get('mobile')).toBe('9876543210');
    expect(onResult).toHaveBeenCalledWith(VERIFIED);
    expect(screen.getByText('Verified: the QR is signed by UIDAI.')).toBeTruthy();
    expect(screen.getByText('Details read for Test Synthetic Person.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scan again' })).toBeTruthy();
  });

  it('explains why a QR is not verified', async () => {
    reply({ ...VERIFIED, status: 'UNVERIFIED', unverifiedReason: 'NO_CERTIFICATE' });
    ui();
    await upload(jpeg());
    expect(screen.getByText(/UIDAI's certificate is not installed on this system/)).toBeTruthy();
  });

  it('a scan failure is shown and passed on (so the caller can offer manual entry)', async () => {
    reply({ ok: false, source: 'UPLOAD', reason: 'PDF_PASSWORD' });
    const onResult = ui();
    await upload(new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'e-aadhaar.pdf', { type: 'application/pdf' }));
    expect(onResult).toHaveBeenCalledWith({ ok: false, source: 'UPLOAD', reason: 'PDF_PASSWORD' });
    expect(screen.getByText(/This PDF is protected with a password/)).toBeTruthy();
  });

  it('request errors are shown but never passed on as a scan result', async () => {
    reply({ ok: false, error: 'SIGNED_OUT' }, 401);
    const onResult = ui();
    await upload(jpeg());
    expect(onResult).not.toHaveBeenCalled();
    expect(screen.getByText('Your session has ended. Sign in again, then scan again.')).toBeTruthy();

    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await upload(jpeg());
    expect(screen.getByText(/could not be sent for checking/)).toBeTruthy();
  });

  it('a pending check is aborted when the scanner is removed from the page', async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise(() => {});
    });
    const onResult = ui();
    await upload(jpeg());
    expect(signal?.aborted).toBe(false);
    cleanup();
    expect(signal?.aborted).toBe(true);
    expect(onResult).not.toHaveBeenCalled();
  });

  it('busy server and rate limit are explained', async () => {
    reply({ ok: false, source: 'UPLOAD', reason: 'BUSY' });
    ui();
    await upload(jpeg());
    expect(screen.getByText(/being read right now/)).toBeTruthy();
    reply({ ok: false, error: 'RATE_LIMITED' }, 429);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Scan again' })); });
    await upload(jpeg());
    expect(screen.getByText(/Too many QR checks/)).toBeTruthy();
  });

  it('refuses oversize and unsupported files before uploading', async () => {
    ui();
    const big = new File([new Uint8Array(9.5 * 1024 * 1024 + 1)], 'big.jpg', { type: 'image/jpeg' });
    await upload(big);
    expect(screen.getByText('This file is too large. Upload a file under 9.5 MB.')).toBeTruthy();
    await upload(new File(['x'], 'note.txt', { type: 'text/plain' }));
    expect(screen.getByText(/This type of file cannot be read/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('without camera support, says so and points to the upload', async () => {
    ui();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Scan with camera' })); });
    expect(screen.getByText(/Upload a photo or PDF instead/)).toBeTruthy();
  });
});
