// Final review I1: cancelling a GOLD_LOAN request from the Approvals panel goes through the journey's
// cancelGoldLoanRequest (cancel + free the appraisal in one transaction): one way per case, whichever screen is used.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.stubEnv('APP_LOOKUP_KEY', 'bG9va3VwLWtleS1mb3ItdGVzdHMtb25seS0wMDAwMDA=');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => `t:${k}` }));
const user = { staff: { id: 's1' }, actor: { staffId: 's1', roles: ['OPERATIONS', 'OH'], branchId: 'b1', ip: null } };
vi.mock('@/server/session', () => ({ requireUser: async () => user }));
vi.mock('@/server/db', () => ({ getDb: () => ({ fake: 'pool' }), inActionTransaction: <T,>(f: () => Promise<T>) => f() }));
const withIdempotency = vi.hoisted(() => vi.fn());
vi.mock('@mmgc/platform', async (orig) => ({ ...(await orig<typeof import('@mmgc/platform')>()), withIdempotency }));
const wf = vi.hoisted(() => ({ cancelRequest: vi.fn(), closeRequest: vi.fn(), getRequest: vi.fn() }));
vi.mock('@mmgc/workflow', async (orig) => ({ ...(await orig<typeof import('@mmgc/workflow')>()), ...wf }));
const lending = vi.hoisted(() => ({ cancelGoldLoanRequest: vi.fn(), closeGoldLoanRequest: vi.fn(), closePurchaseRequest: vi.fn() }));
vi.mock('@mmgc/lending', async (orig) => ({ ...(await orig<typeof import('@mmgc/lending')>()), ...lending }));

const { cancelAction, closeAction } = await import('./actions');
const { IDEMPOTENCY_FIELD } = await import('@/lib/idempotency');

const REQUEST_ID = '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a22';
function form() {
  const fd = new FormData();
  fd.set('requestId', REQUEST_ID);
  fd.set('expectedVersion', '3');
  fd.set('reason', 'Customer walked away');
  fd.set(IDEMPOTENCY_FIELD, '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a11');
  return fd;
}

beforeEach(() => {
  for (const f of [withIdempotency, wf.cancelRequest, wf.closeRequest, wf.getRequest, lending.cancelGoldLoanRequest, lending.closeGoldLoanRequest, lending.closePurchaseRequest]) f.mockReset();
  withIdempotency.mockImplementation(async (_db: unknown, _a: unknown, _k: string, _n: string, run: (tx: unknown) => Promise<unknown>) => run({ fake: 'tx' }));
});

describe('cancelAction (Approvals panel)', () => {
  it('a gold-loan request is cancelled through cancelGoldLoanRequest, which frees its appraisal', async () => {
    wf.getRequest.mockResolvedValue({ id: REQUEST_ID, type: 'GOLD_LOAN' });
    const r = await cancelAction({ status: 'idle' }, form());
    expect(r).toMatchObject({ status: 'ok', message: 't:done' });
    expect(lending.cancelGoldLoanRequest).toHaveBeenCalledWith({ fake: 'tx' }, user.actor, { requestId: REQUEST_ID, expectedVersion: 3, reason: 'Customer walked away' });
    expect(wf.cancelRequest).not.toHaveBeenCalled();
  });
  it('any other request type uses the workflow cancel', async () => {
    wf.getRequest.mockResolvedValue({ id: REQUEST_ID, type: 'PART_RELEASE' });
    await cancelAction({ status: 'idle' }, form());
    expect(wf.cancelRequest).toHaveBeenCalledWith({ fake: 'tx' }, user.actor, { requestId: REQUEST_ID, expectedVersion: 3, reason: 'Customer walked away' });
    expect(lending.cancelGoldLoanRequest).not.toHaveBeenCalled();
  });
});

describe('closeAction (Approvals panel, product owner 30 Nov Q1)', () => {
  it('a gold-loan request is closed through closeGoldLoanRequest, which frees its appraisal', async () => {
    wf.getRequest.mockResolvedValue({ id: REQUEST_ID, type: 'GOLD_LOAN' });
    const r = await closeAction({ status: 'idle' }, form());
    expect(r).toMatchObject({ status: 'ok', message: 't:done' });
    expect(lending.closeGoldLoanRequest).toHaveBeenCalledWith({ fake: 'tx' }, user.actor, { requestId: REQUEST_ID, expectedVersion: 3, reason: 'Customer walked away' });
    expect(wf.closeRequest).not.toHaveBeenCalled();
  });
});
