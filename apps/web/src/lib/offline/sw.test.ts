// Track C: the hand-written service worker (public/sw.js), loaded in a sandbox with a fake cache and network. The cache
// rules: only the /field page and the build files are stored; nothing with personal data, no API or route response, no
// redirect, error, other origin or non-GET; the old version's cache is removed; the sign-in page forgets the field page.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const SOURCE = readFileSync(fileURLToPath(new URL('../../../public/sw.js', import.meta.url)), 'utf8');
const ORIGIN = 'https://mmgc.example';

type Handler = (event: Record<string, unknown>) => void;

function loadWorker(network: (req: Request) => Promise<Response>) {
  const stores = new Map<string, Map<string, Response>>();
  const keyOf = (r: Request | string) => new URL(typeof r === 'string' ? r : r.url, `${ORIGIN}/sw.js`).href;
  const caches = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const s = stores.get(name)!;
      return {
        put: async (r: Request | string, res: Response) => { s.set(keyOf(r), res); },
        match: async (r: Request | string) => s.get(keyOf(r))?.clone(),
        delete: async (r: Request | string) => s.delete(keyOf(r)),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  const handlers = new Map<string, Handler>();
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, h: Handler) => handlers.set(type, h),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(async () => undefined) },
  } as Record<string, unknown>;
  const fetchFn = vi.fn((input: Request | string, init?: RequestInit) => network(typeof input === 'string' ? new Request(new URL(input, ORIGIN), init) : input));
  vm.runInNewContext(SOURCE, { self, caches, fetch: fetchFn, Response, Request, URL, console });
  const sw = self.__mmgcFieldSw as {
    VERSION: string;
    routeOf: (r: { method: string; url: string; mode?: string }, origin: string) => string;
    cacheable: (route: string, res: Response) => boolean;
  };
  /** Dispatches a fetch event; resolves to the worker's response, or null when it lets the browser handle it. */
  async function dispatchFetch(url: string, init: { method?: string; mode?: string } = {}) {
    let responded = null as Promise<Response> | null;
    const waits: Promise<unknown>[] = [];
    handlers.get('fetch')!({
      request: { url, method: init.method ?? 'GET', mode: init.mode ?? 'no-cors' },
      respondWith: (p: Promise<Response>) => { responded = p; },
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    await Promise.all(waits);
    return responded ? await responded : null;
  }
  async function dispatch(type: string, data?: unknown) {
    const waits: Promise<unknown>[] = [];
    handlers.get(type)!({ data, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  }
  return { sw, stores, fetchFn, dispatchFetch, dispatch, self };
}

const html = (body = '<h1>My runs</h1>', init: ResponseInit = {}) => {
  const r = new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });
  Object.defineProperty(r, 'type', { value: 'basic' });
  return r;
};
const asset = (body = 'js', type = 'basic') => {
  const r = new Response(body, { status: 200, headers: { 'content-type': 'application/javascript' } });
  Object.defineProperty(r, 'type', { value: type });
  return r;
};

describe('service worker cache rules (public/sw.js)', () => {
  it('handles only the /field page (a navigation, no query), the build files and the sign-in page; nothing else', () => {
    const { sw } = loadWorker(async () => html());
    const r = (path: string, o: { method?: string; mode?: string; origin?: string } = {}) =>
      sw.routeOf({ url: `${o.origin ?? ORIGIN}${path}`, method: o.method ?? 'GET', mode: o.mode ?? 'navigate' }, ORIGIN);
    expect(r('/field')).toBe('FIELD');
    expect(r('/_next/static/chunks/app.js', { mode: 'no-cors' })).toBe('STATIC');
    expect(r('/login')).toBe('LOGIN');
    // Never: other pages (customer data), the field page's data requests, routes / APIs, uploads, other origins, writes.
    for (const path of ['/customers', '/customers/123', '/loans/1', '/custody/lots', '/custody/transit', '/', '/field/x', '/field?_rsc=1',
      '/custody/sync', '/custody/photos', '/api/documents/1/file', '/custody/lots/1/photos/2/1', '/search']) {
      expect(r(path), path).toBe('NONE');
    }
    expect(r('/field', { mode: 'cors' })).toBe('NONE');
    expect(r('/field', { method: 'POST' })).toBe('NONE');
    expect(r('/custody/sync', { method: 'POST', mode: 'cors' })).toBe('NONE');
    expect(r('/_next/static/x.js', { origin: 'https://cdn.example' })).toBe('NONE');
  });

  it('stores only a plain 200 from this origin: never a redirect (signed out), an error, an opaque response, or a non-page for /field', () => {
    const { sw } = loadWorker(async () => html());
    expect(sw.cacheable('FIELD', html())).toBe(true);
    expect(sw.cacheable('STATIC', asset())).toBe(true);
    const redirected = html();
    Object.defineProperty(redirected, 'redirected', { value: true });
    expect(sw.cacheable('FIELD', redirected)).toBe(false);
    expect(sw.cacheable('FIELD', html('x', { status: 500 }))).toBe(false);
    expect(sw.cacheable('STATIC', asset('x', 'opaque'))).toBe(false);
    expect(sw.cacheable('STATIC', asset('x', 'cors'))).toBe(false);
    expect(sw.cacheable('FIELD', asset())).toBe(false);
    expect(sw.cacheable('NONE', html())).toBe(false);
    expect(sw.cacheable('LOGIN', html())).toBe(false);
  });

  it('the field page: network first and stored; without a signal the stored page; without one stored, a plain "No signal" page', async () => {
    let online = true;
    const w = loadWorker(async () => { if (!online) throw new TypeError('Failed to fetch'); return html('<h1>fresh</h1>'); });
    expect(await (await w.dispatchFetch(`${ORIGIN}/field`, { mode: 'navigate' }))!.text()).toBe('<h1>fresh</h1>');
    online = false;
    expect(await (await w.dispatchFetch(`${ORIGIN}/field`, { mode: 'navigate' }))!.text()).toBe('<h1>fresh</h1>');
    const fresh = loadWorker(async () => { throw new TypeError('Failed to fetch'); });
    const page = (await fresh.dispatchFetch(`${ORIGIN}/field`, { mode: 'navigate' }))!;
    expect(page.status).toBe(503);
    expect(await page.text()).toContain('No signal');
  });

  it('other requests are not touched (no respondWith, nothing stored) — e.g. a customer page, the sync POST', async () => {
    const w = loadWorker(async () => html('<h1>customer</h1>'));
    expect(await w.dispatchFetch(`${ORIGIN}/customers/1`, { mode: 'navigate' })).toBeNull();
    expect(await w.dispatchFetch(`${ORIGIN}/custody/sync`, { method: 'POST', mode: 'cors' })).toBeNull();
    expect(w.fetchFn).not.toHaveBeenCalled();
    expect([...(w.stores.get(w.sw.VERSION)?.keys() ?? [])]).toEqual([]);
  });

  it('build files: stored once, then served from the cache', async () => {
    const w = loadWorker(async () => asset('chunk'));
    await w.dispatchFetch(`${ORIGIN}/_next/static/chunks/a.js`);
    await w.dispatchFetch(`${ORIGIN}/_next/static/chunks/a.js`);
    expect(w.fetchFn).toHaveBeenCalledTimes(1);
  });

  it('a signed-out visit to /field is redirected to the sign-in page and never stored; the sign-in page forgets the stored field page', async () => {
    let signedIn = false;
    const w = loadWorker(async () => {
      const r = html(signedIn ? '<h1>My runs</h1>' : '<h1>Sign in</h1>');
      if (!signedIn) Object.defineProperty(r, 'redirected', { value: true });
      return r;
    });
    await w.dispatchFetch(`${ORIGIN}/field`, { mode: 'navigate' });
    expect([...(w.stores.get(w.sw.VERSION)?.keys() ?? [])]).toEqual([]);
    signedIn = true;
    await w.dispatchFetch(`${ORIGIN}/field`, { mode: 'navigate' });
    expect([...w.stores.get(w.sw.VERSION)!.keys()]).toEqual([`${ORIGIN}/field`]);
    await w.dispatchFetch(`${ORIGIN}/login`, { mode: 'navigate' });
    expect([...w.stores.get(w.sw.VERSION)!.keys()]).toEqual([]);
    // The page's CLEAR message does the same.
    await w.dispatchFetch(`${ORIGIN}/field`, { mode: 'navigate' });
    await w.dispatch('message', { type: 'CLEAR' });
    expect([...w.stores.get(w.sw.VERSION)!.keys()]).toEqual([]);
  });

  it('KEEP stores only the field page and this origin\'s build files the page already loaded', async () => {
    const w = loadWorker(async (req) => (new URL(req.url).pathname === '/field' ? html() : asset()));
    await w.dispatch('message', {
      type: 'KEEP', urls: ['/field', '/_next/static/a.js', `${ORIGIN}/_next/static/b.css`, '/customers/1', '/field?_rsc=1', '/custody/lots', 'https://cdn.example/_next/static/c.js'],
    });
    expect([...w.stores.get(w.sw.VERSION)!.keys()].sort()).toEqual([`${ORIGIN}/_next/static/a.js`, `${ORIGIN}/_next/static/b.css`, `${ORIGIN}/field`]);
    expect(w.fetchFn).toHaveBeenCalledTimes(3);
  });

  it('a new version removes the old caches on activate and takes over', async () => {
    const w = loadWorker(async () => html());
    w.stores.set('mmgc-field-v0', new Map());
    w.stores.set('someone-else', new Map());
    await w.dispatch('activate');
    expect([...w.stores.keys()]).toEqual(['someone-else']);
    expect((w.self.clients as { claim: () => void }).claim).toHaveBeenCalled();
  });
});
