import { afterEach, describe, expect, it, vi } from 'vitest';
import { ValidationError } from '@mmgc/platform';
import { errorSummary, installRedactedConsole, installUnhandledRejectionLog, logRequestError, redactConsoleArgs } from './redacted-errors';

const SECRET = 'invalid input syntax for type uuid: "9876543210" params: 1234 5678 9012';

function pgError() {
  const cause = Object.assign(new Error(SECRET), { code: '22P02' });
  return Object.assign(new Error(`Failed query: select * from customers where phone = $1 ${SECRET}`), { cause, digest: '3971150282' });
}

afterEach(() => vi.restoreAllMocks());

describe('errorSummary', () => {
  it('keeps name, code (from the cause chain), digest and the stack frames — never the message', () => {
    const s = errorSummary(pgError());
    expect(s).toMatchObject({ name: 'Error', code: '22P02', digest: '3971150282' });
    expect(s.stack).toMatch(/^ {4}at /);
    expect(s.stack).toContain('redacted-errors.test.ts');
    expect(JSON.stringify(s)).not.toContain('9876543210');
    expect(JSON.stringify(s)).not.toContain('Failed query');
    expect(s).not.toHaveProperty('message');
    expect(errorSummary('boom')).toEqual({ name: 'string', code: null, digest: null, stack: null });
  });

  it('drops a multi-line message entirely, keeping only frames', () => {
    const e = new Error(`line one 9876543210\nline two 1234 5678 9012\n    at fake (not-a-frame.ts:1:1)`);
    expect(errorSummary(e).stack).not.toContain('9876543210');
    expect(errorSummary(e).stack).not.toContain('1234 5678');
  });

  it('keeps the message of our own DomainErrors (plain English we wrote, shown to users anyway)', () => {
    expect(errorSummary(new ValidationError('Please correct the highlighted fields.'))).toMatchObject({
      name: 'ValidationError', code: 'VALIDATION', message: 'Please correct the highlighted fields.',
    });
  });
});

describe('logRequestError (instrumentation onRequestError)', () => {
  it('logs name, code, digest, method and the route template only: no message, stack, path or query', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    logRequestError(
      pgError(),
      { path: '/customers?phone=9876543210', method: 'GET', headers: { cookie: 'mmgc_session=tok' } },
      { routerKind: 'App Router', routePath: '/(app)/customers/page', routeType: 'render' },
    );
    expect(spy).toHaveBeenCalledTimes(1);
    const line = JSON.stringify(spy.mock.calls[0]);
    expect(line).toContain('3971150282');
    expect(line).toContain('22P02');
    expect(line).toContain('/(app)/customers/page');
    for (const bad of ['9876543210', '1234 5678', 'Failed query', 'select', 'mmgc_session', 'tok', 'phone=']) expect(line).not.toContain(bad);
  });

  it('gives an error without a digest its own reference', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    logRequestError(new TypeError(SECRET), { path: '/', method: 'POST', headers: {} }, { routerKind: 'App Router', routePath: '/x', routeType: 'action' });
    const logged = spy.mock.calls[0]![1] as { ref: string; digest: string | null };
    expect(logged.digest).toBeNull();
    expect(logged.ref).toMatch(/^[0-9A-F]{8}$/);
  });
});

describe('redacted console (Next prints render errors itself)', () => {
  it('replaces errors in console.error arguments with their summary', () => {
    const [a, b, c, d] = redactConsoleArgs([' ⨯', pgError(), 'plain text', { name: 'x' }]);
    expect([a, c, d]).toEqual([' ⨯', 'plain text', { name: 'x' }]);
    expect(b).toMatchObject({ name: 'Error', code: '22P02', digest: '3971150282' });
  });

  it('installs once and never lets an error message through', () => {
    const calls: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { calls.push(args); };
    try {
      installRedactedConsole();
      installRedactedConsole();
      console.error(' ⨯', pgError());
      expect(calls).toHaveLength(1);
      expect(JSON.stringify(calls[0])).not.toContain('9876543210');
    } finally {
      console.error = original;
    }
  });
});

describe('unhandled rejections', () => {
  it('are logged once, redacted', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handlers: ((r: unknown) => void)[] = [];
    const proc = { on: (ev: string, h: (r: unknown) => void) => { if (ev === 'unhandledRejection') handlers.push(h); } };
    installUnhandledRejectionLog(proc);
    installUnhandledRejectionLog(proc);
    expect(handlers).toHaveLength(1);
    handlers[0]!(pgError());
    const line = JSON.stringify(spy.mock.calls[0]);
    expect(line).toContain('unhandled rejection');
    expect(line).toContain('22P02');
    expect(line).not.toContain('9876543210');
  });
});
