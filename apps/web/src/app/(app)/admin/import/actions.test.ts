// m8: AI explanations are unkeyed, so no action transaction is held open (with its locks) during the AI call.
import { expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => `t:${k}` }));
vi.mock('./_lib/jobs', () => ({ importJobs: vi.fn(), jobFailureMessage: vi.fn(), runInWorker: vi.fn() }));
vi.mock('./_lib/s3', () => ({ importS3: vi.fn() }));
const gatedAction = vi.hoisted(() => vi.fn(async () => ({ status: 'ok' })));
vi.mock('@/server/action', async (orig) => ({ ...(await orig<typeof import('@/server/action')>()), gatedAction }));

const { explainAction } = await import('./actions');

it('explainAction runs without idempotency (no transaction around the AI call)', async () => {
  const fd = new FormData();
  fd.set('batchId', 'b1');
  await explainAction({ status: 'idle' }, fd);
  expect(gatedAction).toHaveBeenCalledWith({ permission: 'import.run', idempotency: false }, expect.any(Function));
});
