import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const redirectError = (url: string, type = 'push', status = 307) =>
  Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;${type};${url};${status};` });
vi.mock('next/navigation', () => ({
  unstable_rethrow: (e: unknown) => {
    if (e instanceof Error && e.message === 'NEXT_REDIRECT') throw e;
  },
  redirect: (url: string, type?: string) => { throw redirectError(url, type ?? 'push', 307); },
  permanentRedirect: (url: string, type?: string) => { throw redirectError(url, type ?? 'push', 308); },
}));
vi.stubEnv('APP_LOOKUP_KEY', 'bG9va3VwLWtleS1mb3ItdGVzdHMtb25seS0wMDAwMDA=');
vi.stubEnv('APP_ENCRYPTION_KEY', 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=');
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (k: string) => `t:${k}`,
}));
const requireUser = vi.hoisted(() => vi.fn());
vi.mock('./session', () => ({ requireUser }));
const db = vi.hoisted(() => ({ fake: 'db' }));
vi.mock('./db', () => ({ getDb: () => db, inActionTransaction: <T,>(f: () => Promise<T>) => f() }));
const withIdempotency = vi.hoisted(() => vi.fn());
const createActionItem = vi.hoisted(() => vi.fn());
vi.mock('@mmgc/platform', async (orig) => ({ ...(await orig<typeof import('@mmgc/platform')>()), withIdempotency, createActionItem }));

const { gatedAction, runAction } = await import('./action');
const { ForbiddenError, IDEMPOTENCY_KEY_FIELD, ValidationError, idempotencyPayloadHash, toAuditJson } = await import('@mmgc/platform');
const { IDEMPOTENCY_FIELD } = await import('@/lib/idempotency');

beforeEach(() => { requireUser.mockReset(); withIdempotency.mockReset(); createActionItem.mockReset(); });

describe('runAction', () => {
  it('turns a Postgres invalid-text error (22P02) into a plain-English message', async () => {
    const pgErr = Object.assign(new Error('invalid input syntax for type uuid: "x"'), { code: '22P02' });
    const wrapped = Object.assign(new Error('Failed query'), { cause: pgErr });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await runAction(async () => { throw wrapped; })).toEqual({ status: 'error', message: 't:invalidInput' });
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });
  it('keeps field errors from a ValidationError', async () => {
    expect(await runAction(async () => { throw new ValidationError('Fix it', { a: 'A' }); }))
      .toEqual({ status: 'error', message: 'Fix it', fieldErrors: { a: 'A' } });
  });
});

describe('gatedAction', () => {
  it('runs the gate inside the action: a failing gate becomes form state, not a crash', async () => {
    requireUser.mockRejectedValueOnce(new ForbiddenError());
    const fn = vi.fn();
    expect(await gatedAction({ permission: 'settings.manage' }, fn)).toEqual({ status: 'error', message: 'You do not have permission to do this.' });
    expect(fn).not.toHaveBeenCalled();
    expect(requireUser).toHaveBeenCalledWith({ permission: 'settings.manage', forAction: true });
  });
  it('an unexpected gate error (e.g. the database is down) shows the friendly message', async () => {
    requireUser.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await gatedAction({}, vi.fn())).toEqual({ status: 'error', message: 't:unexpectedErrorRef' });
    } finally { spy.mockRestore(); }
  });
  it('lets redirects through and passes the signed-in user to the body', async () => {
    requireUser.mockRejectedValueOnce(new Error('NEXT_REDIRECT'));
    await expect(gatedAction({}, vi.fn())).rejects.toThrow('NEXT_REDIRECT');
    const user = { staff: { id: 's1' }, actor: { staffId: 's1', ip: '192.0.2.1' } };
    requireUser.mockResolvedValueOnce(user);
    const fn = vi.fn(async (u: unknown) => ({ message: (u as typeof user).actor.ip }));
    expect(await gatedAction({ allowPending: true }, fn)).toEqual({ status: 'ok', message: '192.0.2.1' });
    expect(requireUser).toHaveBeenLastCalledWith({ allowPending: true, forAction: true });
  });
});

describe('runAction logging (D2)', () => {
  it('logs only the error name, code and a reference — never the message or query parameters', async () => {
    const pg = Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23514', detail: 'Key (mobile)=(9876543210)' });
    const drizzle = Object.assign(new Error('Failed query: insert into customers values ($1) params: 9876543210,234123412346'), { cause: pg });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await runAction(async () => { throw drizzle; });
      expect(r).toEqual({ status: 'error', message: 't:unexpectedErrorRef' });
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(spy.mock.calls[0]);
      expect(logged).not.toContain('9876543210');
      expect(logged).not.toContain('234123412346');
      expect(logged).not.toContain('Failed query');
      expect(spy.mock.calls[0]![1]).toMatchObject({ name: 'Error', code: '23514', ref: expect.stringMatching(/^[A-Z0-9]{8}$/) });
    } finally { spy.mockRestore(); }
  });
});

describe('gatedAction idempotency (D3)', () => {
  const user = { staff: { id: 's1' }, actor: { staffId: 's1', roles: ['MD'], branchId: 'b', ip: null } };
  it('uses the same field name as the platform', () => expect(IDEMPOTENCY_FIELD).toBe(IDEMPOTENCY_KEY_FIELD));
  it('wraps the body in withIdempotency with the form key and action name', async () => {
    requireUser.mockResolvedValueOnce(user);
    withIdempotency.mockImplementationOnce(async (_db: unknown, _a: unknown, _k: string, _n: string, run: () => Promise<unknown>) => run());
    const fd = new FormData();
    fd.set(IDEMPOTENCY_FIELD, '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a11');
    const fn = vi.fn(async () => ({ message: 'done' }));
    expect(await gatedAction({ idempotency: { form: fd, action: 'test.save' } }, fn)).toEqual({ status: 'ok', message: 'done' });
    expect(withIdempotency).toHaveBeenCalledWith(db, user.actor, '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a11', 'test.save', expect.any(Function), expect.anything());
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it('I6: the body gets the transaction the key is stored in as its db; without idempotency it gets the pool', async () => {
    const tx = { fake: 'tx' };
    requireUser.mockResolvedValueOnce(user);
    withIdempotency.mockImplementationOnce(async (_db: unknown, _a: unknown, _k: string, _n: string, run: (t: unknown) => Promise<unknown>) => run(tx));
    const fd = new FormData();
    fd.set(IDEMPOTENCY_FIELD, '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a11');
    const fn = vi.fn(async () => ({ message: 'done' }));
    await gatedAction({ idempotency: { form: fd, action: 'test.save' } }, fn);
    expect(fn).toHaveBeenCalledWith(user, tx, expect.objectContaining({ afterCommit: expect.any(Function) }));
    requireUser.mockResolvedValueOnce(user);
    const plain = vi.fn(async () => ({}));
    await gatedAction({ idempotency: false }, plain);
    expect(plain).toHaveBeenCalledWith(user, db, expect.objectContaining({ afterCommit: expect.any(Function) }));
  });
  it('a repeat returns the stored result without running the body', async () => {
    requireUser.mockResolvedValueOnce(user);
    withIdempotency.mockResolvedValueOnce({ message: 'first time' });
    const fd = new FormData();
    fd.set(IDEMPOTENCY_FIELD, '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a11');
    const fn = vi.fn();
    expect(await gatedAction({ idempotency: { form: fd, action: 'test.save' } }, fn)).toEqual({ status: 'ok', message: 'first time' });
    expect(fn).not.toHaveBeenCalled();
  });
  it('refuses a form without a key (the page must be reloaded)', async () => {
    requireUser.mockResolvedValueOnce(user);
    const fn = vi.fn();
    const r = await gatedAction({ idempotency: { form: new FormData(), action: 'test.save' } }, fn);
    expect(r).toMatchObject({ status: 'error', message: 'The form could not be read. Reload the page and try again.' });
    expect(fn).not.toHaveBeenCalled();
    expect(withIdempotency).not.toHaveBeenCalled();
  });
});

describe('gatedAction idempotency (T0 review)', () => {
  const user = { staff: { id: 's1' }, actor: { staffId: 's1', roles: ['MD'], branchId: 'b', ip: null } };
  /** A tiny in-memory stand-in for withIdempotency: runs once per key, stores the result as JSON (masked). */
  function fakeStore() {
    const store = new Map<string, unknown>();
    withIdempotency.mockImplementation(async (_db: unknown, _a: unknown, k: string, _n: string, run: () => Promise<unknown>) => {
      if (store.has(k)) return store.get(k);
      const r = await run();
      store.set(k, toAuditJson(r));
      return r;
    });
    return store;
  }
  const form = (fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    fd.set(IDEMPOTENCY_FIELD, '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a11');
    return fd;
  };
  it('a redirect after the change is remembered: a double-tap redirects again without running twice', async () => {
    fakeStore();
    requireUser.mockResolvedValue(user);
    const fn = vi.fn(async () => { throw redirectError('/customers/CID0001'); });
    const fd = form({ name: 'Kumar' });
    for (let i = 0; i < 2; i++) {
      await expect(gatedAction({ idempotency: { form: fd, action: 'customers.register' } }, fn))
        .rejects.toMatchObject({ digest: 'NEXT_REDIRECT;push;/customers/CID0001;307;' });
    }
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it('keeps the redirect type and a permanent redirect on replay', async () => {
    fakeStore();
    requireUser.mockResolvedValue(user);
    const fn = vi.fn(async () => { throw redirectError('/a;b?x=1', 'replace', 308); });
    const fd = form({});
    for (let i = 0; i < 2; i++) {
      await expect(gatedAction({ idempotency: { form: fd, action: 'test.go' } }, fn)).rejects.toMatchObject({ digest: 'NEXT_REDIRECT;replace;/a;b?x=1;308;' });
    }
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it('binds the key to the form values (keyed hash, without the key field)', async () => {
    requireUser.mockResolvedValueOnce(user);
    withIdempotency.mockResolvedValueOnce({ message: 'ok' });
    const fd = form({ name: 'Kumar', amount: '100' });
    fd.append('file', new File(['abc'], 'a.jpg', { type: 'image/jpeg' }));
    await gatedAction({ idempotency: { form: fd, action: 'test.save' } }, vi.fn());
    const opts = withIdempotency.mock.calls[0]![5] as { payloadHash: string };
    expect(opts.payloadHash).toBe(idempotencyPayloadHash([['name', 'Kumar'], ['amount', '100'], ['file', 'file:a.jpg:3:image/jpeg']]));
  });
  it('idempotency: false runs the body without storing anything (reveal actions)', async () => {
    requireUser.mockResolvedValueOnce(user);
    const fn = vi.fn(async () => ({ data: { secret: '234123412346' } }));
    expect(await gatedAction({ permission: 'kyc.reveal', idempotency: false }, fn)).toEqual({ status: 'ok', data: { secret: '234123412346' } });
    expect(withIdempotency).not.toHaveBeenCalled();
  });
  it('refuses to store the result of a reveal action (programming error, never runs the body)', async () => {
    requireUser.mockResolvedValueOnce(user);
    const fn = vi.fn();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await gatedAction({ permission: 'kyc.reveal', idempotency: { form: form({}), action: 'kyc.reveal' } }, fn);
      expect(r).toMatchObject({ status: 'error' });
    } finally { spy.mockRestore(); }
    expect(fn).not.toHaveBeenCalled();
    expect(withIdempotency).not.toHaveBeenCalled();
  });
});

describe('gatedAction prepare + afterCommit (N3: no slow work while the action transaction holds locks)', () => {
  const user = { staff: { id: 's1' }, actor: { staffId: 's1', roles: ['MD'], branchId: 'b', ip: null } };
  const keyed = () => {
    const fd = new FormData();
    fd.set(IDEMPOTENCY_FIELD, '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a11');
    return { form: fd, action: 'test.save' };
  };
  /** withIdempotency stand-in that records when its transaction is open; `commit` decides whether the commit succeeds. */
  function txLog(commit: 'ok' | 'fail' = 'ok') {
    const log: string[] = [];
    withIdempotency.mockImplementationOnce(async (_db: unknown, _a: unknown, _k: string, _n: string, run: (t: unknown) => Promise<unknown>) => {
      log.push('begin');
      const r = await run({ fake: 'tx' });
      if (commit === 'fail') { log.push('rollback'); throw new Error('commit failed'); }
      log.push('commit');
      return r;
    });
    return log;
  }

  it('prepare runs after the gate and before the transaction; its result reaches the body', async () => {
    requireUser.mockResolvedValueOnce(user);
    const log = txLog();
    const prepare = vi.fn(async (u: unknown) => { log.push('prepare'); return { photo: (u as typeof user).actor.staffId }; });
    const fn = vi.fn(async (_u: unknown, _db: unknown, ctx: { prepared: { photo: string } }) => { log.push(`body:${ctx.prepared.photo}`); return {}; });
    await gatedAction({ idempotency: keyed(), prepare }, fn);
    expect(log).toEqual(['prepare', 'begin', 'body:s1', 'commit']);
  });

  it('afterCommit tasks run only after the commit, on the pool, in order', async () => {
    requireUser.mockResolvedValueOnce(user);
    const log = txLog();
    const r = await gatedAction({ idempotency: keyed() }, async (_u, _db, ctx) => {
      ctx.afterCommit({ name: 'one', run: async (pool) => { log.push(`one:${(pool as unknown) === db}`); } });
      ctx.afterCommit({ name: 'two', run: async () => { log.push('two'); } });
      log.push('body');
      return { message: 'saved' };
    });
    expect(r).toEqual({ status: 'ok', message: 'saved' });
    expect(log).toEqual(['begin', 'body', 'commit', 'one:true', 'two']);
  });

  it('never runs a task when the body fails, the commit fails, or the result is a replay', async () => {
    const task = vi.fn(async () => {});
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      requireUser.mockResolvedValueOnce(user);
      txLog();
      await gatedAction({ idempotency: keyed() }, async (_u, _db, ctx) => { ctx.afterCommit({ name: 't', run: task }); throw new Error('body failed'); });
      requireUser.mockResolvedValueOnce(user);
      txLog('fail');
      const r = await gatedAction({ idempotency: keyed() }, async (_u, _db, ctx) => { ctx.afterCommit({ name: 't', run: task }); return {}; });
      expect(r).toMatchObject({ status: 'error' });
      requireUser.mockResolvedValueOnce(user);
      withIdempotency.mockResolvedValueOnce({ message: 'stored' });
      await gatedAction({ idempotency: keyed() }, async (_u, _db, ctx) => { ctx.afterCommit({ name: 't', run: task }); return {}; });
    } finally { spy.mockRestore(); }
    expect(task).not.toHaveBeenCalled();
  });

  it('a failing task never fails the saved action: logged by task, error name and reference only, and an action item is raised', async () => {
    requireUser.mockResolvedValueOnce(user);
    txLog();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await gatedAction({ idempotency: keyed() }, async (_u, _db, ctx) => {
        ctx.afterCommit({
          name: 'customers.qrPhoto',
          run: async () => { throw Object.assign(new Error('PutObject failed for vault/customers/x 9876543210'), { name: 'S3ServiceException' }); },
          failureItem: { kind: 'customers.qrPhotoNotStored', assigneeStaffId: 's1', params: { cid: 'CID0001' } },
        });
        return { data: { cid: 'CID0001' } };
      });
      expect(r).toEqual({ status: 'ok', data: { cid: 'CID0001' } });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![1]).toEqual({ task: 'customers.qrPhoto', name: 'S3ServiceException', ref: expect.stringMatching(/^[A-Z0-9]{8}$/) });
      expect(JSON.stringify(spy.mock.calls)).not.toContain('9876543210');
      const ref = (spy.mock.calls[0]![1] as { ref: string }).ref;
      expect(createActionItem).toHaveBeenCalledWith(db, { kind: 'customers.qrPhotoNotStored', assigneeStaffId: 's1', params: { cid: 'CID0001', ref } });
    } finally { spy.mockRestore(); }
  });

  it('m-c: a failed task can correct what the person is told (the live result), never what was stored', async () => {
    requireUser.mockResolvedValueOnce(user);
    txLog();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await gatedAction<{ photoStored: boolean }>({ idempotency: keyed() }, async (_u, _db, ctx) => {
        ctx.afterCommit({ name: 'p', run: async () => { throw new Error('S3 down'); }, failedResult: (res) => ({ ...res, data: { photoStored: false } }) });
        ctx.afterCommit({ name: 'q', run: async () => {}, failedResult: () => ({ message: 'never applied: this task succeeded' }) });
        return { data: { photoStored: true } };
      });
      expect(r).toEqual({ status: 'ok', data: { photoStored: false } });
    } finally { spy.mockRestore(); }
  });

  it('without idempotency, tasks run after the body returns', async () => {
    requireUser.mockResolvedValueOnce(user);
    const log: string[] = [];
    await gatedAction({ idempotency: false }, async (_u, _db, ctx) => { ctx.afterCommit({ name: 'x', run: async () => { log.push('task'); } }); log.push('body'); return {}; });
    expect(log).toEqual(['body', 'task']);
  });
});
