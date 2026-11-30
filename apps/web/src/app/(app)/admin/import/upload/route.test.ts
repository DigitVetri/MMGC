import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => `t:${k}` }));
vi.mock('next/navigation', () => ({ unstable_rethrow: () => {} }));
vi.mock('@/server/session', () => ({ requireUser: async () => ({ actor: { staffId: 's1', roles: ['MD'], branchId: 'b', ip: null } }), getCurrentUser: vi.fn() }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
vi.mock('../_lib/jobs', () => ({ runInWorker: vi.fn(async () => ({ batchId: 'b1', existing: false })) }));

const { POST } = await import('./route');
const ORIGIN = 'http://localhost:3200';

describe('import upload route messages (minor 11)', () => {
  it('refusals use the import messages', async () => {
    const foreign = await POST(new Request(`${ORIGIN}/admin/import/upload`, { method: 'POST', headers: { origin: 'https://evil.example' } }));
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual({ status: 'error', message: 't:route.notThisApp' });
    const notForm = await POST(new Request(`${ORIGIN}/admin/import/upload`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'text/plain' }, body: 'x' }));
    expect(notForm.status).toBe(415);
    expect(await notForm.json()).toEqual({ status: 'error', message: 't:route.notMultipart' });
    const empty = new FormData();
    empty.set('other', 'x');
    const noFile = await POST(new Request(`${ORIGIN}/admin/import/upload`, { method: 'POST', headers: { origin: ORIGIN }, body: empty }));
    expect(noFile.status).toBe(400);
    expect(await noFile.json()).toMatchObject({ status: 'error', message: 't:route.noFile' });
  });
  it('accepts a file', async () => {
    const fd = new FormData();
    fd.set('file', new File([new Uint8Array([1, 2, 3])], 'MASTER.xlsx'));
    const res = await POST(new Request(`${ORIGIN}/admin/import/upload`, { method: 'POST', headers: { origin: ORIGIN }, body: fd }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', data: { batchId: 'b1', existing: false } });
  });
});
