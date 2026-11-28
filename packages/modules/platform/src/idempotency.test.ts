import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { eq, idempotencyKeys } from '@mmgc/db';
import { ConflictError, ValidationError } from './errors';
import { IDEMPOTENCY_KEY_FIELD, idempotencyPayloadHash, isIdempotencyKey, withIdempotency } from './idempotency';
import { sha256Hex } from './crypto';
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

describe('withIdempotency (T0 review)', () => {
  it('hashes the stored (masked) result, never the unmasked one (a hash of a 6-digit PIN can be brute-forced)', async () => {
    const k = key();
    await withIdempotency(t.db, a.actor, k, 'staff.resetPin', async () => ({ data: { starterPin: '482913' } }));
    const [row] = await t.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, k));
    expect(row!.result).toEqual({ data: { starterPin: MASKED } });
    expect(row!.resultHash).toBe(sha256Hex(JSON.stringify(row!.result)));
    expect(row!.resultHash).not.toBe(sha256Hex(JSON.stringify({ data: { starterPin: '482913' } })));
  });
  it('a revealed KYC value never reaches idempotency_keys: not on success, failure or replay', async () => {
    const aadhaar = '234123412346';
    const pan = 'ABCPE1234F';
    const leaks = async (k: string) => {
      const rows = await t.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, k));
      const text = JSON.stringify(rows);
      return [aadhaar, pan, sha256Hex(aadhaar), sha256Hex(JSON.stringify({ secret: aadhaar }))].some((v) => text.includes(v));
    };
    // Success, with the value under the denylisted `secret` key and (defence in depth) under a harmless key.
    const k1 = key();
    expect(await withIdempotency(t.db, a.actor, k1, 'kyc.reveal', async () => ({ secret: aadhaar, value: aadhaar, note: pan }))).toEqual({ secret: aadhaar, value: aadhaar, note: pan });
    expect(await leaks(k1)).toBe(false);
    // Replay returns only the masked copy.
    expect(await withIdempotency(t.db, a.actor, k1, 'kyc.reveal', async () => ({}))).toEqual({ secret: MASKED, value: MASKED, note: MASKED });
    // Failure: nothing is kept at all.
    const k2 = key();
    await expect(withIdempotency(t.db, a.actor, k2, 'kyc.reveal', async () => { throw new ValidationError(`bad ${aadhaar}`); })).rejects.toThrow();
    expect(await t.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, k2))).toHaveLength(0);
  });
  it('binds the key to the submitted values: same key with different values is refused', async () => {
    const k = key();
    const p1 = idempotencyPayloadHash([['name', 'Kumar'], ['amount', '100']]);
    const fn = vi.fn(async () => ({ message: 'saved' }));
    await withIdempotency(t.db, a.actor, k, 'test.payload', fn, { payloadHash: p1 });
    expect(await withIdempotency(t.db, a.actor, k, 'test.payload', fn, { payloadHash: p1 })).toEqual({ message: 'saved' });
    const p2 = idempotencyPayloadHash([['name', 'Kumar'], ['amount', '900']]);
    await expect(withIdempotency(t.db, a.actor, k, 'test.payload', fn, { payloadHash: p2 }))
      .rejects.toThrow(new ConflictError('This form was already submitted with different values. Reload and try again.'));
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it('the payload hash is keyed, ignores the key field and field order, and keeps repeated values in order', () => {
    const h = idempotencyPayloadHash([['a', '1'], ['b', '2']]);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(idempotencyPayloadHash([['b', '2'], ['a', '1'], [IDEMPOTENCY_KEY_FIELD, crypto.randomUUID()]])).toBe(h);
    expect(h).not.toBe(sha256Hex(JSON.stringify([['a', '1'], ['b', '2']])));
    expect(idempotencyPayloadHash([['r', 'x'], ['r', 'y']])).not.toBe(idempotencyPayloadHash([['r', 'y'], ['r', 'x']]));
    expect(idempotencyPayloadHash([['a', '1']])).not.toBe(idempotencyPayloadHash([['a', '2']]));
  });
});

