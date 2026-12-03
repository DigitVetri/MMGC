// Track C: the /custody/sync route's guards (same-origin, session, JSON only, body cap) and how it answers. The service
// itself (syncFieldActions) is tested against a real DB in @mmgc/custody c-sync.test.ts.
import { describe, expect, it, vi } from 'vitest';
import { ForbiddenError, ValidationError } from '@mmgc/platform';

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string, v?: Record<string, string>) => `t:${k}${v?.ref ? `:${v.ref}` : ''}` }));
const auth = vi.hoisted(() => ({ result: { ok: true, user: { actor: { staffId: 'runner', roles: ['FIELD_RUNNER'], deviceId: 'd'.repeat(32) } } } as unknown }));
vi.mock('@/server/documents', () => ({ authenticateRoute: vi.fn(async () => auth.result) }));
vi.mock('@/server/db', () => ({ getDb: () => ({ db: true }) }));
const syncFieldActions = vi.hoisted(() => vi.fn());
vi.mock('@mmgc/custody', () => ({ syncFieldActions }));
vi.mock('@mmgc/takeovers', () => ({}));

const { POST } = await import('./route');
const ORIGIN = 'http://localhost:3200';
const post = (body: string, headers: Record<string, string> = {}) =>
  POST(new Request(`${ORIGIN}/custody/sync`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers }, body }));

describe('POST /custody/sync', () => {
  it('passes the parsed batch and the session\'s actor to the service and returns its outcomes (no-store)', async () => {
    syncFieldActions.mockResolvedValueOnce({ actions: [{ id: 'a1', result: 'APPLIED' }], pending: null });
    const res = await post(JSON.stringify({ actions: [{ id: 'a1' }] }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true, actions: [{ id: 'a1', result: 'APPLIED' }], pending: null });
    expect(syncFieldActions).toHaveBeenCalledWith({ db: true }, (auth.result as { user: { actor: unknown } }).user.actor, { actions: [{ id: 'a1' }] });
  });

  it('refuses another origin, a missing session, a non-JSON body and a body over the cap — before the service runs', async () => {
    syncFieldActions.mockClear();
    expect((await post('{}', { origin: 'https://evil.example' })).status).toBe(403);
    const saved = auth.result;
    auth.result = { ok: false, status: 401, message: 'Your session ended' };
    const noSession = await post('{}');
    expect(noSession.status).toBe(401);
    expect(await noSession.json()).toEqual({ ok: false, message: 'Your session ended' });
    auth.result = saved;
    expect((await post('{}', { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post('x'.repeat(256 * 1024 + 1))).status).toBe(413);
    expect((await post('{}', { 'content-length': String(10 * 1024 * 1024) })).status).toBe(413);
    expect(syncFieldActions).not.toHaveBeenCalled();
  });

  it('a malformed body or a refusal is answered plainly; an unexpected failure gets a reference, never the error', async () => {
    expect(await (await post('{not json')).json()).toEqual({ ok: false, message: 't:failed' });
    syncFieldActions.mockRejectedValueOnce(new ValidationError('Nothing to send'));
    const bad = await post('{}');
    expect([bad.status, (await bad.json()).message]).toEqual([400, 'Nothing to send']);
    syncFieldActions.mockRejectedValueOnce(new ForbiddenError('These steps were recorded by another person on this phone.'));
    expect((await post('{}')).status).toBe(403);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    syncFieldActions.mockRejectedValueOnce(new Error('connection reset (secret detail)'));
    const boom = await post('{}');
    expect(boom.status).toBe(500);
    const body = await boom.json();
    expect(body.message).toMatch(/^t:failedRef:[0-9A-F]{8}$/);
    expect(JSON.stringify(body)).not.toContain('secret');
    err.mockRestore();
  });
});
