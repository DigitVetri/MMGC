// I-3: "Post opening balances" only queues a run in the keyed action transaction (short: a lock, a count, one row and
// its audit); the posting itself is the worker's job, one transaction per loan.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => `t:${k}` }));
const ledger = vi.hoisted(() => ({
  requestOpeningBalancesRun: vi.fn(async () => ({ runId: 'r1', alreadyQueued: false })),
  postPendingOpeningBalances: vi.fn(),
  addBankAccount: vi.fn(), decideReversal: vi.fn(), requestReversal: vi.fn(),
}));
vi.mock('@mmgc/ledger', () => ledger);
const user = { actor: { staffId: 's1', roles: ['MD'], branchId: 'b1', ip: null } };
const tx = { tx: true };
const gatedAction = vi.hoisted(() => vi.fn(async (_gate: unknown, body: (u: unknown, db: unknown) => Promise<unknown>) => body(user, tx)));
vi.mock('@/server/action', async (orig) => ({ ...(await orig<typeof import('@/server/action')>()), gatedAction }));

const { postOpeningBalancesAction } = await import('./actions');
beforeEach(() => { vi.clearAllMocks(); });

it('postOpeningBalancesAction: MD permission, keyed (a double-click replays), and it only queues the run', async () => {
  const fd = new FormData();
  fd.set('idempotencyKey', 'k1');
  expect(await postOpeningBalancesAction({ status: 'idle' }, fd)).toEqual({ message: 't:openingQueued' });
  expect(gatedAction).toHaveBeenCalledWith(
    { permission: 'ledger.openingBalances.post', idempotency: { form: fd, action: 'ledger.openingBalances' } }, expect.any(Function),
  );
  expect(ledger.requestOpeningBalancesRun).toHaveBeenCalledWith(tx, user.actor);
  expect(ledger.postPendingOpeningBalances).not.toHaveBeenCalled();
});

it('a click while a run is already open says so (nothing new is started)', async () => {
  ledger.requestOpeningBalancesRun.mockResolvedValueOnce({ runId: 'r1', alreadyQueued: true });
  expect(await postOpeningBalancesAction({ status: 'idle' }, new FormData())).toEqual({ message: 't:openingAlreadyQueued' });
});
