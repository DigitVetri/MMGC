/*
 * Owner: Stage 4 track C. The runner's service worker (hand-written; registered by the /field screen only).
 *
 * What it caches, and nothing else (plan §4 C, parent spec §6 Phones):
 *  - the /field page itself (the runner home: lot numbers, weights, hand-over references, counter / locker and
 *    colleagues' names — no customer data), so the screen opens without a signal;
 *  - the app's build files under /_next/static/ (scripts, styles, fonts — the same for everyone).
 * It never caches any other page, any API or route response (photos, sync, documents, search), a redirect, an error, a
 * response from another origin, or any request that is not a GET. The queued steps themselves live in IndexedDB, not here.
 *
 * Versioned cache: a new VERSION replaces the old cache when the new worker activates (the browser checks /sw.js on
 * every load; skipWaiting + clients.claim make the new one take over on the next reload). A visit to the sign-in page
 * removes the cached /field page (no one is signed in here any more); a 'CLEAR' message from the page does the same.
 */
/* global self, caches, fetch, Response, URL */
'use strict';

const VERSION = 'mmgc-field-v1';
const CACHE_PREFIX = 'mmgc-field-';
const FIELD_PATH = '/field';
const STATIC_PREFIX = '/_next/static/';

/** Which kind of request this is for the worker: the field page, a build file, the sign-in page, or none of its business. */
function routeOf(request, origin) {
  if (request.method !== 'GET') return 'NONE';
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return 'NONE';
  }
  if (url.origin !== origin) return 'NONE';
  if (url.pathname === FIELD_PATH && url.search === '' && request.mode === 'navigate') return 'FIELD';
  if (url.pathname.startsWith(STATIC_PREFIX)) return 'STATIC';
  if (url.pathname === '/login' && request.mode === 'navigate') return 'LOGIN';
  return 'NONE';
}

/** Whether a response to that request may be stored: a plain 200 from this origin, never redirected. */
function cacheable(route, response) {
  if (route !== 'FIELD' && route !== 'STATIC') return false;
  if (!response || response.status !== 200 || response.type !== 'basic' || response.redirected) return false;
  // The field page must really be the page (a signed-out visit is redirected to /login and is never stored).
  if (route === 'FIELD') return (response.headers.get('content-type') || '').includes('text/html');
  return true;
}

async function put(request, response) {
  const cache = await caches.open(VERSION);
  await cache.put(request, response);
}

/** The field page: the network first (fresh data while there is a signal), the stored page without one. */
async function fieldPage(request) {
  try {
    const response = await fetch(request);
    if (cacheable('FIELD', response)) await put(FIELD_PATH, response.clone());
    return response;
  } catch {
    const cache = await caches.open(VERSION);
    const stored = await cache.match(FIELD_PATH);
    if (stored) return stored;
    return new Response(
      '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<title>No signal</title><body style="font-family:system-ui;padding:16px"><h1>No signal</h1>'
      + '<p>Open My runs once while you have a signal, then it also opens without one.</p></body></html>',
      { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
    );
  }
}

/** Build files never change under the same name: the stored copy first. */
async function staticFile(request) {
  const cache = await caches.open(VERSION);
  const stored = await cache.match(request);
  if (stored) return stored;
  const response = await fetch(request);
  if (cacheable('STATIC', response)) await cache.put(request, response.clone());
  return response;
}

async function forgetFieldPage() {
  const cache = await caches.open(VERSION);
  await cache.delete(FIELD_PATH);
}

/**
 * The page asks the worker to keep the field page and the build files it already loaded (on the first visit they were
 * fetched before the worker took over). Any other URL is ignored.
 */
async function keepUrls(urls, origin) {
  const cache = await caches.open(VERSION);
  for (const u of Array.isArray(urls) ? urls.slice(0, 200) : []) {
    let url;
    try {
      url = new URL(u, origin);
    } catch {
      continue;
    }
    if (url.origin !== origin) continue;
    const route = url.pathname === FIELD_PATH && url.search === '' ? 'FIELD' : url.pathname.startsWith(STATIC_PREFIX) ? 'STATIC' : 'NONE';
    if (route === 'NONE' || (route === 'STATIC' && (await cache.match(url.href)))) continue;
    try {
      const response = await fetch(url.href, { credentials: 'same-origin' });
      if (cacheable(route, response)) await cache.put(route === 'FIELD' ? FIELD_PATH : url.href, response);
    } catch {
      // No signal: kept next time.
    }
  }
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith(CACHE_PREFIX) && key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const route = routeOf(event.request, self.location.origin);
  if (route === 'FIELD') event.respondWith(fieldPage(event.request));
  else if (route === 'STATIC') event.respondWith(staticFile(event.request));
  else if (route === 'LOGIN') event.waitUntil(forgetFieldPage());
  // Anything else: not handled here (the browser fetches it as usual; nothing is stored).
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'CLEAR') event.waitUntil(forgetFieldPage());
  else if (data.type === 'KEEP') event.waitUntil(keepUrls(data.urls, self.location.origin));
});

// For the unit tests (they load this file in a sandbox): the rules above, nothing else.
self.__mmgcFieldSw = { VERSION, routeOf, cacheable };
