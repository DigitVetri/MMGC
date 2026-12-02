// Stage 4 · A — the custody photo route's guards (the service's own checks — sniffed type, size, metadata, scope,
// exact key — are real-DB tests in @mmgc/custody a-lots.test.ts; the proxy exclusion's path boundary is proxy-matcher.test.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError, ForbiddenError, IdempotencyBusyError, NotFoundError, ValidationError } from '@mmgc/platform';

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => k }));
vi.mock('@/server/session', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/server/db', () => ({ getDb: () => ({ pool: true }) }));
const auth = vi.hoisted(() => ({ next: null as null | { ok: false; status: 401 | 403; message: string }, perms: [] as unknown[] }));
const s3 = vi.hoisted(() => ({ client: { s3: true } }));
vi.mock('@/server/documents', async (orig) => ({
  ...(await orig<typeof import('@/server/documents')>()),
  authenticateRoute: async (p: unknown) => {
    auth.perms.push(p);
    return auth.next ?? { ok: true, user: { actor: { staffId: 's1', roles: ['LOCKER'], branchId: 'b', ip: null, deviceId: 'd'.repeat(32) } } };
  },
  getFilesS3: async () => s3.client,
}));
const idem = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('@mmgc/platform', async (orig) => ({
  ...(await orig<typeof import('@mmgc/platform')>()),
  withIdempotency: async (db: unknown, a: unknown, k: string, n: string, fn: (tx: unknown) => Promise<unknown>, o: unknown) => {
    idem.calls.push([db, a, k, n, o]);
    return fn({ tx: true });
  },
  idempotencyPayloadHash: (pairs: unknown) => `hash:${JSON.stringify(pairs)}`,
}));
const custody = vi.hoisted(() => ({ uploadCustodyPhoto: vi.fn(async (..._a: unknown[]) => ({ key: 'vault/gold-lots/l/custody/s/p.jpg' })) }));
vi.mock('@mmgc/custody', () => custody);

const { POST } = await import('./route');

const LOT = '7c0a3c3e-0000-4000-8000-000000000001';
const SCOPE = '7c0a3c3e-0000-4000-8000-000000000002';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
function req(headers: Record<string, string>, fields: Record<string, string> = { lotId: LOT, scopeId: SCOPE, idempotencyKey: 'k'.repeat(20) }, file: Uint8Array | null = JPEG) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  if (file) fd.set('file', new File([file as Uint8Array<ArrayBuffer>], 'lot.jpg', { type: 'image/jpeg' }));
  return new Request('http://10.0.0.5:3200/custody/photos', { method: 'POST', body: fd, headers });
}
const ORIGIN = { origin: 'https://mmgc.example' };

beforeEach(() => {
  auth.next = null;
  auth.perms = [];
  idem.calls = [];
  process.env.APP_ORIGIN = 'https://mmgc.example';
  custody.uploadCustodyPhoto.mockClear();
});

