// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { AadhaarScanResult } from '@/components/aadhaar/scan-types';

// T7 wiring: the wizard's scanner seam is T1's scanner; its results are passed on as raw QR text or a failure reason.
const scanner = vi.hoisted(() => ({ onResult: null as null | ((r: AadhaarScanResult) => void) }));
vi.mock('@/components/aadhaar/aadhaar-qr-scanner', () => ({
  AadhaarQrScanner: (p: { onResult: (r: AadhaarScanResult) => void }) => {
    scanner.onResult = p.onResult;
    return null;
  },
}));

import { AadhaarCameraScanner, uploadRegistrationDocuments } from './integrations';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); scanner.onResult = null; });

describe('AadhaarCameraScanner (T1 scanner → T2 wizard)', () => {
  it('passes the raw QR text of a decoded scan, and the reason of a failed one', () => {
    const onQrText = vi.fn();
    const onScanFailed = vi.fn();
    render(<AadhaarCameraScanner onQrText={onQrText} onScanFailed={onScanFailed} />);
    expect(scanner.onResult).toBeTypeOf('function');
    scanner.onResult!({ ok: true, source: 'UPLOAD', qrText: '1234567890', status: 'UNVERIFIED' } as AadhaarScanResult);
    expect(onQrText).toHaveBeenCalledWith('1234567890');
    scanner.onResult!({ ok: false, source: 'CAMERA', reason: 'OLD_XML_QR' });
    expect(onScanFailed).toHaveBeenCalledWith('OLD_XML_QR');
    expect(onQrText).toHaveBeenCalledTimes(1);
  });
});

describe('uploadRegistrationDocuments (wizard → T3 upload route)', () => {
  it('posts each captured image to the documents upload route with its type, customer and an idempotency key', async () => {
    const calls: FormData[] = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('/api/documents/upload');
      expect(init.method).toBe('POST');
      calls.push(init.body as FormData);
      const ok = calls.length === 1;
      return new Response(JSON.stringify(ok ? { ok: true, documentId: 'd1', version: 1 } : { ok: false, message: 'x' }), { status: ok ? 200 : 400 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const pan = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'pan.jpg', { type: 'image/jpeg' });
    const book = new File([new Uint8Array([0x89, 0x50])], 'book.png', { type: 'image/png' });
    const out = await uploadRegistrationDocuments('cust-1', [{ type: 'PAN', file: pan }, { type: 'PASSBOOK', file: book }]);
    expect(out).toEqual({ available: true, uploaded: 1, failed: 1 });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.get('customerId')).toBe('cust-1');
    expect(calls[0]!.get('type')).toBe('PAN');
    expect((calls[0]!.get('file') as File).name).toBe('pan.jpg');
    expect(calls[1]!.get('type')).toBe('PASSBOOK');
    const k0 = calls[0]!.get('idempotencyKey');
    expect(typeof k0).toBe('string');
    expect(k0).not.toBe(calls[1]!.get('idempotencyKey'));
  });

  it('counts a network failure as failed without throwing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
    const f = new File([new Uint8Array([1])], 'c.jpg', { type: 'image/jpeg' });
    await expect(uploadRegistrationDocuments('c', [{ type: 'CHEQUE', file: f }])).resolves.toEqual({ available: true, uploaded: 0, failed: 1 });
  });
});
