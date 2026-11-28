import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ getCurrentUser: vi.fn(), requireUser: vi.fn() }));
vi.mock('@/server/session', () => session);
const scanAadhaar = vi.hoisted(() => vi.fn());
vi.mock('./scan', () => ({ scanAadhaar }));

const { POST } = await import('./route');
const { AADHAAR_UPLOAD_MAX_BYTES } = await import('@/components/aadhaar/scan-types');

const HOST = 'mmgc.test';
function request(body: FormData | null, headers: Record<string, string> = {}) {
  return new Request(`http://${HOST}/api/aadhaar/decode`, {
    method: 'POST',
    body,
    headers: { origin: `http://${HOST}`, host: HOST, ...headers },
  });
}
const form = (entries: Record<string, string | Blob>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.append(k, v);
  return fd;
};
const signedIn = (roles: string[], staffId = 's1') => {
  const user = { roles, staff: { id: staffId } };
  session.getCurrentUser.mockResolvedValue(user);
  session.requireUser.mockResolvedValue({ ...user, actor: { staffId, roles } });
};
/** A body streamed in chunks with no Content-Length header. */
function chunked(parts: Uint8Array[], contentType: string) {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(p);
      c.close();
    },
  });
  return new Request(`http://${HOST}/api/aadhaar/decode`, {
    method: 'POST', body, headers: { origin: `http://${HOST}`, host: HOST, 'content-type': contentType }, duplex: 'half',
  } as RequestInit);
}
async function multipart(fd: FormData) {
  const r = new Response(fd);
  return { bytes: new Uint8Array(await r.arrayBuffer()), type: r.headers.get('content-type')! };
}
const OK = { ok: true, source: 'CAMERA', status: 'VERIFIED' };

beforeEach(() => {
  session.getCurrentUser.mockReset();
  session.requireUser.mockReset();
  scanAadhaar.mockReset();
  scanAadhaar.mockResolvedValue(OK);
});

describe('POST /api/aadhaar/decode', () => {
  it('decodes camera text for staff who register customers; the response is never cached', async () => {
    signedIn(['OPERATIONS']);
    const res = await POST(request(form({ qrText: '123', mobile: '9876543210' })));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual(OK);
    expect(scanAadhaar).toHaveBeenCalledWith({ qrText: '123', file: null, mobile: '9876543210' });
  });

  it('passes an uploaded file as bytes with its declared type', async () => {
    signedIn(['MD']);
    const res = await POST(request(form({ file: new File([new Uint8Array([0xff, 0xd8, 0xff])], 'qr.jpg', { type: 'image/jpeg' }) })));
    expect(res.status).toBe(200);
    const arg = scanAadhaar.mock.calls[0]![0] as { file: { bytes: Uint8Array; type: string } };
    expect([...arg.file.bytes]).toEqual([0xff, 0xd8, 0xff]);
    expect(arg.file.type).toBe('image/jpeg');
  });

  it('rejects other sites (Origin must match the host)', async () => {
    signedIn(['MD']);
    expect((await POST(request(form({ qrText: '1' }), { origin: 'https://evil.example' }))).status).toBe(403);
    const noOrigin = new Request(`http://${HOST}/api/aadhaar/decode`, { method: 'POST', body: form({ qrText: '1' }), headers: { host: HOST } });
    expect((await POST(noOrigin)).status).toBe(403);
    expect(scanAadhaar).not.toHaveBeenCalled();
  });

  it('401 when signed out, 403 without customers.create / customers.edit', async () => {
    session.getCurrentUser.mockResolvedValue(null);
    const out = await POST(request(form({ qrText: '1' })));
    expect([out.status, await out.json()]).toEqual([401, { ok: false, error: 'SIGNED_OUT' }]);
    signedIn(['COLLECTION']);
    const res = await POST(request(form({ qrText: '1' })));
    expect([res.status, await res.json()]).toEqual([403, { ok: false, error: 'FORBIDDEN' }]);
    expect(scanAadhaar).not.toHaveBeenCalled();
  });

  it('400 for a request with neither QR text nor a file; 413 for an oversize body', async () => {
    signedIn(['MD']);
    const empty = await POST(request(form({ mobile: '9876543210' })));
    expect([empty.status, await empty.json()]).toEqual([400, { ok: false, error: 'BAD_REQUEST' }]);
    const huge = await POST(request(form({ qrText: '1' }), { 'content-length': String(20 * 1024 * 1024) }));
    expect(huge.status).toBe(413);
    expect(scanAadhaar).not.toHaveBeenCalled();
  });

  it('counts streamed bytes: a chunked body over the limit is refused without a Content-Length', async () => {
    signedIn(['MD'], 's-chunk');
    const big = await multipart(form({ file: new File([new Uint8Array(AADHAAR_UPLOAD_MAX_BYTES + 300 * 1024)], 'x.jpg', { type: 'image/jpeg' }) }));
    const parts = Array.from({ length: Math.ceil(big.bytes.length / 65_536) }, (_, i) => big.bytes.subarray(i * 65_536, (i + 1) * 65_536));
    const res = await POST(chunked(parts, big.type));
    expect([res.status, await res.json()]).toEqual([413, { ok: false, error: 'BAD_REQUEST' }]);
    const small = await multipart(form({ qrText: '123' }));
    expect((await POST(chunked([small.bytes], small.type))).status).toBe(200);
    expect(scanAadhaar).toHaveBeenCalledTimes(1);
  });

  it('upload limit stays under the 10 MB proxy body limit', () => {
    expect(AADHAAR_UPLOAD_MAX_BYTES).toBeLessThanOrEqual(9.5 * 1024 * 1024);
  });

  it('bounds the text fields: QR text over 8,000 characters or a long mobile → 400', async () => {
    signedIn(['MD'], 's-bounds');
    expect((await POST(request(form({ qrText: '1'.repeat(8_001) })))).status).toBe(400);
    expect((await POST(request(form({ qrText: '1', mobile: '9'.repeat(21) })))).status).toBe(400);
    expect(scanAadhaar).not.toHaveBeenCalled();
  });

  it('rate limit: 30 decodes a minute per staff member, then 429 (others unaffected)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      signedIn(['MD'], 's-rate');
      for (let i = 0; i < 30; i++) expect((await POST(request(form({ qrText: '1' })))).status).toBe(200);
      const limited = await POST(request(form({ qrText: '1' })));
      expect([limited.status, await limited.json()]).toEqual([429, { ok: false, error: 'RATE_LIMITED' }]);
      signedIn(['MD'], 's-other');
      expect((await POST(request(form({ qrText: '1' })))).status).toBe(200);
      signedIn(['MD'], 's-rate');
      vi.setSystemTime(Date.now() + 61_000);
      expect((await POST(request(form({ qrText: '1' })))).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an unexpected failure logs only a name and reference (no QR data) and shows the reference', async () => {
    signedIn(['MD']);
    scanAadhaar.mockRejectedValue(new Error('boom 123456789012'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await POST(request(form({ qrText: '98765432109876543210' })));
    const body = (await res.json()) as { ok: boolean; error: string; ref: string };
    expect(res.status).toBe(500);
    expect(body).toMatchObject({ ok: false, error: 'UNEXPECTED' });
    expect(body.ref).toMatch(/^[0-9A-F]{8}$/);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/9876543210|boom/);
    log.mockRestore();
  });
});
