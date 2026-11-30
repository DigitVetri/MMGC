import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => k }));
vi.mock('@/server/session', () => ({ getCurrentUser: vi.fn() }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
const getDocumentFile = vi.hoisted(() => vi.fn());
vi.mock('@mmgc/kyc', () => ({ getDocumentFile }));
vi.mock('@/server/documents', async (orig) => ({
  ...(await orig<typeof import('@/server/documents')>()),
  authenticateRoute: async () => ({ ok: true, user: { actor: { staffId: 's1', roles: ['OPERATIONS'], branchId: 'b', ip: null } } }),
  verifyDocumentLink: () => 'OK',
  getFilesS3: async () => ({}),
}));

const { GET } = await import('./route');
const { ForbiddenError } = await import('@mmgc/platform');

const get = () => GET(new Request('http://localhost:3200/api/documents/d1/file?t=x'), { params: Promise.resolve({ id: 'd1' }) });

describe('GET /api/documents/[id]/file (C1)', () => {
  it('refuses an image that shows a full ID number with 403 and the plain message, never the bytes', async () => {
    getDocumentFile.mockRejectedValueOnce(new ForbiddenError('This document shows a full ID number. Only Compliance can open it, after giving a reason.'));
    const res = await get();
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe('This document shows a full ID number. Only Compliance can open it, after giving a reason.');
  });
  it('serves an allowed file privately', async () => {
    getDocumentFile.mockResolvedValueOnce({ bytes: new Uint8Array([1, 2]), mime: 'image/jpeg', name: 'photo.jpg' });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});
