import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => k }));
vi.mock('@/server/session', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/server/request', () => ({ getRequestInfo: async () => ({ ip: null, userAgent: null }) }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
const upload = vi.hoisted(() => vi.fn(async () => ({ documentId: 'd1', version: 1 })));
vi.mock('@mmgc/kyc', () => ({ DOCUMENT_MAX_BYTES: 10 * 1024 * 1024, uploadCustomerDocument: upload }));
vi.mock('@mmgc/platform', async (orig) => ({
  ...(await orig<typeof import('@mmgc/platform')>()),
  withIdempotency: async (_db: unknown, _a: unknown, _k: string, _n: string, fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true }),
  idempotencyPayloadHash: () => 'h',
}));
vi.mock('@/server/documents', async (orig) => ({
  ...(await orig<typeof import('@/server/documents')>()),
  authenticateRoute: async () => ({ ok: true, user: { actor: { staffId: 's1', roles: ['OPERATIONS'], branchId: 'b', ip: null } } }),
  getFilesS3: async () => ({}),
}));

const { POST } = await import('./route');
const { UPLOAD_BODY_CAP } = await import('@/server/documents');

const ORIGIN = 'http://localhost:3200';
beforeEach(() => upload.mockClear());

function multipart(fields: Record<string, string>, file?: { name: string; type: string; bytes: Uint8Array }) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  if (file) fd.set('file', new File([file.bytes as Uint8Array<ArrayBuffer>], file.name, { type: file.type }));
  return new Request(`${ORIGIN}/api/documents/upload`, { method: 'POST', body: fd, headers: { origin: ORIGIN } });
}

describe('POST /api/documents/upload (M-16)', () => {
  it('accepts a small multipart upload', async () => {
    const res = await POST(multipart({ customerId: 'c1', type: 'PAN', idempotencyKey: 'k'.repeat(20) }, { name: 'a.jpg', type: 'image/jpeg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 1]) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, documentId: 'd1', version: 1 });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('refuses a body that is not multipart/form-data', async () => {
    const res = await POST(new Request(`${ORIGIN}/api/documents/upload`, { method: 'POST', body: '{}', headers: { origin: ORIGIN, 'content-type': 'application/json' } }));
    expect(res.status).toBe(415);
    expect(upload).not.toHaveBeenCalled();
  });

  it('refuses a declared Content-Length over the cap without reading the body', async () => {
    let pulled = false;
    const body = new ReadableStream({ pull() { pulled = true; } }, { highWaterMark: 0 });
    const res = await POST(new Request(`${ORIGIN}/api/documents/upload`, {
      method: 'POST', body, duplex: 'half',
      headers: { origin: ORIGIN, 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(UPLOAD_BODY_CAP + 1) },
    } as RequestInit));
    expect(res.status).toBe(413);
    expect(pulled).toBe(false);
  });

  it('stops reading and cancels a chunked body (no Content-Length) once it passes the cap', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(c) { sent += chunk.byteLength; c.enqueue(chunk); },
      cancel() { cancelled = true; },
    });
    const res = await POST(new Request(`${ORIGIN}/api/documents/upload`, {
      method: 'POST', body, duplex: 'half', headers: { origin: ORIGIN, 'content-type': 'multipart/form-data; boundary=x' },
    } as RequestInit));
    expect(res.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThanOrEqual(UPLOAD_BODY_CAP + 2 * chunk.byteLength);
    expect(upload).not.toHaveBeenCalled();
  });

  it('refuses a cross-site request', async () => {
    const res = await POST(new Request(`${ORIGIN}/api/documents/upload`, { method: 'POST', body: 'x', headers: { origin: 'https://evil.example' } }));
    expect(res.status).toBe(403);
  });
});
