import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string, v?: Record<string, string>) => (v?.ref ? `${k}:${v.ref}` : k) }));
vi.mock('@/server/session', () => ({ requireUser: async () => ({ actor: { staffId: 's1', roles: ['MD'], branchId: 'b', ip: null } }), getCurrentUser: vi.fn() }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
const exportImportReportXlsx = vi.hoisted(() => vi.fn());
vi.mock('@mmgc/imports', () => ({ exportImportReportXlsx }));

const { GET } = await import('./route');
const { NotFoundError } = await import('@mmgc/platform');
const get = () => GET(new Request('http://localhost:3200/admin/import/x/report'), { params: Promise.resolve({ batchId: 'x' }) });

describe('import report download (minor 11)', () => {
  it('a missing import is a translated 404', async () => {
    exportImportReportXlsx.mockRejectedValueOnce(new NotFoundError('gone'));
    const res = await get();
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('route.reportNotFound');
  });
  it('an unexpected error is answered with a reference and logged without its message (never rethrown)', async () => {
    exportImportReportXlsx.mockRejectedValueOnce(Object.assign(new Error('relation "x" params: 9876543210'), { code: '42P01' }));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await get();
      expect(res.status).toBe(500);
      expect(await res.text()).toMatch(/^unexpectedErrorRef:[0-9A-F]{8}$/);
      expect(JSON.stringify(spy.mock.calls)).not.toContain('9876543210');
      expect(spy.mock.calls[0]![1]).toMatchObject({ name: 'Error', code: '42P01' });
    } finally { spy.mockRestore(); }
  });
});
