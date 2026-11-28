import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorSummary, installRedactedConsole, logRequestError, redactConsoleArgs } from './redacted-errors';

const SECRET = 'invalid input syntax for type uuid: "9876543210" params: 1234 5678 9012';

function pgError() {
  const cause = Object.assign(new Error(SECRET), { code: '22P02' });
  return Object.assign(new Error(`Failed query: select * from customers where phone = $1 ${SECRET}`), { cause, digest: '3971150282' });
}

afterEach(() => vi.restoreAllMocks());

describe('errorSummary', () => {
  it('keeps only name, code (from the cause chain) and digest', () => {
    expect(errorSummary(pgError())).toEqual({ name: 'Error', code: '22P02', digest: '3971150282' });
    expect(errorSummary('boom')).toEqual({ name: 'string', code: null, digest: null });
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
    for (const bad of ['9876543210', '1234 5678', 'Failed query', 'select', 'mmgc_session', 'tok', 'at ']) expect(line).not.toContain(bad);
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
    expect(redactConsoleArgs([' ⨯', pgError(), 'plain text', { name: 'x' }])).toEqual([
      ' ⨯', { name: 'Error', code: '22P02', digest: '3971150282' }, 'plain text', { name: 'x' },
    ]);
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
