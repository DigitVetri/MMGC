import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { eq, idempotencyKeys } from '@mmgc/db';
import { ConflictError, ValidationError } from './errors';
import { IDEMPOTENCY_KEY_FIELD, isIdempotencyKey, withIdempotency } from './idempotency';
import { MASKED } from './audit';
import { makeStaff, type TestStaff } from './testing/fixtures';

let t: TestDb;
let a: TestStaff;
let b: TestStaff;
beforeAll(async () => {
  t = await createTestDb();
  a = await makeStaff(t.db, { roles: ['MD'] });
  b = await makeStaff(t.db, { roles: ['MD'] });
});
afterAll(async () => { await t.drop(); });

const key = () => crypto.randomUUID();

describe('withIdempotency', () => {
  it('runs once and returns the stored result for a repeat', async () => {
    const k = key();
    const fn = vi.fn(async () => ({ message: 'Saved', data: { id: 'x1', amount: 5n } }));
    const first = await withIdempotency(t.db, a.actor, k, 'test.save', fn);
    const second = await withIdempotency(t.db, a.actor, k, 'test.save', fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ message: 'Saved', data: { id: 'x1', amount: 5n } });
    expect(second).toEqual({ message: 'Saved', data: { id: 'x1', amount: '5' } });
    const [row] = await t.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, k));
    expect(row!.completedAt).not.toBeNull();
    expect(row!.resultHash).toMatch(/^[0-9a-f]{64}$/);
  });
  it('stores sensitive values masked, so a repeat never re-shows a PIN', async () => {
    const k = key();
    await withIdempotency(t.db, a.actor, k, 'staff.resetPin', async () => ({ data: { starterPin: '123456' } }));
    expect(await withIdempotency(t.db, a.actor, k, 'staff.resetPin', async () => ({}))).toEqual({ data: { starterPin: MASKED } });
  });
  it('stores a void result as undefined', async () => {
    const k = key();
    expect(await withIdempotency(t.db, a.actor, k, 'test.void', async () => undefined)).toBeUndefined();
    expect(await withIdempotency(t.db, a.actor, k, 'test.void', async () => ({ message: 'again' }))).toBeUndefined();
  });
  it('forgets the key when the action fails, so the person can try again', async () => {
    const k = key();
    await expect(withIdempotency(t.db, a.actor, k, 'test.fail', async () => { throw new ValidationError('Fix it'); })).rejects.toThrow('Fix it');
    expect(await withIdempotency(t.db, a.actor, k, 'test.fail', async () => ({ message: 'ok now' }))).toEqual({ message: 'ok now' });
  });
  it('keys belong to one staff member; another person with the same key runs separately', async () => {
    const k = key();
    await withIdempotency(t.db, a.actor, k, 'test.x', async () => ({ message: 'a' }));
    expect(await withIdempotency(t.db, b.actor, k, 'test.x', async () => ({ message: 'b' }))).toEqual({ message: 'b' });
  });
  it('refuses the same key for a different action', async () => {
    const k = key();
    await withIdempotency(t.db, a.actor, k, 'test.one', async () => ({}));
    await expect(withIdempotency(t.db, a.actor, k, 'test.two', async () => ({}))).rejects.toThrow(ConflictError);
  });
  it('a repeat while the first is still running is refused, not run twice', async () => {
    const k = key();
    let release!: () => void;
    const slow = withIdempotency(t.db, a.actor, k, 'test.slow', () => new Promise<{ message: string }>((r) => { release = () => r({ message: 'done' }); }));
    await vi.waitFor(async () => {
      const rows = await t.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, k));
      expect(rows).toHaveLength(1);
    });
    const fn = vi.fn(async () => ({}));
    await expect(withIdempotency(t.db, a.actor, k, 'test.slow', fn)).rejects.toThrow(/still being saved/);
    expect(fn).not.toHaveBeenCalled();
    release();
    expect(await slow).toEqual({ message: 'done' });
  });
  it('concurrent duplicates run the action exactly once', async () => {
    const k = key();
    const fn = vi.fn(async () => { await new Promise((r) => setTimeout(r, 30)); return { message: 'one' }; });
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => withIdempotency(t.db, a.actor, k, 'test.race', fn)));
    expect(fn).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
  });
  it('refuses a malformed key', async () => {
    await expect(withIdempotency(t.db, a.actor, 'bad key', 'test.x', async () => ({}))).rejects.toThrow(ValidationError);
    expect(isIdempotencyKey(crypto.randomUUID())).toBe(true);
    expect(isIdempotencyKey('short')).toBe(false);
    expect(IDEMPOTENCY_KEY_FIELD).toBe('idempotencyKey');
  });
});
