import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  unstable_rethrow: (e: unknown) => {
    if (e instanceof Error && e.message === 'NEXT_REDIRECT') throw e;
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (k: string) => `t:${k}`,
}));
const requireUser = vi.hoisted(() => vi.fn());
vi.mock('./session', () => ({ requireUser }));

const { gatedAction, runAction } = await import('./action');
const { ForbiddenError, ValidationError } = await import('@mmgc/platform');

beforeEach(() => requireUser.mockReset());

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
      expect(await gatedAction({}, vi.fn())).toEqual({ status: 'error', message: 't:unexpectedError' });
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
