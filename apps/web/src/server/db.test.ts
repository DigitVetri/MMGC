import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.stubEnv('DATABASE_URL', 'postgres://nobody:nothing@127.0.0.1:1/none');
const { GET_DB_IN_ACTION_TX, getDb, inActionTransaction } = await import('./db');

describe('getDb inside an idempotent action body (I6)', () => {
  it('works outside, and refuses inside, so no write can escape the action transaction', async () => {
    expect(getDb()).toBeTruthy();
    await expect(inActionTransaction(async () => getDb())).rejects.toThrow(GET_DB_IN_ACTION_TX);
    await expect(inActionTransaction(async () => { await Promise.resolve(); return getDb(); })).rejects.toThrow(GET_DB_IN_ACTION_TX);
    expect(getDb()).toBeTruthy();
  });
});
