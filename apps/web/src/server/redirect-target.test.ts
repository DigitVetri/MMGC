import { describe, expect, it, vi } from 'vitest';
import { RedirectType, permanentRedirect, redirect } from 'next/navigation';
import { redirectTarget } from './redirect-target';

vi.mock('server-only', () => ({}));

const thrown = (f: () => never): unknown => {
  try { f(); } catch (e) { return e; }
  throw new Error('did not throw');
};

describe('redirectTarget (reads the error Next throws for redirect())', () => {
  it('reads url, type and status from a real redirect', () => {
    expect(redirectTarget(thrown(() => redirect('/customers/CID0001')))).toEqual({ url: '/customers/CID0001', type: 'replace', status: 307 });
    expect(redirectTarget(thrown(() => redirect('/x;y?a=1', RedirectType.push)))).toEqual({ url: '/x;y?a=1', type: 'push', status: 307 });
    expect(redirectTarget(thrown(() => permanentRedirect('/p')))).toEqual({ url: '/p', type: 'replace', status: 308 });
  });
  it('is null for anything else', () => {
    expect(redirectTarget(new Error('NEXT_REDIRECT'))).toBeNull();
    expect(redirectTarget({ digest: 'NEXT_NOT_FOUND' })).toBeNull();
    expect(redirectTarget(null)).toBeNull();
  });
});
