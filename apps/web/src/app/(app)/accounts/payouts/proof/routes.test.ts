// Minor 1 (Stage 3a final review): the payment-proof and lot-photo routes use Stage 2's route helpers — the Origin rule
// (isSameOrigin: APP_ORIGIN or the request's own host, so a second host name works), the session check
// (authenticateRoute), the capped body reader and the one S3 client (getFilesS3).
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => k }));
vi.mock('@/server/session', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
const auth = vi.hoisted(() => ({ next: null as null | { ok: false; status: 401 | 403; message: string }, perms: [] as unknown[] }));
const s3 = vi.hoisted(() => ({ client: { s3: true } }));
vi.mock('@/server/documents', async (orig) => ({
  ...(await orig<typeof import('@/server/documents')>()),
  authenticateRoute: async (p: unknown) => {
    auth.perms.push(p);
    return auth.next ?? { ok: true, user: { actor: { staffId: 's1', roles: ['ACCOUNTS'], branchId: 'b', ip: null } } };
  },
  getFilesS3: async () => s3.client,
}));
vi.mock('@mmgc/platform', async (orig) => ({
  ...(await orig<typeof import('@mmgc/platform')>()),
  withIdempotency: async (_db: unknown, _a: unknown, _k: string, _n: string, fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true }),
  idempotencyPayloadHash: () => 'h',
}));
const lending = vi.hoisted(() => ({
  uploadPayoutProof: vi.fn(async () => ({ documentId: 'd1' })),
  uploadPayoutLotPhoto: vi.fn(async () => ({ key: 'vault/payouts/p/lot/x.jpg' })),
  getPayoutProofFile: vi.fn(async () => ({ bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), mime: 'application/pdf', name: 'slip.pdf' })),
}));
vi.mock('@mmgc/lending', async (orig) => ({ ...(await orig<typeof import('@mmgc/lending')>()), ...lending }));

const proofUpload = (await import('./route')).POST;
const lotUpload = (await import('./lot/route')).POST;
const proofGet = (await import('./[payoutId]/route')).GET;

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
function upload(path: string, fields: Record<string, string>, headers: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  fd.set('file', new File([JPEG as Uint8Array<ArrayBuffer>], 'slip.jpg', { type: 'image/jpeg' }));
  return new Request(`http://10.0.0.5:3200${path}`, { method: 'POST', body: fd, headers });
}
const proof = (headers: Record<string, string>) => proofUpload(upload('/accounts/payouts/proof', { requestId: 'r1', idempotencyKey: 'k'.repeat(20) }, headers));
const lot = (headers: Record<string, string>) => lotUpload(upload('/accounts/payouts/proof/lot', { payoutId: 'p1', idempotencyKey: 'k'.repeat(20) }, headers));

beforeEach(() => {
  auth.next = null;
  auth.perms = [];
  process.env.APP_ORIGIN = 'https://mmgc.example';
  for (const f of Object.values(lending)) f.mockClear();
});

describe.each([['proof upload', proof, 'payout.prepare'], ['lot photo upload', lot, 'payout.check']] as const)('%s', (_name, post, permission) => {
  it('accepts the app origin and a second host name the request came in on (isSameOrigin, like the document upload)', async () => {
    expect((await post({ origin: 'https://mmgc.example' })).status).toBe(200);
    expect((await post({ origin: 'http://10.0.0.5:3200', host: '10.0.0.5:3200' })).status).toBe(200);
    expect(auth.perms).toEqual([permission, permission]);
  });
  it('refuses another origin and a missing one before reading the session', async () => {
    expect((await post({ origin: 'https://evil.example', host: '10.0.0.5:3200' })).status).toBe(403);
    expect((await post({ host: '10.0.0.5:3200' })).status).toBe(403);
    expect(auth.perms).toEqual([]);
  });
  it('refuses a signed-out request with the session message', async () => {
    auth.next = { ok: false, status: 401, message: 'errors.sessionEnded' };
    const res = await post({ origin: 'https://mmgc.example' });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ ok: false, message: 'errors.sessionEnded' });
  });
  it('passes the one shared S3 client to the service', async () => {
    await post({ origin: 'https://mmgc.example' });
    const fn = permission === 'payout.prepare' ? lending.uploadPayoutProof : lending.uploadPayoutLotPhoto;
    expect((fn.mock.calls[0] as unknown[])[1]).toBe(s3.client);
  });
});

describe('proof download', () => {
  it('needs payout.prepare or payout.check, and serves the file privately', async () => {
    const res = await proofGet(new Request('http://localhost/accounts/payouts/proof/p1'), { params: Promise.resolve({ payoutId: 'p1' }) });
    expect(res.status).toBe(200);
    expect(auth.perms).toEqual([['payout.prepare', 'payout.check']]);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect((lending.getPayoutProofFile.mock.calls[0] as unknown[])[1]).toBe(s3.client);
  });
  it('refuses a signed-out request', async () => {
    auth.next = { ok: false, status: 401, message: 'errors.sessionEnded' };
    expect((await proofGet(new Request('http://localhost/x'), { params: Promise.resolve({ payoutId: 'p1' }) })).status).toBe(401);
  });
});
