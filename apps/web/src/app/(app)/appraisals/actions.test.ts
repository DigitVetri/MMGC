// Final review M2 (N3/I6): a jewel photo is checked and stored BEFORE the keyed action transaction opens; inside it the
// action does database work only (recordJewelPhoto).
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.stubEnv('APP_LOOKUP_KEY', 'bG9va3VwLWtleS1mb3ItdGVzdHMtb25seS0wMDAwMDA=');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => `t:${k}` }));
const user = { staff: { id: 's1' }, actor: { staffId: 's1', roles: ['APPRAISER'], branchId: 'b1', ip: null } };
vi.mock('@/server/session', () => ({ requireUser: async () => user }));
const log = vi.hoisted(() => ({ events: [] as string[], open: false }));
vi.mock('@/server/db', () => ({ getDb: () => ({ fake: 'pool' }), inActionTransaction: <T,>(f: () => Promise<T>) => f() }));
const withIdempotency = vi.hoisted(() => vi.fn());
vi.mock('@mmgc/platform', async (orig) => ({ ...(await orig<typeof import('@mmgc/platform')>()), withIdempotency }));
const lending = vi.hoisted(() => ({ prepareJewelPhoto: vi.fn(), recordJewelPhoto: vi.fn(), getAppraisal: vi.fn(), findDuplicateJewels: vi.fn() }));
vi.mock('@mmgc/lending', async (orig) => ({ ...(await orig<typeof import('@mmgc/lending')>()), ...lending }));

const { addPhotoAction } = await import('./actions');
const { IDEMPOTENCY_FIELD } = await import('@/lib/idempotency');

const at = (what: string) => log.events.push(`${what}:${log.open ? 'IN_TX' : 'outside'}`);
beforeEach(() => {
  log.events = [];
  for (const f of [withIdempotency, ...Object.values(lending)]) f.mockReset();
  withIdempotency.mockImplementation(async (_db: unknown, _a: unknown, _k: string, _n: string, run: (tx: unknown) => Promise<unknown>) => {
    log.open = true;
    try { return await run({ fake: 'tx' }); } finally { log.open = false; }
  });
  lending.prepareJewelPhoto.mockImplementation(async () => { at('store'); return { key: 'k', sha256: 'h' }; });
  lending.recordJewelPhoto.mockImplementation(async (db: unknown) => { at(`record(${JSON.stringify(db)})`); return { key: 'k', sha256: 'h' }; });
  lending.getAppraisal.mockResolvedValue({ customerId: 'c1' });
  lending.findDuplicateJewels.mockResolvedValue([]);
});

describe('addPhotoAction', () => {
  it('stores the photo before the keyed transaction, records it inside', async () => {
    const fd = new FormData();
    fd.set('appraisalId', 'a1');
    fd.set('jewelId', 'j1');
    fd.set('photo', new File([new Uint8Array([1, 2, 3])], 'p.png', { type: 'image/png' }));
    fd.set(IDEMPOTENCY_FIELD, '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a11');
    const r = await addPhotoAction({ status: 'idle' }, fd);
    expect(r).toMatchObject({ status: 'ok', data: { duplicates: 0 } });
    expect(log.events).toEqual(['store:outside', 'record({"fake":"tx"}):IN_TX']);
    expect(lending.recordJewelPhoto).toHaveBeenCalledWith({ fake: 'tx' }, user.actor, { key: 'k', sha256: 'h' });
  });
});
