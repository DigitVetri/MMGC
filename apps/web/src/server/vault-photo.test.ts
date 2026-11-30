// I-2 (Stage 3a final review): the appraisal and loan photo routes share one helper — one cache policy (private,
// no-store), one NoSuchKey → 404 rule, the same auth — and write no per-view audit row (gold photos are not ID images).
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => k }));
vi.mock('@/server/session', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
const auth = vi.hoisted(() => ({ next: null as null | { ok: false; status: 401 | 403; message: string }, perms: [] as unknown[] }));
vi.mock('@/server/documents', async (orig) => ({
  ...(await orig<typeof import('@/server/documents')>()),
  authenticateRoute: async (p: unknown) => {
    auth.perms.push(p);
    return auth.next ?? { ok: true, user: { actor: { staffId: 's1', roles: ['OPERATIONS'], branchId: 'b', ip: null } } };
  },
  getFilesS3: async () => ({}),
}));
const store = vi.hoisted(() => ({ keys: [] as string[], missing: false }));
vi.mock('@mmgc/platform', async (orig) => ({
  ...(await orig<typeof import('@mmgc/platform')>()),
  getObjectBytes: async (_s3: unknown, _b: string, key: string) => {
    store.keys.push(key);
    if (store.missing) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    return new Uint8Array([0xff, 0xd8, 0xff, 1]);
  },
}));
const lending = vi.hoisted(() => ({ getLoanFile: vi.fn(), getAppraisal: vi.fn() }));
vi.mock('@mmgc/lending', async (orig) => ({ ...(await orig<typeof import('@mmgc/lending')>()), ...lending }));

const appraisalPhoto = (await import('@/app/(app)/appraisals/[id]/photos/[jewelId]/[n]/route')).GET;
const jewelPhoto = (await import('@/app/(app)/loans/[id]/jewels/[jewelId]/photos/[n]/route')).GET;
const lotPhoto = (await import('@/app/(app)/loans/[id]/lot-photos/[n]/route')).GET;
const { NotFoundError } = await import('@mmgc/platform');

const req = new Request('http://localhost:3200/x');
const JEWEL = '11111111-1111-4111-8111-111111111111';
const calls = {
  appraisal: (n = '1') => appraisalPhoto(req, { params: Promise.resolve({ id: 'a1', jewelId: JEWEL, n }) }),
  jewel: (n = '1') => jewelPhoto(req, { params: Promise.resolve({ id: 'l1', jewelId: JEWEL, n }) }),
  lot: (n = '1') => lotPhoto(req, { params: Promise.resolve({ id: 'l1', n }) }),
};

beforeEach(() => {
  auth.next = null;
  auth.perms = [];
  store.keys = [];
  store.missing = false;
  lending.getLoanFile.mockReset().mockResolvedValue({ s3Key: 'vault/gold-lots/l/reference/1.jpg', mime: 'image/jpeg', fileName: 'GRC_1-LOT1-1.jpg' });
  lending.getAppraisal.mockReset().mockResolvedValue({ jewels: [{ id: JEWEL, lineNo: 2, photoKeys: ['vault/appraisals/a1/jewels/j/1.webp'] }] });
});

describe('gold photo routes (one helper)', () => {
  it.each(Object.entries(calls))('%s: serves the photo inline, private and never cached', async (_name, call) => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(res.headers.get('content-disposition')).toMatch(/^inline; filename="/);
    expect(res.headers.get('content-type')).toMatch(/^image\//);
  });

  it.each(Object.entries(calls))('%s: a missing object (NoSuchKey) is a 404, not a 500', async (_name, call) => {
    store.missing = true;
    const res = await call();
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe('files.notFound');
  });

  it.each(Object.entries(calls))('%s: a photo that is not there (or out of scope) is a 404; no storage read', async (_name, call) => {
    lending.getLoanFile.mockRejectedValue(new NotFoundError('This file was not found.'));
    lending.getAppraisal.mockRejectedValue(new NotFoundError('This appraisal was not found.'));
    const res = await call('2');
    expect(res.status).toBe(404);
    expect(store.keys).toEqual([]);
  });

  it.each(Object.entries(calls))('%s: no session is refused before anything is read', async (_name, call) => {
    auth.next = { ok: false, status: 401, message: 'errors.sessionEnded' };
    const res = await call();
    expect(res.status).toBe(401);
    expect(lending.getLoanFile).not.toHaveBeenCalled();
    expect(lending.getAppraisal).not.toHaveBeenCalled();
  });

  it('the loan routes ask for loans.view and pass the 1-based photo number; the appraisal route asks for customers.view', async () => {
    await calls.jewel('3');
    expect(lending.getLoanFile).toHaveBeenLastCalledWith({}, expect.objectContaining({ staffId: 's1' }), 'l1', { kind: 'jewelPhoto', jewelId: JEWEL, index: 3 });
    await calls.lot('x');
    expect(lending.getLoanFile).toHaveBeenLastCalledWith({}, expect.anything(), 'l1', { kind: 'lotPhoto', index: 0 });
    await calls.appraisal();
    expect(auth.perms).toEqual(['loans.view', 'loans.view', 'customers.view']);
    expect(store.keys.at(-1)).toBe('vault/appraisals/a1/jewels/j/1.webp');
  });
});