describe('POST /custody/photos', () => {
  it('stores the photo through the service with the one S3 client, keyed (I6) and bound to the payload; returns only the key', async () => {
    const res = await POST(req(ORIGIN));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, key: 'vault/gold-lots/l/custody/s/p.jpg' });
    expect(auth.perms).toEqual(['custody.view']);
    const [db, s3Arg, actor, input] = custody.uploadCustodyPhoto.mock.calls[0]!;
    expect(db).toEqual({ tx: true }); // inside the idempotency transaction
    expect(s3Arg).toBe(s3.client);
    expect(actor).toMatchObject({ staffId: 's1' });
    expect(input).toMatchObject({ lotId: LOT, scopeId: SCOPE, file: { mime: 'image/jpeg' } });
    expect(Array.from((input as { file: { bytes: Uint8Array } }).file.bytes)).toEqual(Array.from(JPEG));
    const [, , key, name, opts] = idem.calls[0]!;
    expect([key, name]).toEqual(['k'.repeat(20), 'custody.photo']);
    expect((opts as { payloadHash: string }).payloadHash).toContain(LOT);
    expect((opts as { payloadHash: string }).payloadHash).toContain('file:lot.jpg:6:image/jpeg');
  });
  it('accepts a second host name the request came in on; refuses another origin or none before reading the session', async () => {
    expect((await POST(req({ origin: 'http://10.0.0.5:3200', host: '10.0.0.5:3200' }))).status).toBe(200);
    auth.perms = [];
    expect((await POST(req({ origin: 'https://evil.example', host: '10.0.0.5:3200' }))).status).toBe(403);
    expect((await POST(req({ host: '10.0.0.5:3200' }))).status).toBe(403);
    expect((await POST(req({ origin: 'null', host: '10.0.0.5:3200' }))).status).toBe(403);
    expect(auth.perms).toEqual([]);
  });
  it('refuses a signed-out session or one with a pending sign-in step (authenticateRoute) and a missing permission', async () => {
    auth.next = { ok: false, status: 401, message: 'errors.sessionEnded' };
    const res = await POST(req(ORIGIN));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, message: 'errors.sessionEnded' });
    auth.next = { ok: false, status: 403, message: 'forbidden' };
    expect((await POST(req(ORIGIN))).status).toBe(403);
    expect(custody.uploadCustodyPhoto).not.toHaveBeenCalled();
  });
  it('multipart only', async () => {
    const json = new Request('http://10.0.0.5:3200/custody/photos', { method: 'POST', body: JSON.stringify({ lotId: LOT }), headers: { ...ORIGIN, 'content-type': 'application/json' } });
    expect((await POST(json)).status).toBe(415);
    const bare = new Request('http://10.0.0.5:3200/custody/photos', { method: 'POST', body: 'x', headers: { ...ORIGIN, 'content-type': 'multipart/form-data' } });
    expect((await POST(bare)).status).toBe(415); // no boundary
    expect(custody.uploadCustodyPhoto).not.toHaveBeenCalled();
  });
  it('counts the body: a declared or an actual body over 10 MB + form overhead is refused (413) without calling the service', async () => {
    expect((await POST(req({ ...ORIGIN, 'content-length': String(11 * 1024 * 1024) }))).status).toBe(413);
    // No usable Content-Length (a streamed body): the bytes are counted while read.
    const big = new Uint8Array(10 * 1024 * 1024 + 300 * 1024);
    const fd = new FormData();
    fd.set('lotId', LOT); fd.set('scopeId', SCOPE); fd.set('idempotencyKey', 'k'.repeat(20));
    fd.set('file', new File([big as Uint8Array<ArrayBuffer>], 'big.jpg', { type: 'image/jpeg' }));
    const encoded = new Response(fd);
    const stream = new Request('http://10.0.0.5:3200/custody/photos', {
      method: 'POST', body: encoded.body, headers: { ...ORIGIN, 'content-type': encoded.headers.get('content-type')! }, duplex: 'half',
    } as RequestInit);
    expect((await POST(stream)).status).toBe(413);
    expect(custody.uploadCustodyPhoto).not.toHaveBeenCalled();
  });
  it('refuses a missing file, lot, scope or key (400) without calling the service', async () => {
    const partial: Record<string, string>[] = [{ scopeId: SCOPE, idempotencyKey: 'k'.repeat(20) }, { lotId: LOT, idempotencyKey: 'k'.repeat(20) }, { lotId: LOT, scopeId: SCOPE }];
    for (const fields of partial) {
      expect((await POST(req(ORIGIN, fields))).status).toBe(400);
    }
    expect((await POST(req(ORIGIN, undefined, null))).status).toBe(400);
    expect((await POST(req(ORIGIN, undefined, new Uint8Array(0)))).status).toBe(400);
    expect(custody.uploadCustodyPhoto).not.toHaveBeenCalled();
  });
  it('maps the service\'s refusals to plain statuses and messages; an unexpected error is logged without details', async () => {
    const cases: [Error, number][] = [
      [new ValidationError('Use a JPEG, PNG or WebP photo.'), 400], [new ForbiddenError('Hand-over HO000001 is for another person.'), 403],
      [new NotFoundError('This hand-over was not found.'), 404], [new ConflictError('Hand-over HO000001 is no longer waiting to be received.'), 409],
    ];
    for (const [e, status] of cases) {
      custody.uploadCustodyPhoto.mockRejectedValueOnce(e);
      const res = await POST(req(ORIGIN));
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ ok: false, message: e.message });
    }
    // Final review I2: the same photo still being saved by another send is "try again" (503 + Retry-After), not a refusal.
    custody.uploadCustodyPhoto.mockRejectedValueOnce(new IdempotencyBusyError());
    const busy = await POST(req(ORIGIN));
    expect(busy.status).toBe(503);
    expect(busy.headers.get('retry-after')).toBe('2');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    custody.uploadCustodyPhoto.mockRejectedValueOnce(Object.assign(new Error('insert into … values (CID0001, Ravi)'), { code: 'XX000' }));
    const res = await POST(req(ORIGIN));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, message: 'failed' });
    expect(JSON.stringify(log.mock.calls)).not.toContain('Ravi');
    log.mockRestore();
  });
});
