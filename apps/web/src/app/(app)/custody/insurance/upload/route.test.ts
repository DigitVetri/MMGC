// Owner: Stage 4 track D (review m8). The policy document upload route's own guards: same-origin, the MD's session,
// multipart only, the body counted while read (declared and chunked), and the service's refusals mapped to statuses.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => k }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
const upload = vi.hoisted(() => vi.fn(async () => ({ key: 'k' })));
const auth = vi.hoisted(() => vi.fn(async () => ({ ok: true, user: { actor: { staffId: 's1', roles: ['MD'], branchId: 'b', ip: null } } })));
vi.mock('@mmgc/custody', () => ({ POLICY_FILE_MAX_BYTES: 10 * 1024 * 1024, uploadPolicyFile: upload }));
vi.mock('@mmgc/platform', async (orig) => ({
  ...(await orig<typeof import('@mmgc/platform')>()),
  withIdempotency: async (_db: unknown, _a: unknown, _k: string, _n: string, fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true }),
  idempotencyPayloadHash: () => 'h',
}));
vi.mock('@/server/documents', () => ({ authenticateRoute: auth, getFilesS3: async () => ({}) }));

const { POST } = await import('./route');
const { ConflictError, IdempotencyBusyError, ValidationError } = await import('@mmgc/platform');

const ORIGIN = 'http://localhost:3200';
const URL_ = `${ORIGIN}/custody/insurance/upload`;
const CAP = 10 * 1024 * 1024 + 256 * 1024;
const PDF = new Uint8Array(Buffer.from('%PDF-1.4\n%%EOF\n'));
const POLICY = '11111111-1111-4111-8111-111111111111';

beforeEach(() => { upload.mockClear(); auth.mockClear(); });

function multipart(fields: Record<string, string>, file?: Uint8Array) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  if (file) fd.set('file', new File([file as Uint8Array<ArrayBuffer>], 'policy.pdf', { type: 'application/pdf' }));
  return new Request(URL_, { method: 'POST', body: fd, headers: { origin: ORIGIN } });
}
const good = () => multipart({ policyId: POLICY, idempotencyKey: 'k'.repeat(20) }, PDF);

describe('POST /custody/insurance/upload', () => {
  it('accepts the MD’s multipart upload and hands the bytes to the service', async () => {
    const res = await POST(good());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true });
    expect(upload).toHaveBeenCalledWith({ tx: true }, {}, expect.objectContaining({ staffId: 's1' }), { policyId: POLICY, file: { bytes: PDF, mime: 'application/pdf' } });
    expect(auth).toHaveBeenCalledWith('insurance.manage');
  });
  it('refuses a cross-site request or one with no origin (403), before the session is read', async () => {
    for (const headers of [{ origin: 'https://evil.example' }, {}] as Record<string, string>[]) {
      const res = await POST(new Request(URL_, { method: 'POST', body: 'x', headers }));
      expect(res.status).toBe(403);
    }
    expect(auth).not.toHaveBeenCalled();
  });
  it('passes on the session refusal (not signed in, not the MD)', async () => {
    auth.mockResolvedValueOnce({ ok: false, status: 403, message: 'Only an MD can do this.' } as never);
    const res = await POST(good());
    expect(res.status).toBe(403);
    expect(upload).not.toHaveBeenCalled();
  });
  it('refuses a body that is not multipart/form-data (415)', async () => {
    const res = await POST(new Request(URL_, { method: 'POST', body: '{}', headers: { origin: ORIGIN, 'content-type': 'application/json' } }));
    expect(res.status).toBe(415);
    expect(upload).not.toHaveBeenCalled();
  });
  it('refuses a declared Content-Length over the cap without reading the body (413)', async () => {
    let pulled = false;
    const body = new ReadableStream({ pull() { pulled = true; } }, { highWaterMark: 0 });
    const res = await POST(new Request(URL_, {
      method: 'POST', body, duplex: 'half', headers: { origin: ORIGIN, 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(CAP + 1) },
    } as RequestInit));
    expect(res.status).toBe(413);
    expect(pulled).toBe(false);
  });
  it('stops reading a chunked body once it passes the cap (413)', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(chunk); }, cancel() { cancelled = true; } });
    const res = await POST(new Request(URL_, {
      method: 'POST', body, duplex: 'half', headers: { origin: ORIGIN, 'content-type': 'multipart/form-data; boundary=x' },
    } as RequestInit));
    expect(res.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(upload).not.toHaveBeenCalled();
  });
  it('a form without the file, the policy or the key is refused (400)', async () => {
    expect((await POST(multipart({ policyId: POLICY, idempotencyKey: 'k'.repeat(20) }))).status).toBe(400);
    expect((await POST(multipart({ idempotencyKey: 'k'.repeat(20) }, PDF))).status).toBe(400);
    expect((await POST(multipart({ policyId: POLICY }, PDF))).status).toBe(400);
    expect(upload).not.toHaveBeenCalled();
  });
  it('the service’s refusals keep their message: a wrong type 400, a second document 409', async () => {
    upload.mockRejectedValueOnce(new ValidationError('Upload the policy as a PDF, or a JPEG, PNG or WebP photo.'));
    const bad = await POST(good());
    expect(bad.status).toBe(400);
    expect((await bad.json()).message).toMatch(/PDF/);
    upload.mockRejectedValueOnce(new ConflictError('This policy already has its document.'));
    expect((await POST(good())).status).toBe(409);
    // Final review I2: the same upload still being saved is "try again", not a refusal.
    upload.mockRejectedValueOnce(new IdempotencyBusyError());
    const busy = await POST(good());
    expect(busy.status).toBe(503);
    expect(busy.headers.get('retry-after')).toBe('2');
  });
});
